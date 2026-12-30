package net.buildtheearth.earth.converter;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/**
 * Coarse grid of colours, used for the lower detail levels. Blocks are at most two pixels wide there, so nobody would see their textures;
 * colours can be blended, so that small things fade into their surroundings instead of coming and going.
 */
final class CellGrid {
    /** Cell values: empty, solid but never visible, or a look made by {@link #look}. */
    static final long EMPTY = 0, HIDDEN = 1;

    private static final long VISIBLE = 1L << 63, WATER = 1L << 62;
    /** Bits 53 to 61 tell how much of the surface is water, also if the cell looks like something else. */
    private static final int WET_SHIFT = 53, ALL_WET = 256;

    private static final long WET = 511L << WET_SHIFT;
    /** A cell looks like water from this share on. Less than half, or streams would come and go along their way. */
    private static final int LOOKS_WET = ALL_WET / 4;

    /**
     * How a solid cell looks from afar.
     * @param top, side colours of the upward face and of the others
     */
    static long look(int top, int side) {
        return VISIBLE | (long) (top & 0xFFFFFF) << 24 | side & 0xFFFFFF;
    }

    private static int top(long cell) {
        return (int) (cell >> 24) & 0xFFFFFF;
    }

    private static int side(long cell) {
        return (int) cell & 0xFFFFFF;
    }

    /** Adds up colours. */
    private static final class Mix {
        private long r, g, b;
        private int n;

        void clear() {
            r = g = b = 0;
            n = 0;
        }

        void add(int rgb) {
            r += rgb >> 16 & 255;
            g += rgb >> 8 & 255;
            b += rgb & 255;
            n++;
        }

        int color() {
            return (int) ((r + n / 2) / n << 16 | (g + n / 2) / n << 8 | (b + n / 2) / n);
        }
    }

    /** Makes a look count as water, which stays visible from further away than other narrow things. */
    static long water(long look) {
        return look | WATER | (long) ALL_WET << WET_SHIFT;
    }

    private static int wet(long cell) {
        return (int) ((cell & WET) >> WET_SHIFT);
    }

    final int size, height, baseY;
    final long[] cells;

    CellGrid(int size, int height, int baseY) {
        this.size = size;
        this.height = height;
        this.baseY = baseY;
        this.cells = new long[size * size * height];
    }

    int index(int x, int y, int z) {
        return (y * size + z) * size + x;
    }

    long get(int x, int y, int z) {
        return cells[index(x, y, z)];
    }

    /**
     * Halves the resolution. A cell is solid when at least half of its children are,
     * which keeps one-block walls and roofs intact through every level.
     * Its top has the average colour of what one sees of its children from above, its sides that of all of them. It is water if there is enough of that on top.
     */
    CellGrid half() {
        CellGrid out = new CellGrid(size / 2, (height + 1) / 2, baseY);
        Mix tops = new Mix(), sides = new Mix(), waters = new Mix();
        for (int y = 0; y < out.height; y++)
            for (int z = 0; z < out.size; z++)
                for (int x = 0; x < out.size; x++) {
                    if (y * 2 + 1 < height) {
                        // most of a tile is plain air or buried
                        int i = index(x * 2, y * 2, z * 2), up = i + size * size;
                        long c = cells[i];
                        if ((c == EMPTY || c == HIDDEN)
                                && cells[i + 1] == c
                                && cells[i + size] == c
                                && cells[i + size + 1] == c
                                && cells[up] == c
                                && cells[up + 1] == c
                                && cells[up + size] == c
                                && cells[up + size + 1] == c) {
                            out.cells[out.index(x, y, z)] = c;
                            continue;
                        }
                    }
                    int solid = 0, wet = 0, columns = 0, seen = 0;
                    tops.clear();
                    sides.clear();
                    waters.clear();
                    for (int i = 7; i >= 0; i--) {
                        int cy = y * 2 + (i >> 2);
                        if (cy >= height) continue;
                        long c = get(x * 2 + (i & 1), cy, z * 2 + (i >> 1 & 1));
                        if (c == EMPTY) continue;
                        solid++;
                        // the upper one of each column is what one sees
                        if ((columns >> (i & 3) & 1) == 0) {
                            columns |= 1 << (i & 3);
                            wet += wet(c);
                        }
                        if (c == HIDDEN) continue;
                        if ((c & WATER) != 0) {
                            waters.add(top(c));
                            continue;
                        }
                        sides.add(side(c));
                        // not what lies below another one
                        if ((seen >> (i & 3) & 1) == 0) {
                            seen |= 1 << (i & 3);
                            tops.add(top(c));
                        }
                    }
                    if (solid < 4) continue;
                    wet /= 4;
                    long look = waters.n > 0 && (wet >= LOOKS_WET || sides.n == 0)
                            ? look(waters.color(), waters.color()) | WATER
                            : sides.n > 0 ? look(tops.color(), sides.color()) : HIDDEN;
                    out.cells[out.index(x, y, z)] = look == HIDDEN ? HIDDEN : look | (long) wet << WET_SHIFT;
                }
        return out;
    }

