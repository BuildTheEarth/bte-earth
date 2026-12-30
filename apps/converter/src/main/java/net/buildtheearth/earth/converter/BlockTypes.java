package net.buildtheearth.earth.converter;

import de.bluecolored.bluemap.core.map.hires.ArrayTileModel;
import de.bluecolored.bluemap.core.map.hires.TileModelAccess;
import de.bluecolored.bluemap.core.map.hires.TileModelView;
import de.bluecolored.bluemap.core.map.hires.block.BlockStateModelRenderer;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import de.bluecolored.bluemap.core.util.math.Color;
import de.bluecolored.bluemap.core.world.*;
import de.bluecolored.bluemap.core.world.biome.Biome;
import de.bluecolored.bluemap.core.world.block.BlockAccess;
import de.bluecolored.bluemap.core.world.block.BlockNeighborhood;
import java.util.*;

/**
 * Draws each kind of block once through BlueMap and keeps the result, instead of once per block in the world.
 * Randomly rotated variants therefore always look the same, which also lets their faces merge. Not thread-safe.
 */
final class BlockTypes {
    static final byte AIR = 1, SEE_THROUGH = 2, OPAQUE = 3;

    /** Index 0 means "not looked up yet". */
    final class Type {
        /** For heads that are drawn with their own picture, otherwise null. */
        final Heads.Kind head;

        final int id;
        final BlockState state;
        final byte kind;
        /** Liquids depend on their neighbours and are drawn block by block. */
        final boolean liquid;

        final boolean alwaysWet, leaves, hidesItself, randomOffset;
        private Biome lastBiome;
        private Template last;
        private final Map<Biome, Template> templates = new IdentityHashMap<>();

        private Type(int id, BlockState state) {
            this.id = id;
            this.state = state;
            BlockProperties p = world.resources.getBlockProperties(state);
            this.kind = state.isAir() ? AIR : p.isCulling() ? OPAQUE : SEE_THROUGH;
            this.alwaysWet = p.isAlwaysWaterlogged();
            this.liquid = state.isWater() || state.isWaterlogged() || alwaysWet || isLava();
            this.leaves = state.getId().getValue().endsWith("_leaves");
            this.hidesItself = p.getCullingIdentical();
            this.randomOffset = p.isRandomOffset();
            this.head = Heads.kind(state);
        }

        boolean isLava() {
            return state.getId().getValue().equals("lava");
        }

        Template template(Biome biome) {
            if (biome != lastBiome) {
                last = templates.computeIfAbsent(biome, b -> draw(state, b));
                lastBiome = biome;
            }
            return last;
        }
    }

    /**
     * @param faces     every face of the block, none hidden
     * @param look      look from afar, as stored in {@link CellGrid}
     * @param solid     whether it counts as solid from afar
     */
    record Template(Face[] faces, long look, boolean solid) {}

    /**
     * @param side     0..5 (axis * 2 + positive) if the face lies on the block's border, otherwise -1
     * @param look     merger look id if the face covers the whole block, otherwise -1
     * @param offset16 position along the axis in 1/16 block, for mergeable faces
     */
    record Face(
            int side,
            int look,
            int axis,
            int offset16,
            float[] corners,
            float[] uv,
            int color,
            int texture,
            int kind) {}

    private final BlockWorld world;
    private final FaceMerger.Looks looks;
    private final BlockStateModelRenderer renderer;
    private final ArrayTileModel model = new ArrayTileModel(64);
    private final TileModelView view = new TileModelView(model);
    private final Color ignored = new Color();
    private final Map<BlockState, Type> byState = new HashMap<>();
    private final List<Type> byId = new ArrayList<>(Collections.singletonList(null));

    BlockTypes(BlockWorld world, FaceMerger.Looks looks) {
        this.world = world;
        this.looks = looks;
        this.renderer = new BlockStateModelRenderer(world.resources, world.gallery, BlockWorld.SETTINGS);
    }

