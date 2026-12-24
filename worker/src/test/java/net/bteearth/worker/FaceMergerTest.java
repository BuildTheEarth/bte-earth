package net.bteearth.worker;

import org.junit.jupiter.api.Test;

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
        assertEquals(1, out.quads);
        assertEquals(256, area(out, 0), 0.6);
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
        for (int q = 0; q < out.quads; q++) {
            float minX = 99, minZ = 99, maxX = -1, maxZ = -1;
            for (int c = 0; c < 4; c++) {
                // neighbours overlap a little on purpose
                float x = Math.round(out.position[q * 12 + c * 3]), z = Math.round(out.position[q * 12 + c * 3 + 2]);
                assertEquals(1, out.position[q * 12 + c * 3 + 1]);
                minX = Math.min(minX, x); maxX = Math.max(maxX, x);
                minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
            }
            for (int x = (int) minX; x < maxX; x++) for (int z = (int) minZ; z < maxZ; z++) {
                assertEquals(0, seen[x][z], "covered twice");
                seen[x][z] = out.texture[q];
            }
        }
        assertArrayEquals(expected, seen);
    }

    private static double area(MeshBuffer m, int quad) {
        float[] p = m.position;
        int i = quad * 12;
        double ux = p[i + 3] - p[i], uz = p[i + 5] - p[i + 2], vx = p[i + 9] - p[i], vz = p[i + 11] - p[i + 2];
        return Math.abs(ux * vz - uz * vx);
    }
}
