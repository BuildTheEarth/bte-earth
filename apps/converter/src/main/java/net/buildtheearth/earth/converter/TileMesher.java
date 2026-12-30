package net.buildtheearth.earth.converter;

import de.bluecolored.bluemap.core.world.BlockState;
import de.bluecolored.bluemap.core.world.Chunk;
import de.bluecolored.bluemap.core.world.block.Block;
import de.bluecolored.bluemap.core.world.block.BlockNeighborhood;
import java.io.IOException;
import java.util.Arrays;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.concurrent.Semaphore;

/** Turns a square of blocks into a full-detail mesh plus the colour grid for the next level. Not thread-safe. */
final class TileMesher {
    static final int SIZE = 128;
    /** Extra blocks around the tile that are searched for ways into enclosed spaces. */
    private static final int MARGIN = 16;

    private static final int WIDTH = SIZE + 2 * MARGIN;

    record Result(MeshBuffer mesh, int baseY, CellGrid halfGrid) {}

    /**
     * Megabytes that all threads together may use for drawing tiles; the rest is for everything else.
     * A tile with something near the top of the world needs five times as much as others, too much for every core at once.
     */
    private static final int ROOM = (int) Math.max(1, Runtime.getRuntime().maxMemory() * 6 / 10 >> 20);

    private static final Semaphore room = new Semaphore(ROOM, true);
    /** Taller tiles do not leave their buffers for the next one. */
    private static final int USUAL_HEIGHT = 512;

    private final BlockWorld world;
    private final FaceMerger.Looks looks = new FaceMerger.Looks();
    private final BlockTypes types;
    /** Shortcut for this tile only: chunks hold their own copies of equal states. */
    private final Map<BlockState, BlockTypes.Type> recent = new IdentityHashMap<>();

    private final Hidden hidden;

    private int minX, minZ, baseY, height;
    private final Chunk[] chunks = new Chunk[(WIDTH / 16) * (WIDTH / 16)];
    /** Block type ids, 0 = not read yet. Buried blocks are never read. */
    private int[] blocks;

    private boolean[] open;
    /** Lowest block of each column that is reachable from the sky. */
    private final int[] lowest = new int[WIDTH * WIDTH];
    /** Where the plain air above each column starts. */
    private final int[] sky = new int[WIDTH * WIDTH];

    private final FaceMerger merger = new FaceMerger();
    private BlockState lastState;
    private BlockTypes.Type lastType;

    /** Tells which chunks to leave out because another world shows that place. */
    interface Hidden {
        boolean test(int chunkX, int chunkZ) throws IOException;
    }

    TileMesher(BlockWorld world, Hidden hidden) {
        this.world = world;
        this.hidden = hidden;
        this.types = new BlockTypes(world, looks);
    }

    /** @return null when the tile has no chunks to show */
    Result mesh(int tileX, int tileZ) throws IOException {
        minX = tileX * SIZE - MARGIN;
        minZ = tileZ * SIZE - MARGIN;
        recent.clear();
        lastState = null;
        if (!loadChunks()) return null;
        int needed = Math.min(ROOM, megabytes(height));
        room.acquireUninterruptibly(needed);
        try {
            return draw();
        } finally {
            if (height > USUAL_HEIGHT) {
                blocks = null;
                open = null;
            }
            room.release(needed);
        }
    }

    /** The blocks, the cells and one grid of faces for each side of each layer. */
    static int megabytes(int height) {
        long bytes = height * (WIDTH * WIDTH * 5L + SIZE * SIZE * 8L + 4 * SIZE * SIZE * 4L);
        return (int) (bytes >> 20) + 1;
    }

