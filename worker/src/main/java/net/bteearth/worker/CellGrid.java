package net.bteearth.worker;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** Coarse grid of block looks, used for the lower detail levels. */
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
     * @param top, side atlas indices of textures without holes, below 8192
     * @param tint      biome colour, applied to the faces that have it
     */
    static long look(int top, boolean tintTop, int side, boolean tintSide, int tint) {
        return VISIBLE | (long) top << 38 | (long) side << 25 | (tintTop ? 1L << 51 : 0) | (tintSide ? 1L << 52 : 0) | tint & 0xFFFFFF;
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
     * It gets the most common look among its children, the upper one if there is a tie, or that of water if there is enough of it on top.
     */
    CellGrid half() {
        CellGrid out = new CellGrid(size / 2, (height + 1) / 2, baseY);
        long[] looks = new long[8];
        for (int y = 0; y < out.height; y++) for (int z = 0; z < out.size; z++) for (int x = 0; x < out.size; x++) {
            int solid = 0, visible = 0, wet = 0, columns = 0;
            long water = EMPTY;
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
                if ((c & WATER) != 0 && c != HIDDEN) water = c;
                else if (c != HIDDEN) looks[visible++] = c & ~WET;
            }
            if (solid < 4) continue;
            wet /= 4;
            if (water != EMPTY && (wet >= LOOKS_WET || visible == 0)) {
                looks[0] = water & ~WET;
                visible = 1;
            }
            long best = HIDDEN;
            for (int i = 0, most = 0; i < visible; i++) {
                int n = 0;
                for (int j = i; j < visible; j++) if (looks[j] == looks[i]) n++;
                if (n > most) {
                    most = n;
                    best = looks[i];
                }
            }
            out.cells[out.index(x, y, z)] = best == HIDDEN ? HIDDEN : best | (long) wet << WET_SHIFT;
        }
        return out;
    }

    /** Saves the grid, so that a later change nearby does not need to read this tile's blocks again. */
    void save(Path file) throws IOException {
        Files.createDirectories(file.getParent());
        Path temporary = Files.createTempFile(file.getParent(), "new", ".tmp");
        try (var out = new GZIPOutputStream(Files.newOutputStream(temporary), 1 << 16)) {
            ByteBuffer b = ByteBuffer.allocate(12 + cells.length * 8).putInt(size).putInt(height).putInt(baseY);
            b.asLongBuffer().put(cells);
            out.write(b.array());
        }
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    /** @return null if the file does not exist */
    static CellGrid load(Path file) throws IOException {
        try (var in = new GZIPInputStream(Files.newInputStream(file), 1 << 16)) {
            ByteBuffer b = ByteBuffer.wrap(in.readAllBytes());
            CellGrid grid = new CellGrid(b.getInt(), b.getInt(), b.getInt());
            b.asLongBuffer().get(grid.cells);
            return grid;
        } catch (NoSuchFileException e) {
            return null;
        }
    }

    /** Joins four quarter grids (x + 2 * z order, null = nothing generated) into one. */
    static CellGrid join(CellGrid[] parts, int partSize, int cellBlocks) {
        int minY = Integer.MAX_VALUE, maxY = Integer.MIN_VALUE;
        for (CellGrid p : parts) if (p != null) {
            minY = Math.min(minY, p.baseY);
            maxY = Math.max(maxY, p.baseY + p.height * cellBlocks);
        }
        CellGrid out = new CellGrid(partSize * 2, (maxY - minY) / cellBlocks, minY);
        for (int i = 0; i < 4; i++) if (parts[i] != null) {
            CellGrid p = parts[i];
            int dy = (p.baseY - minY) / cellBlocks, dx = (i & 1) * partSize, dz = (i >> 1) * partSize;
            for (int y = 0; y < p.height; y++) for (int z = 0; z < partSize; z++)
                System.arraycopy(p.cells, p.index(0, y, z), out.cells, out.index(dx, y + dy, z + dz), partSize);
        }
        return out;
    }

    /** Colours seen from straight above, 0 where there is nothing. */
    int[] topView(int[] averageColors) {
        int[] out = new int[size * size];
        for (int z = 0; z < size; z++) for (int x = 0; x < size; x++) for (int y = height - 1; y >= 0; y--) {
            long c = get(x, y, z);
            if (c == EMPTY || c == HIDDEN) continue;
            int rgb = averageColors[(int) (c >> 38) & 8191];
            if ((c >> 51 & 1) == 1) rgb = (rgb >> 16 & 255) * ((int) c >> 16 & 255) / 255 << 16 | (rgb >> 8 & 255) * ((int) c >> 8 & 255) / 255 << 8 | (rgb & 255) * ((int) c & 255) / 255;
            out[z * size + x] = 0xFF000000 | rgb;
            break;
        }
        return out;
    }

    /**
     * Draws the visible cells as cubes, in units of one cell. Textures keep their real size, so they repeat inside a cell.
     * @param cellBlocks blocks per cell
     */
    MeshBuffer mesh(int cellBlocks) {
        FaceMerger.Looks looks = new FaceMerger.Looks();
        FaceMerger merger = new FaceMerger(size, height, looks);
        for (int y = 0; y < height; y++) for (int z = 0; z < size; z++) for (int x = 0; x < size; x++) {
            long c = get(x, y, z);
            if (c == EMPTY || c == HIDDEN) continue;
            for (int face = 0; face < 6; face++) {
                int axis = face >> 1;
                boolean positive = (face & 1) == 1;
                int d = positive ? 1 : -1;
                int nx = x + (axis == 0 ? d : 0), ny = y + (axis == 1 ? d : 0), nz = z + (axis == 2 ? d : 0);
                boolean inside = nx >= 0 && nz >= 0 && ny >= 0 && nx < size && nz < size && ny < height;
                if (inside ? get(nx, ny, nz) != EMPTY : ny < 0) continue;
                boolean top = axis == 1 && positive, tinted = (c >> (top ? 51 : 52) & 1) == 1;
                int texture = (int) (c >> (top ? 38 : 25)) & 8191, color = Shade.apply(tinted ? (int) c & 0xFFFFFF : 0xFFFFFF, axis, positive);
                int plane = (axis == 0 ? x : axis == 1 ? y : z) + (positive ? 1 : 0);
                int a = axis == 0 ? z : x, b = axis == 1 ? z : y;
                merger.add(plane * 16, a, b, looks.id(new FaceMerger.Look(axis, positive, texture, color, MeshBuffer.OPAQUE,
                        cellBlocks, 0, 0, axis == 1 ? cellBlocks : -cellBlocks)));
            }
        }
        MeshBuffer out = new MeshBuffer();
        merger.emit(out);
        return out;
    }
}
