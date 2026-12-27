package net.bteearth.worker;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class CellGridTest {
    private static final long GRASS = CellGrid.look(1, true, 2, false, 0x79B352), WATER = CellGrid.water(CellGrid.look(3, true, 3, true, 0x3F76E4));
    private static final int SIZE = 64;

    /** Grass with a stream from north to south, whose surface lies the given number of blocks lower, seen from above at each level. */
    private static int[] cellsAcross(int from, int width, int lower) {
        CellGrid grid = new CellGrid(SIZE, 32, 0);
        for (int z = 0; z < SIZE; z++) for (int x = 0; x < SIZE; x++) {
            boolean wet = x >= from && x < from + width;
            int top = wet ? 13 - lower : 13;
            for (int y = 0; y < top; y++) grid.cells[grid.index(x, y, z)] = CellGrid.HIDDEN;
            grid.cells[grid.index(x, top, z)] = wet ? WATER : GRASS;
        }
        int[] colors = new int[4], out = new int[5];
        colors[1] = 0x00FF00;
        colors[3] = 0x0000FF;
        for (int level = 0; level < 5; level++, grid = grid.half()) {
            int[] seen = grid.topView(colors);
            for (int x = 0; x < grid.size; x++) {
                assertEquals(seen[x], seen[x + grid.size * (grid.size - 1)], "the same along the whole stream");
                if ((seen[x] & 255) > 0) out[level]++;
            }
        }
        return out;
    }

    @Test
    void streamsStayVisibleFromAfar() {
        for (int lower = 0; lower < 3; lower++) for (int from = 8; from < 24; from++) {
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
}