    private Result draw() {
        clearBuffers();
        findOpenSpace();

        merger.start(SIZE, height, looks);
        MeshBuffer out = new MeshBuffer();
        CellGrid grid = new CellGrid(SIZE, height, baseY);
        BlockNeighborhood surroundings = new BlockNeighborhood(
                new Block(world.world, 0, 0, 0), world.resources, BlockWorld.SETTINGS, world.world.getDimensionType());

        for (int z = 0; z < SIZE; z++)
            for (int x = 0; x < SIZE; x++) {
                Chunk chunk = chunkAt(x + MARGIN, z + MARGIN);
                // everything below the first block that touches open space is buried
                int column = (z + MARGIN) * WIDTH + x + MARGIN;
                int start = Math.max(
                        0,
                        Math.min(
                                lowest[column] - 1,
                                Math.min(
                                        Math.min(lowest[column - 1], lowest[column + 1]),
                                        Math.min(lowest[column - WIDTH], lowest[column + WIDTH]))));
                for (int y = 0; y < start; y++) grid.cells[grid.index(x, y, z)] = CellGrid.HIDDEN;
                for (int y = start; y < sky[column]; y++) {
                    int i = index(x + MARGIN, y, z + MARGIN);
                    if (!touchesOpenSpace(i, y)) {
                        grid.cells[grid.index(x, y, z)] = CellGrid.HIDDEN;
                        continue;
                    }
                    BlockTypes.Type type = type(x + MARGIN, y, z + MARGIN);
                    if (type.kind == BlockTypes.AIR) continue;
                    BlockTypes.Template template;
                    String picture = type.head == null
                            ? null
                            : world.heads.picture(type.head, chunk, minX + MARGIN + x, baseY + y, minZ + MARGIN + z);
                    if (picture != null) {
                        out.addHead(x, y, z, type.head.turn(), picture);
                        continue; // never solid, so there is nothing to see from afar
                    }
                    if (type.liquid) {
                        moveTo(surroundings, minX + MARGIN + x, baseY + y, minZ + MARGIN + z);
                        template = types.draw(surroundings);
                    } else {
                        template = type.template(chunk.getBiome(x & 15, baseY + y, z & 15));
                    }
                    place(type, template, x, y, z, i, merger, out);
                    BlockTypes.Type liquid = liquidFromAfar(type, template, i);
                    if (liquid != null) {
                        long look = liquid.template(chunk.getBiome(x & 15, baseY + y, z & 15))
                                .look();
                        grid.cells[grid.index(x, y, z)] = liquid.isLava() ? look : CellGrid.water(look);
                    } else if (template.solid() || type.kind == BlockTypes.OPAQUE)
                        grid.cells[grid.index(x, y, z)] = template.look();
                }
            }
        merger.emit(out);
        return new Result(out, baseY, grid.half());
    }

    /** BlueMap ignores a move by a multiple of 8 blocks in every direction, and would draw the old block again. A stop just above avoids that. */
    static void moveTo(BlockNeighborhood block, int x, int y, int z) {
        block.set(x, y + 1, z);
        block.set(x, y, z);
    }

    /**
     * The liquid that a block looks like from afar, or null. Neither its surface, which is a little lower than the block,
     * nor what is below that has whole faces, so without this rivers would be empty.
     */
    private BlockTypes.Type liquidFromAfar(BlockTypes.Type type, BlockTypes.Template template, int i) {
        if (!type.liquid) return null;
        if (type.state.isWater() || type.isLava()) return type;
        if (template.solid()) return null;
        // plants and fences in a river, but not the wet slab on a roof
        BlockTypes.Type water = types.of(BlockState.WATER);
        if (type.alwaysWet) return water;
        int row = WIDTH * height;
        for (int n : new int[] {i - height, i + height, i - row, i + row})
            if (blocks[n] != 0 && types.get(blocks[n]).state.isWater()) return water;
        return null;
    }

    private void place(
            BlockTypes.Type type,
            BlockTypes.Template template,
            int x,
            int y,
            int z,
            int i,
            FaceMerger merger,
            MeshBuffer out) {
        for (BlockTypes.Face f : template.faces()) {
            if (f.side() >= 0 && isHidden(type, x, y, z, i, f.side())) continue;
            if (f.look() >= 0) {
                int axis = f.axis();
                merger.add(
                        f.offset16() + 16 * (axis == 0 ? x : axis == 1 ? y : z),
                        axis == 0 ? z : x,
                        axis == 1 ? z : y,
                        f.look());
                continue;
            }
            float dx = x, dz = z;
            if (type.randomOffset) {
                dx += BlockTypes.plantOffset(minX + MARGIN + x, minZ + MARGIN + z, 123984);
                dz += BlockTypes.plantOffset(minX + MARGIN + x, minZ + MARGIN + z, 345542);
            }
            System.arraycopy(f.corners(), 0, corners, 0, 12);
            for (int c = 0; c < 12; c += 3) {
                corners[c] += dx;
                corners[c + 1] += y;
                corners[c + 2] += dz;
            }
            out.add(corners, f.uv(), f.color(), f.texture(), f.kind());
        }
    }

    private final float[] corners = new float[12];

    /** Whether the block next to the given side covers it, or the space there cannot be seen from outside. */
    private boolean isHidden(BlockTypes.Type type, int x, int y, int z, int i, int side) {
        int axis = side >> 1, d = (side & 1) == 1 ? 1 : -1;
        int ny = y + (axis == 1 ? d : 0);
        if (ny < 0) return true;
        if (ny >= height) return false;
        int n = i + d * (axis == 0 ? height : axis == 1 ? 1 : WIDTH * height);
        if (!open[n]) {
            // where two tiles meet, one of them may be shown in less detail: the edge must not have a gap below its top
            // block
            boolean edge = axis == 0 ? (d < 0 ? x == 0 : x == SIZE - 1) : axis == 2 && (d < 0 ? z == 0 : z == SIZE - 1);
            return !edge || type.kind != BlockTypes.OPAQUE;
        }
        BlockTypes.Type next = types.get(blocks[n]);
        return next.leaves && type.leaves || next == type && type.hidesItself;
    }

