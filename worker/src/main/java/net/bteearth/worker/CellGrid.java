package net.bteearth.worker;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** Coarse colour grid used for the lower detail levels. */
final class CellGrid {
    /** Cell values: empty, solid but never visible, or 0xFF000000 | rgb for a visible solid cell. */
    static final int EMPTY = 0, HIDDEN = 1;

    final int size, height, baseY;
    final int[] cells;

    CellGrid(int size, int height, int baseY) {
        this.size = size;
        this.height = height;
        this.baseY = baseY;
        this.cells = new int[size * size * height];
    }

    int index(int x, int y, int z) {
        return (y * size + z) * size + x;
    }

    int get(int x, int y, int z) {
        return cells[index(x, y, z)];
    }

    /**
     * Halves the resolution. A cell is solid when at least half of its children are,
     * which keeps one-block walls and roofs intact through every level.
     */
    CellGrid half() {
        CellGrid out = new CellGrid(size / 2, (height + 1) / 2, baseY);
        for (int y = 0; y < out.height; y++) for (int z = 0; z < out.size; z++) for (int x = 0; x < out.size; x++) {
            int solid = 0, visible = 0, r = 0, g = 0, b = 0;
            for (int i = 0; i < 8; i++) {
                int cy = y * 2 + (i >> 2);
                if (cy >= height) continue;
                int c = get(x * 2 + (i & 1), cy, z * 2 + (i >> 1 & 1));
                if (c == EMPTY) continue;
                solid++;
                if (c == HIDDEN) continue;
                visible++;
                r += c >> 16 & 255;
                g += c >> 8 & 255;
                b += c & 255;
            }
            if (solid < 4) continue;
            out.cells[out.index(x, y, z)] = visible == 0 ? HIDDEN
                    : 0xFF000000 | r / visible << 16 | g / visible << 8 | b / visible;
        }
        return out;
    }

    /** Saves the grid, so that a later change nearby does not need to read this tile's blocks again. */
    void save(Path file) throws IOException {
        Files.createDirectories(file.getParent());
        Path temporary = Files.createTempFile(file.getParent(), "new", ".tmp");
        try (var out = new GZIPOutputStream(Files.newOutputStream(temporary), 1 << 16)) {
            ByteBuffer b = ByteBuffer.allocate(12 + cells.length * 4).putInt(size).putInt(height).putInt(baseY);
            b.asIntBuffer().put(cells);
            out.write(b.array());
        }
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    /** @return null if the file does not exist */
    static CellGrid load(Path file) throws IOException {
        try (var in = new GZIPInputStream(Files.newInputStream(file), 1 << 16)) {
            ByteBuffer b = ByteBuffer.wrap(in.readAllBytes());
            CellGrid grid = new CellGrid(b.getInt(), b.getInt(), b.getInt());
            b.asIntBuffer().get(grid.cells);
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

    /** Draws the visible cells as plain coloured cubes, in units of one cell. */
    MeshBuffer mesh(int plainTexture) {
        FaceMerger.Looks looks = new FaceMerger.Looks();
        FaceMerger merger = new FaceMerger(size, height, looks);
        for (int y = 0; y < height; y++) for (int z = 0; z < size; z++) for (int x = 0; x < size; x++) {
            int c = get(x, y, z);
            if (c == EMPTY || c == HIDDEN) continue;
            for (int face = 0; face < 6; face++) {
                int axis = face >> 1;
                boolean positive = (face & 1) == 1;
                int d = positive ? 1 : -1;
                int nx = x + (axis == 0 ? d : 0), ny = y + (axis == 1 ? d : 0), nz = z + (axis == 2 ? d : 0);
                boolean inside = nx >= 0 && nz >= 0 && ny >= 0 && nx < size && nz < size && ny < height;
                if (inside ? get(nx, ny, nz) != EMPTY : ny < 0) continue;
                // slightly fewer shades let more faces merge
                int color = Shade.apply(c & 0xF8F8F8 | 0x040404, axis, positive);
                int plane = (axis == 0 ? x : axis == 1 ? y : z) + (positive ? 1 : 0);
                int a = axis == 0 ? z : x, b = axis == 1 ? z : y;
                merger.add(plane * 16, a, b, looks.id(new FaceMerger.Look(axis, positive, plainTexture, color, MeshBuffer.OPAQUE, 0, 0, 0, 0)));
            }
        }
        MeshBuffer out = new MeshBuffer();
        merger.emit(out);
        return out;
    }
}
