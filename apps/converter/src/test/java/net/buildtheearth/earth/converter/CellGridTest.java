package net.buildtheearth.earth.converter;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.ByteBuffer;
import java.nio.file.*;
import java.util.*;
import java.util.zip.GZIPOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class CellGridTest {
    private static final long GRASS = CellGrid.look(0x00FF00, 0x00FF00),
            WATER = CellGrid.water(CellGrid.look(0x0000FF, 0x0000FF));
    private static final int SIZE = 64;

    /** Grass with a stream from north to south, whose surface lies the given number of blocks lower, seen from above at each level. */
    private static int[] cellsAcross(int from, int width, int lower) {
        CellGrid grid = new CellGrid(SIZE, 32, 0);
        for (int z = 0; z < SIZE; z++)
            for (int x = 0; x < SIZE; x++) {
                boolean wet = x >= from && x < from + width;
                int top = wet ? 13 - lower : 13;
                for (int y = 0; y < top; y++) grid.cells[grid.index(x, y, z)] = CellGrid.HIDDEN;
                grid.cells[grid.index(x, top, z)] = wet ? WATER : GRASS;
            }
        int[] out = new int[5];
        for (int level = 0; level < 5; level++, grid = grid.half()) {
            int[] seen = grid.topView();
            for (int x = 0; x < grid.size; x++) {
                assertEquals(seen[x], seen[x + grid.size * (grid.size - 1)], "the same along the whole stream");
                if ((seen[x] & 255) > 0) out[level]++;
            }
        }
        return out;
    }

    @Test
    void streamsStayVisibleFromAfar() {
        for (int lower = 0; lower < 3; lower++)
            for (int from = 8; from < 24; from++) {
                int[] wide = cellsAcross(from, 3, lower);
                for (int level = 0; level < 4; level++) {
                    assertTrue(wide[level] >= 1, "gone at level " + level + " from " + from + ", " + lower + " lower");
                    assertTrue(wide[level] <= Math.ceil(3.0 / (1 << level)) + 1, "too wide at level " + level);
                }
            }
    }

    @Test
    void wideRiversKeepTheirWidth() {
        for (int from = 8; from < 24; from++) {
            int[] wide = cellsAcross(from, 32, 1);
            for (int level = 0; level < 5; level++) assertEquals(32.0 / (1 << level), wide[level], 1, "level " + level);
        }
    }

    @Test
    void ditchesDoNotFloodTheFields() {
        for (int from = 8; from < 24; from++) assertEquals(0, cellsAcross(from, 2, 0)[4]);
    }

    /** A floor with a pattern of colours, one block high. */
    private static CellGrid floor(java.util.function.IntBinaryOperator color) {
        CellGrid grid = new CellGrid(SIZE, 2, 0);
        for (int z = 0; z < SIZE; z++)
            for (int x = 0; x < SIZE; x++)
                for (int y = 0; y < 2; y++)
                    grid.cells[grid.index(x, y, z)] = CellGrid.look(color.applyAsInt(x, z), 0x808080);
        return grid;
    }

    @Test
    void smallThingsFadeInsteadOfVanishing() {
        // one block in four is red; the most common colour would be only white
        CellGrid grid = floor((x, z) -> (x & z & 1) == 1 ? 0xFF0000 : 0xFFFFFF);
        for (int level = 1; level < 4; level++) {
            grid = grid.half();
            for (int seen : grid.topView()) assertEquals(0xFFFFBFBF, seen, "level " + level);
        }
    }

    @Test
    void whatLiesBelowIsNotSeenFromAbove() {
        CellGrid grid = new CellGrid(2, 2, 0);
        for (int i = 0; i < 4; i++) grid.cells[i] = CellGrid.look(0xFF0000, 0x202020);
        for (int i = 4; i < 8; i++) grid.cells[i] = CellGrid.look(0x00FF00, 0x606060);
        assertEquals(CellGrid.look(0x00FF00, 0x404040), grid.half().get(0, 0, 0));
    }

    @Test
    void plainAreasKeepTheirExactColour() {
        Random random = new Random(1);
        int[] noise = random.ints(SIZE * SIZE, 0, 12).toArray();
        // a lawn, next to paving whose blocks differ a little
        MeshBuffer mesh = floor((x, z) -> x < 32 ? 0x5B8C3A : 0x707070 + noise[z * SIZE + x] * 0x010101)
                .mesh(7);
        Set<Integer> tops = new TreeSet<>();
        for (int i = 0; i < mesh.rects; i++)
            if (mesh.look[i].axis() == 1 && mesh.look[i].positive()) tops.add(mesh.look[i].color());
        assertTrue(tops.contains(0x5B8C3A), "the lawn");
        assertEquals(2, tops.size(), "the paving is one colour");
        assertEquals(7, mesh.look[0].texture());
    }

    @Test
    void readsGridsFromOlderVersions(@TempDir Path folder) throws Exception {
        long water = 1L << 62 | 200L << 53, old = 1L << 63 | 3L << 38 | 2L << 25 | 1L << 51 | 0x8000FF;
        Path file = folder.resolve("old.grid");
        ByteBuffer b = ByteBuffer.allocate(12 + 4 * 8)
                .putInt(2)
                .putInt(1)
                .putInt(-64)
                .putLong(0)
                .putLong(1)
                .putLong(old)
                .putLong(old | water);
        try (var out = new GZIPOutputStream(Files.newOutputStream(file))) {
            out.write(b.array());
        }
        CellGrid grid = CellGrid.load(file, new int[] {0, 0, 0x102030, 0xFFFFFF});
        long now = CellGrid.look(0x8000FF, 0x102030);
        assertArrayEquals(new long[] {0, 1, now, now | water}, grid.cells);
        grid.save(file);
        CellGrid again = CellGrid.load(file, new int[0]);
        assertArrayEquals(grid.cells, again.cells);
        assertEquals(-64, again.baseY);
    }
}