    Type of(BlockState state) {
        Type type = byState.get(state);
        if (type == null) {
            type = new Type(byId.size(), state);
            byId.add(type);
            byState.put(state, type);
        }
        return type;
    }

    Type get(int id) {
        return byId.get(id);
    }

    private Template draw(BlockState state, Biome biome) {
        Template t = draw(new BlockNeighborhood(
                new LoneBlock(state, biome), world.resources, BlockWorld.SETTINGS, world.world.getDimensionType()));
        // BlueMap shifts plants depending on their position; undo the shift it chose for the lone block at 0, 0
        if (world.resources.getBlockProperties(state).isRandomOffset())
            for (Face f : t.faces)
                for (int c = 0; c < 12; c += 3) {
                    f.corners[c] -= plantOffset(0, 0, 123984);
                    f.corners[c + 2] -= plantOffset(0, 0, 345542);
                }
        return t;
    }

    /** Same shift as BlueMap's ResourceModelRenderer. */
    static float plantOffset(int x, int z, long seed) {
        long hash = x * 73428767L ^ z * 4382893L ^ seed * 457;
        return ((hash * (hash + 456149) & 0x00ffffff) / (float) 0x01000000 - 0.5f) * 0.75f;
    }

    /** Draws one block, leaving out faces that BlueMap finds hidden by the given surroundings. */
    Template draw(BlockNeighborhood block) {
        model.clear();
        renderer.render(block, view.initialize(), ignored);

        float[] pos = TileModelAccess.positions(model),
                uvs = TileModelAccess.uvs(model),
                tint = TileModelAccess.colors(model);
        int[] materials = TileModelAccess.materials(model);
        // texture and tint of the first top and side face, preferring faces without holes, such as dirt behind a grass
        // overlay
        int[] top = {-1, 0, 9}, side = {-1, 0, 9};
        boolean solid = false;
        List<Face> faces = new ArrayList<>();
        // BlueMap always writes a quad as the triangles (0, 1, 2) and (0, 2, 3)
        for (int f = 0; f + 1 < model.size(); f += 2) {
            float[] corner = new float[12], uv = new float[8];
            System.arraycopy(pos, f * 9, corner, 0, 9);
            System.arraycopy(pos, f * 9 + 15, corner, 9, 3);
            System.arraycopy(uvs, f * 6, uv, 0, 6);
            System.arraycopy(uvs, f * 6 + 10, uv, 6, 2);
            Texture texture = world.textures.get(materials[f]);
            Color c = texture.getColorStraight();
            int kind = texture.isHalfTransparent()
                    ? MeshBuffer.TRANSLUCENT
                    : c.a < 0.999f ? MeshBuffer.CUTOUT : MeshBuffer.OPAQUE;
            int rgb = rgb(tint[f * 3], tint[f * 3 + 1], tint[f * 3 + 2]);

            float nx = cross(corner, 1, 2), ny = cross(corner, 2, 0), nz = cross(corner, 0, 1);
            float ax = Math.abs(nx),
                    ay = Math.abs(ny),
                    az = Math.abs(nz),
                    length = (float) Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (length < 1e-6f) continue;
            int axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
            boolean positive = (axis == 0 ? nx : axis == 1 ? ny : nz) > 0;
            boolean aligned = Math.max(ax, Math.max(ay, az)) / length > 0.999f;

            int[] seen = aligned && axis == 1 && positive ? top : side;
            if (kind < seen[2] && (seen == top || axis != 1 || seen[0] < 0)) {
                seen[0] = world.atlas.solid[materials[f]];
                seen[1] = rgb;
                seen[2] = axis == 1 && seen == side ? 8 : kind;
            }
            if (!aligned) {
                float light = (ax * Shade.factor(0, true) + ay * Shade.factor(1, ny > 0) + az * Shade.factor(2, true))
                        / (ax + ay + az);
                faces.add(new Face(-1, -1, axis, 0, corner, uv, Shade.scale(rgb, light), materials[f], kind));
                continue;
            }
            rgb = Shade.apply(rgb, axis, positive);
            float plane = corner[axis];
            int border = (positive ? plane > 0.999f : plane < 0.001f) ? axis * 2 + (positive ? 1 : 0) : -1;
            int lookId = look(corner, uv, axis, positive, plane, materials[f], rgb, kind);
            solid |= lookId >= 0;
            faces.add(new Face(border, lookId, axis, Math.round(plane * 16), corner, uv, rgb, materials[f], kind));
        }
        if (top[0] < 0) top = side;
        if (side[0] < 0) side = top;
        long look = top[0] < 0
                ? CellGrid.HIDDEN
                : CellGrid.look(
                        Shade.multiply(world.atlas.average[top[0]], top[1]),
                        Shade.multiply(world.atlas.average[side[0]], side[1]));
        return new Template(faces.toArray(Face[]::new), look, solid);
    }

