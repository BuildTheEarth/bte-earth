package net.bteearth.worker;

import de.bluecolored.bluemap.core.map.hires.ArrayTileModel;
import de.bluecolored.bluemap.core.map.hires.TileModelAccess;
import de.bluecolored.bluemap.core.map.hires.TileModelView;
import de.bluecolored.bluemap.core.map.hires.block.BlockStateModelRenderer;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import de.bluecolored.bluemap.core.util.math.Color;
import de.bluecolored.bluemap.core.world.BlockState;
import de.bluecolored.bluemap.core.world.Chunk;
import de.bluecolored.bluemap.core.world.block.Block;
import de.bluecolored.bluemap.core.world.block.BlockNeighborhood;

import java.util.Arrays;
import java.util.IdentityHashMap;
import java.util.Map;

/** Turns a square of blocks into a full-detail mesh plus the colour grid for the next level. Not thread-safe. */
final class TileMesher {
    static final int SIZE = 128;
    /** Extra blocks around the tile that are searched for ways into enclosed spaces. */
    private static final int MARGIN = 16;
    private static final int WIDTH = SIZE + 2 * MARGIN;
    private static final byte UNKNOWN = 0, AIR = 1, SEE_THROUGH = 2, OPAQUE = 3;

    record Result(MeshBuffer mesh, int baseY, CellGrid halfGrid) {}

    private final BlockWorld world;
    private final BlockStateModelRenderer renderer;
    private final ArrayTileModel model = new ArrayTileModel(64);
    private final TileModelView view = new TileModelView(model);
    private final Map<BlockState, Byte> opacity = new IdentityHashMap<>();
    private final Color color = new Color();

    private int minX, minZ, baseY, height;
    private final Chunk[] chunks = new Chunk[(WIDTH / 16) * (WIDTH / 16)];
    private byte[] kinds;
    private boolean[] open;

    TileMesher(BlockWorld world) {
        this.world = world;
        this.renderer = new BlockStateModelRenderer(world.resources, world.gallery, world.settings);
    }

    /** @return null when no chunk in the tile is generated */
    Result mesh(int tileX, int tileZ) {
        minX = tileX * SIZE - MARGIN;
        minZ = tileZ * SIZE - MARGIN;
        if (!loadChunks()) return null;
        findOpenSpace();

        FaceMerger merger = new FaceMerger(SIZE, height);
        MeshBuffer out = new MeshBuffer();
        CellGrid grid = new CellGrid(SIZE, height, baseY);
        BlockNeighborhood block = new BlockNeighborhood(new Block(world.world, 0, 0, 0), world.resources, world.settings, world.world.getDimensionType());

        for (int z = 0; z < SIZE; z++) for (int x = 0; x < SIZE; x++) for (int y = 0; y < height; y++) {
            int i = index(x + MARGIN, y, z + MARGIN);
            byte kind = kinds[i];
            if (kind == AIR && open[i]) continue;
            if (!touchesOpenSpace(x + MARGIN, y, z + MARGIN)) {
                grid.cells[grid.index(x, y, z)] = CellGrid.HIDDEN;
                continue;
            }
            if (kind == AIR) continue;
            block.set(minX + MARGIN + x, baseY + y, minZ + MARGIN + z);
            model.clear();
            renderer.render(block, view.initialize(), color);
            boolean full = collectFaces(x, y, z, merger, out) || kind == OPAQUE;
            if (full) grid.cells[grid.index(x, y, z)] = cellColor();
        }
        merger.emit(out);
        return new Result(out, baseY, grid.half());
    }

    /** Colour of the last block seen from afar: its top if visible, otherwise the mean of its visible faces. */
    private int cellColor() {
        float[] c = topColor[3] > 0 ? topColor : sideColor;
        if (c[3] == 0) return CellGrid.HIDDEN;
        int rgb = 0xFF;
        for (int i = 0; i < 3; i++) rgb = rgb << 8 | Math.clamp((int) (c[i] / c[3] * 255), 0, 255);
        return rgb;
    }

    private final float[] topColor = new float[4], sideColor = new float[4];

    private void addCellColor(boolean top, Texture texture, float[] tint, int face) {
        Color c = texture.getColorStraight();
        float[] target = top ? topColor : sideColor;
        target[0] += c.r * tint[face * 3];
        target[1] += c.g * tint[face * 3 + 1];
        target[2] += c.b * tint[face * 3 + 2];
        target[3]++;
    }