    /** First number of a file with colours. Older ones start with the size. */
    private static final int COLORS = -1;

    /** Older cells have the numbers of two textures, a tint, and which of them have that tint. They are used until everything around them is converted again. */
    private static long fromTextures(long c, int[] average) {
        if (c == EMPTY || c == HIDDEN) return c;
        int tint = (int) c & 0xFFFFFF, top = average[(int) (c >> 38) & 8191], side = average[(int) (c >> 25) & 8191];
        return look(
                        (c >> 51 & 1) == 1 ? Shade.multiply(top, tint) : top,
                        (c >> 52 & 1) == 1 ? Shade.multiply(side, tint) : side)
                | c & (WATER | WET);
    }

    /** Saves the grid, so that a later change nearby does not need to read this tile's blocks again. */
    void save(Path file) throws IOException {
        Files.createDirectories(file.getParent());
        Path temporary = Files.createTempFile(file.getParent(), "new", ".tmp");
        try (var out = new GZIPOutputStream(Files.newOutputStream(temporary), 1 << 16)) {
            ByteBuffer b = ByteBuffer.allocate(16 + cells.length * 8)
                    .putInt(COLORS)
                    .putInt(size)
                    .putInt(height)
                    .putInt(baseY);
            b.asLongBuffer().put(cells);
            out.write(b.array());
        }
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    /**
     * @param average colours of the textures, which files from older versions name
     * @return null if the file does not exist
     */
    static CellGrid load(Path file, int[] average) throws IOException {
        try (var in = new GZIPInputStream(Files.newInputStream(file), 1 << 16)) {
            ByteBuffer b = ByteBuffer.wrap(in.readAllBytes());
            int first = b.getInt();
            CellGrid grid = new CellGrid(first == COLORS ? b.getInt() : first, b.getInt(), b.getInt());
            b.asLongBuffer().get(grid.cells);
            if (first != COLORS)
                for (int i = 0; i < grid.cells.length; i++) grid.cells[i] = fromTextures(grid.cells[i], average);
            return grid;
        } catch (NoSuchFileException e) {
            return null;
        }
    }

    /** Joins four quarter grids (x + 2 * z order, null = nothing generated) into one. */
    static CellGrid join(CellGrid[] parts, int partSize, int cellBlocks) {
        int minY = Integer.MAX_VALUE, maxY = Integer.MIN_VALUE;
        for (CellGrid p : parts)
            if (p != null) {
                minY = Math.min(minY, p.baseY);
                maxY = Math.max(maxY, p.baseY + p.height * cellBlocks);
            }
        CellGrid out = new CellGrid(partSize * 2, (maxY - minY) / cellBlocks, minY);
        for (int i = 0; i < 4; i++)
            if (parts[i] != null) {
                CellGrid p = parts[i];
                int dy = (p.baseY - minY) / cellBlocks, dx = (i & 1) * partSize, dz = (i >> 1) * partSize;
                for (int y = 0; y < p.height; y++)
                    for (int z = 0; z < partSize; z++)
                        System.arraycopy(p.cells, p.index(0, y, z), out.cells, out.index(dx, y + dy, z + dz), partSize);
            }
        return out;
    }

    /** Colours seen from straight above, 0 where there is nothing. */
    int[] topView() {
        int[] out = new int[size * size];
        for (int z = 0; z < size; z++)
            for (int x = 0; x < size; x++)
                for (int y = height - 1; y >= 0; y--) {
                    long c = get(x, y, z);
                    if (c == EMPTY || c == HIDDEN) continue;
                    out[z * size + x] = 0xFF000000 | top(c);
                    break;
                }
        return out;
    }

    /**
     * Neighbouring faces get exactly the same colour if theirs differ by at most this much, or hardly any could be merged. Walls may differ more.
     * With these numbers, files are about 5% larger than with one texture per face; exact colours would take 50% more.
     */
    private static final int ALIKE = 24, ALIKE_SIDE = 40;
    /** Colours that share a step of this size become one. */
    private static final int ROUND = 32;

    /** Few colours for many: those that are close together all become their average, so that large plain areas keep their own. */
    private static final class Palette {
        private static final int STEPS = 255 / ROUND + 1;
        private final Mix[] mixes = new Mix[STEPS * STEPS * STEPS];

        private static int index(int c) {
            return ((c >> 16 & 255) / ROUND * STEPS + (c >> 8 & 255) / ROUND) * STEPS + (c & 255) / ROUND;
        }

        void add(int color) {
            int i = index(color);
            if (mixes[i] == null) mixes[i] = new Mix();
            mixes[i].add(color);
        }

        int get(int color) {
            return mixes[index(color)].color();
        }
    }

    /** Colours of the faces to one side, so far. */
    private final class Paint {
        private final int[] colors = new int[size * size], levels = new int[size * size];
        private final int axis;
        private final boolean up;
        private final Palette palette = new Palette();

        Paint(int side) {
            this.axis = side >> 1;
            this.up = side == 3;
            java.util.Arrays.fill(levels, -2);
        }

        /** Cells have to come in the order y, z, x. */
        int color(int x, int y, int z, int wanted) {
            int i = z * size + x, best = palette.get(wanted), least = (up ? ALIKE : ALIKE_SIDE) + 1;
            for (int k = 0; k < 3; k++) {
                if (k == axis) continue;
                if (k == 0 ? x == 0 : k == 2 && z == 0) continue;
                int j = k == 0 ? i - 1 : k == 2 ? i - size : i;
                if (levels[j] != (k == 1 ? y - 1 : y)) continue;
                int c = colors[j],
                        d =
                                Math.max(
                                        Math.abs((c >> 16 & 255) - (wanted >> 16 & 255)),
                                        Math.max(
                                                Math.abs((c >> 8 & 255) - (wanted >> 8 & 255)),
                                                Math.abs((c & 255) - (wanted & 255))));
                if (d < least) {
                    least = d;
                    best = c;
                }
            }
            colors[i] = best;
            levels[i] = y;
            return best;
        }
    }

    /**
     * Draws the visible cells as cubes, in units of one cell.
     * @param white texture that shows a colour as it is
     */
    MeshBuffer mesh(int white) {
        FaceMerger.Looks looks = new FaceMerger.Looks();
        FaceMerger merger = new FaceMerger();
        merger.start(size, height, looks);
        Paint[] paints = new Paint[6];
        for (int i = 0; i < 6; i++) paints[i] = new Paint(i);
        for (long c : cells)
            if (c != EMPTY && c != HIDDEN) for (int i = 0; i < 6; i++) paints[i].palette.add(i == 3 ? top(c) : side(c));
        for (int y = 0; y < height; y++)
            for (int z = 0; z < size; z++)
                for (int x = 0; x < size; x++) {
                    long c = get(x, y, z);
                    if (c == EMPTY || c == HIDDEN) continue;
                    for (int face = 0; face < 6; face++) {
                        int axis = face >> 1;
                        boolean positive = (face & 1) == 1;
                        int d = positive ? 1 : -1;
                        int nx = x + (axis == 0 ? d : 0), ny = y + (axis == 1 ? d : 0), nz = z + (axis == 2 ? d : 0);
                        boolean inside = nx >= 0 && nz >= 0 && ny >= 0 && nx < size && nz < size && ny < height;
                        if (inside ? get(nx, ny, nz) != EMPTY : ny < 0) continue;
                        int color = Shade.apply(
                                paints[face].color(x, y, z, axis == 1 && positive ? top(c) : side(c)), axis, positive);
                        int plane = (axis == 0 ? x : axis == 1 ? y : z) + (positive ? 1 : 0);
                        int a = axis == 0 ? z : x, b = axis == 1 ? z : y;
                        merger.add(
                                plane * 16,
                                a,
                                b,
                                looks.id(new FaceMerger.Look(
                                        axis, positive, white, color, MeshBuffer.OPAQUE, 1, 0, 0, axis == 1 ? 1 : -1)));
                    }
                }
        MeshBuffer out = new MeshBuffer();
        merger.emit(out);
        return out;
    }
}