    private boolean loadChunks() throws IOException {
        boolean any = false;
        int min = Integer.MAX_VALUE, max = Integer.MIN_VALUE, n = WIDTH / 16;
        for (int cz = 0; cz < n; cz++)
            for (int cx = 0; cx < n; cx++) {
                Chunk c = world.world.getChunk((minX >> 4) + cx, (minZ >> 4) + cz);
                if (c.isGenerated() && hidden.test((minX >> 4) + cx, (minZ >> 4) + cz)) c = Chunk.EMPTY_CHUNK;
                chunks[cz * n + cx] = c;
                if (c == Chunk.ERRORED_CHUNK && world.strict)
                    throw new IllegalStateException(
                            "Cannot read chunk " + ((minX >> 4) + cx) + ", " + ((minZ >> 4) + cz));
                if (!c.isGenerated()) continue;
                any |= cx >= MARGIN / 16 && cz >= MARGIN / 16 && cx < n - MARGIN / 16 && cz < n - MARGIN / 16;
                min = Math.min(min, c.getMinY(0, 0));
                max = Math.max(max, topBlock(c));
            }
        if (!any) return false;
        baseY = Math.floorDiv(min, 16) * 16;
        height = Math.floorDiv(max - baseY, 16) * 16 + 32; // always leaves open air on top
        return true;
    }

    private void clearBuffers() {
        int volume = WIDTH * WIDTH * height;
        if (blocks == null || blocks.length < volume) {
            blocks = new int[volume];
            open = new boolean[volume];
        } else {
            Arrays.fill(blocks, 0, volume, 0);
            Arrays.fill(open, 0, volume, false);
        }
    }

    private static int topBlock(Chunk c) {
        int top = c.getMinY(0, 0);
        for (int y = c.getMaxY(0, 0); y > top; y--)
            for (int i = 0; i < 256; i++)
                if (!c.getBlockState(i & 15, y, i >> 4).isAir()) return y;
        return top;
    }

    private int index(int x, int y, int z) {
        return (z * WIDTH + x) * height + y;
    }

    private Chunk chunkAt(int x, int z) {
        return chunks[(z >> 4) * (WIDTH / 16) + (x >> 4)];
    }

    private BlockTypes.Type type(int x, int y, int z) {
        int i = index(x, y, z);
        if (blocks[i] != 0) return types.get(blocks[i]);
        BlockState state = chunkAt(x, z).getBlockState(x & 15, baseY + y, z & 15);
        BlockTypes.Type type = lastType;
        if (state != lastState) {
            type = recent.get(state);
            if (type == null) recent.put(state, type = types.of(state));
            lastState = state;
            lastType = type;
        }
        blocks[i] = type.id;
        return type;
    }

    private int[] stack = new int[1 << 16];
    private int stackSize;

    /** Marks every see-through block reachable from the sky. */
    private void findOpenSpace() {
        stackSize = 0;
        // straight down from the sky, which is nearly all of it
        for (int z = 0; z < WIDTH; z++)
            for (int x = 0; x < WIDTH; x++) {
                int i = index(x, 0, z), y = height;
                while (y > 0 && type(x, y - 1, z).kind == BlockTypes.AIR) open[i + --y] = true;
                sky[z * WIDTH + x] = y;
                while (y > 0 && type(x, y - 1, z).kind != BlockTypes.OPAQUE) open[i + --y] = true;
                lowest[z * WIDTH + x] = y;
            }
        // then sideways, below the edges of roofs
        int[] edge = lowest.clone();
        for (int z = 0; z < WIDTH; z++)
            for (int x = 0; x < WIDTH; x++) {
                int low = edge[z * WIDTH + x];
                if (x > 0) for (int y = low; y < edge[z * WIDTH + x - 1]; y++) visit(x - 1, y, z);
                if (x < WIDTH - 1) for (int y = low; y < edge[z * WIDTH + x + 1]; y++) visit(x + 1, y, z);
                if (z > 0) for (int y = low; y < edge[(z - 1) * WIDTH + x]; y++) visit(x, y, z - 1);
                if (z < WIDTH - 1) for (int y = low; y < edge[(z + 1) * WIDTH + x]; y++) visit(x, y, z + 1);
            }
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
        if (open[i] || type(x, y, z).kind == BlockTypes.OPAQUE) return;
        open[i] = true;
        lowest[z * WIDTH + x] = Math.min(lowest[z * WIDTH + x], y);
        if (stackSize == stack.length) stack = Arrays.copyOf(stack, stackSize * 2);
        stack[stackSize++] = i;
    }

    private boolean touchesOpenSpace(int i, int y) {
        int row = WIDTH * height;
        return open[i]
                || (y > 0 && open[i - 1])
                || (y < height - 1 && open[i + 1])
                || open[i - height]
                || open[i + height]
                || open[i - row]
                || open[i + row];
    }
}