    private static int rgb(float r, float g, float b) {
        return Math.clamp((int) (r * 255), 0, 255) << 16
                | Math.clamp((int) (g * 255), 0, 255) << 8
                | Math.clamp((int) (b * 255), 0, 255);
    }

    private static float cross(float[] p, int a, int b) {
        return (p[3 + a] - p[a]) * (p[6 + b] - p[b]) - (p[3 + b] - p[b]) * (p[6 + a] - p[a]);
    }

    /** @return a look id if the face spans the whole block and shows the whole texture, otherwise -1 */
    private int look(
            float[] corner, float[] uv, int axis, boolean positive, float plane, int texture, int rgb, int kind) {
        int ia = axis == 0 ? 2 : 0, ib = axis == 1 ? 2 : 1, seen = 0;
        float[] u = new float[4], v = new float[4];
        for (int i = 0; i < 4; i++) {
            float a = corner[i * 3 + ia], b = corner[i * 3 + ib];
            if (Math.abs(corner[i * 3 + axis] - plane) > 0.001f
                    || !isWhole(a)
                    || !isWhole(b)
                    || !isWhole(uv[i * 2])
                    || !isWhole(uv[i * 2 + 1])) return -1;
            int c = Math.round(a) + 2 * Math.round(b);
            if (c < 0 || c > 3) return -1;
            seen |= 1 << c;
            u[c] = uv[i * 2];
            v[c] = uv[i * 2 + 1];
        }
        if (seen != 15 || Math.abs(plane * 16 - Math.round(plane * 16)) > 0.01f) return -1;
        return looks.id(new FaceMerger.Look(
                axis,
                positive,
                texture,
                rgb,
                kind,
                Math.round(u[1] - u[0]),
                Math.round(u[2] - u[0]),
                Math.round(v[1] - v[0]),
                Math.round(v[2] - v[0])));
    }

    private static boolean isWhole(float f) {
        return Math.abs(f - Math.round(f)) < 0.001f;
    }

    /** A block with nothing around it. */
    private static final class LoneBlock implements BlockAccess {
        private final BlockState state;
        private final Biome biome;
        private int x, y, z;

        LoneBlock(BlockState state, Biome biome) {
            this.state = state;
            this.biome = biome;
        }

        @Override
        public void set(int x, int y, int z) {
            this.x = x;
            this.y = y;
            this.z = z;
        }

        @Override
        public BlockAccess copy() {
            LoneBlock b = new LoneBlock(state, biome);
            b.set(x, y, z);
            return b;
        }

        @Override
        public int getX() {
            return x;
        }

        @Override
        public int getY() {
            return y;
        }

        @Override
        public int getZ() {
            return z;
        }

        @Override
        public BlockState getBlockState() {
            return x == 0 && y == 0 && z == 0 ? state : BlockState.AIR;
        }

        @Override
        public LightData getLightData() {
            return new LightData(15, 0);
        }

        @Override
        public Biome getBiome() {
            return biome;
        }

        @Override
        public BlockEntity getBlockEntity() {
            return null;
        }

        @Override
        public boolean hasOceanFloorY() {
            return false;
        }

        @Override
        public int getOceanFloorY() {
            return 0;
        }
    }
}