    private boolean loadChunks() {
        boolean any = false;
        int min = Integer.MAX_VALUE, max = Integer.MIN_VALUE, n = WIDTH / 16;
        for (int cz = 0; cz < n; cz++) for (int cx = 0; cx < n; cx++) {
            Chunk c = world.world.getChunk((minX >> 4) + cx, (minZ >> 4) + cz);
            chunks[cz * n + cx] = c;
            if (!c.isGenerated()) continue;
            any |= cx >= MARGIN / 16 && cz >= MARGIN / 16 && cx < n - MARGIN / 16 && cz < n - MARGIN / 16;
            min = Math.min(min, c.getMinY(0, 0));
            max = Math.max(max, topBlock(c));
        }
        if (!any) return false;
        baseY = Math.floorDiv(min, 16) * 16;
        height = Math.floorDiv(max - baseY, 16) * 16 + 32; // always leaves open air on top
        int volume = WIDTH * WIDTH * height;
        if (kinds == null || kinds.length < volume) {
            kinds = new byte[volume];
            open = new boolean[volume];
        } else {
            Arrays.fill(kinds, 0, volume, UNKNOWN);
            Arrays.fill(open, 0, volume, false);
        }
        return true;
    }

    private static int topBlock(Chunk c) {
        int top = c.getMinY(0, 0);
        for (int y = c.getMaxY(0, 0); y > top; y--)
            for (int i = 0; i < 256; i++) if (!c.getBlockState(i & 15, y, i >> 4).isAir()) return y;
        return top;
    }

    private int index(int x, int y, int z) {
        return (z * WIDTH + x) * height + y;
    }

    private byte kind(int x, int y, int z) {
        int i = index(x, y, z);
        if (kinds[i] != UNKNOWN) return kinds[i];
        Chunk c = chunks[(z >> 4) * (WIDTH / 16) + (x >> 4)];
        BlockState state = c.getBlockState(x & 15, baseY + y, z & 15);
        Byte k = opacity.get(state);
        if (k == null) {
            k = state.isAir() ? AIR : world.resources.getBlockProperties(state).isCulling() ? OPAQUE : SEE_THROUGH;
            opacity.put(state, k);
        }
        return kinds[i] = k;
    }

    private int[] stack = new int[1 << 16];
    private int stackSize;

    /** Marks every see-through block reachable from the sky. */
    private void findOpenSpace() {
        stackSize = 0;
        for (int z = 0; z < WIDTH; z++) for (int x = 0; x < WIDTH; x++) visit(x, height - 1, z);
        while (stackSize > 0) {
            int i = stack[--stackSize], y = i % height, x = i / height % WIDTH, z = i / height / WIDTH;
            if (y > 0) visit(x, y - 1, z);
            if (y < height - 1) visit(x, y + 1, z);
            if (x > 0) visit(x - 1, y, z);
            if (x < WIDTH - 1) visit(x + 1, y, z);
            if (z > 0) visit(x, y, z - 1);
            if (z < WIDTH - 1) visit(x, y, z + 1);
        }
    }

    private void visit(int x, int y, int z) {
        int i = index(x, y, z);
        if (open[i] || kind(x, y, z) == OPAQUE) return;
        open[i] = true;
        if (stackSize == stack.length) stack = Arrays.copyOf(stack, stackSize * 2);
        stack[stackSize++] = i;
    }

    private boolean touchesOpenSpace(int x, int y, int z) {
        int i = index(x, y, z), row = WIDTH * height;
        return open[i] || (y > 0 && open[i - 1]) || (y < height - 1 && open[i + 1])
                || open[i - height] || open[i + height] || open[i - row] || open[i + row];
    }

    private final float[] corner = new float[12], cornerUv = new float[8];

