package net.bteearth.worker;

import org.junit.jupiter.api.Test;

import java.util.Arrays;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.*;

class FaceMergerTest {
    private static FaceMerger.Look look(int texture) {
        return new FaceMerger.Look(1, true, texture, 0xFFFFFF, MeshBuffer.OPAQUE, 1, 0, 0, 1);
    }

    @Test
    void mergesAFlatSquareIntoOneQuad() {
        var looks = new FaceMerger.Looks();
        var merger = new FaceMerger(16, 32, looks);
        for (int a = 0; a < 16; a++) for (int b = 0; b < 16; b++) merger.add(16, a, b, looks.id(look(1)));
        var out = new MeshBuffer();
        merger.emit(out);
        assertEquals(1, out.rects);
        assertArrayEquals(new int[]{16, 0, 0, 16, 16}, Arrays.copyOf(out.rect, 5));
    }

    @Test
    void coversExactlyTheSameBlocks() {
        var random = new Random(1);
        var looks = new FaceMerger.Looks();
        var merger = new FaceMerger(16, 32, looks);
        int[][] expected = new int[16][16];
        for (int a = 0; a < 16; a++) for (int b = 0; b < 16; b++) {
            int texture = random.nextInt(3);
            expected[a][b] = texture;
            if (texture > 0) merger.add(16, a, b, looks.id(look(texture)));
        }
        var out = new MeshBuffer();
        merger.emit(out);
        int[][] seen = new int[16][16];
        for (int i = 0; i < out.rects; i++) {
            int[] r = Arrays.copyOfRange(out.rect, i * 5, i * 5 + 5);
            assertEquals(16, r[0]);
            for (int a = r[1]; a < r[1] + r[3]; a++) for (int b = r[2]; b < r[2] + r[4]; b++) {
                assertEquals(0, seen[a][b], "covered twice");
                seen[a][b] = out.look[i].texture();
            }
        }
        assertArrayEquals(expected, seen);
    }
}