    /** Sorts the faces BlueMap produced for one block into mergeable and loose ones. */
    private boolean collectFaces(int x, int y, int z, FaceMerger merger, MeshBuffer out) {
        float[] pos = TileModelAccess.positions(model), uvs = TileModelAccess.uvs(model), tint = TileModelAccess.colors(model);
        int[] materials = TileModelAccess.materials(model);
        int fullSides = 0;
        Arrays.fill(topColor, 0);
        Arrays.fill(sideColor, 0);
        // BlueMap always writes a quad as the triangles (0, 1, 2) and (0, 2, 3)
        for (int f = 0; f + 1 < model.size(); f += 2) {
            System.arraycopy(pos, f * 9, corner, 0, 9);
            System.arraycopy(pos, f * 9 + 15, corner, 9, 3);
            System.arraycopy(uvs, f * 6, cornerUv, 0, 6);
            System.arraycopy(uvs, f * 6 + 10, cornerUv, 6, 2);
            int material = materials[f];
            Texture texture = world.textures.get(material);
            int kind = texture.isHalfTransparent() ? MeshBuffer.TRANSLUCENT
                    : texture.getColorStraight().a < 0.999f ? MeshBuffer.CUTOUT : MeshBuffer.OPAQUE;
            int rgb = (int) (tint[f * 3] * 255) << 16 | (int) (tint[f * 3 + 1] * 255) << 8 | (int) (tint[f * 3 + 2] * 255);

            float nx = cross(1, 2), ny = cross(2, 0), nz = cross(0, 1);
            float ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz), length = (float) Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (length < 1e-6f) continue;
            int axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
            boolean positive = (axis == 0 ? nx : axis == 1 ? ny : nz) > 0;
            boolean aligned = Math.max(ax, Math.max(ay, az)) / length > 0.999f;

            if (aligned) {
                float plane = corner[axis];
                // a face on the block's border is hidden when the space next to it is sealed off
                if ((positive ? plane > 0.999f : plane < 0.001f) && isSealed(x, y, z, axis, positive ? 1 : -1)) continue;
                addCellColor(axis == 1 && positive, texture, tint, f);
                rgb = Shade.apply(rgb, axis, positive);
                if (merge(x, y, z, axis, positive, plane, material, rgb, kind, merger)) {
                    fullSides++;
                    continue;
                }
            } else {
                float light = (ax * Shade.factor(0, true) + ay * Shade.factor(1, ny > 0) + az * Shade.factor(2, true)) / (ax + ay + az);
                rgb = Shade.scale(rgb, light);
            }
            for (int i = 0; i < 4; i++) {
                corner[i * 3] += x;
                corner[i * 3 + 1] += y;
                corner[i * 3 + 2] += z;
            }
            out.add(corner, cornerUv, rgb, material, kind);
        }
        return fullSides > 0;
    }

    private float cross(int a, int b) {
        return (corner[3 + a] - corner[a]) * (corner[6 + b] - corner[b]) - (corner[3 + b] - corner[b]) * (corner[6 + a] - corner[a]);
    }

    private boolean isSealed(int x, int y, int z, int axis, int d) {
        int nx = x + MARGIN + (axis == 0 ? d : 0), ny = y + (axis == 1 ? d : 0), nz = z + MARGIN + (axis == 2 ? d : 0);
        return ny < 0 || (ny < height && !open[index(nx, ny, nz)]);
    }

    /** Hands the face to the merger if it spans the whole block and maps the whole texture. */
    private boolean merge(int x, int y, int z, int axis, boolean positive, float plane, int material, int rgb, int kind, FaceMerger merger) {
        int ia = axis == 0 ? 2 : 0, ib = axis == 1 ? 2 : 1;
        float u0 = 0, v0 = 0, uA = 0, vA = 0, uB = 0, vB = 0;
        int seen = 0;
        for (int i = 0; i < 4; i++) {
            float a = corner[i * 3 + ia], b = corner[i * 3 + ib], p = corner[i * 3 + axis];
            if (Math.abs(p - plane) > 0.001f || !isWhole(a) || !isWhole(b)) return false;
            int c = Math.round(a) + 2 * Math.round(b);
            if (Math.round(a) >> 1 != 0 || Math.round(b) >> 1 != 0) return false;
            seen |= 1 << c;
            float u = cornerUv[i * 2], v = cornerUv[i * 2 + 1];
            if (c == 0) { u0 = u; v0 = v; }
            else if (c == 1) { uA = u; vA = v; }
            else if (c == 2) { uB = u; vB = v; }
        }
        if (seen != 15 || !isWhole(u0) || !isWhole(v0)) return false;
        float ua = uA - u0, va = vA - v0, ub = uB - u0, vb = vB - v0;
        if (!isWhole(ua) || !isWhole(va) || !isWhole(ub) || !isWhole(vb)) return false;
        int blockA = axis == 0 ? z : x, blockB = axis == 1 ? z : y;
        float offset = plane + (axis == 0 ? x : axis == 1 ? y : z);
        if (Math.abs(offset * 16 - Math.round(offset * 16)) > 0.01f) return false;
        merger.add(Math.round(offset * 16), blockA, blockB, new FaceMerger.Look(axis, positive, material, rgb, kind,
                Math.round(ua), Math.round(ub), Math.round(va), Math.round(vb)));
        return true;
    }

    private static boolean isWhole(float f) {
        return Math.abs(f - Math.round(f)) < 0.001f;
    }
}
