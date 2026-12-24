package net.bteearth.worker;

import java.util.Arrays;

/** Growable list of coloured, textured quads in tile-local block units. */
final class MeshBuffer {
    static final int OPAQUE = 0, CUTOUT = 1, TRANSLUCENT = 2;

    int quads;
    /** x, y, z per vertex. */
    float[] position = new float[12 * 256];
    /** u, v per vertex, in whole textures. */
    float[] uv = new float[8 * 256];
    /** 0xRRGGBB per quad. */
    int[] color = new int[256];
    int[] texture = new int[256];
    byte[] kind = new byte[256];

    void add(float[] p, float[] t, int color, int texture, int kind) {
        if (quads == this.color.length) {
            int n = quads * 2;
            position = Arrays.copyOf(position, n * 12);
            uv = Arrays.copyOf(uv, n * 8);
            this.color = Arrays.copyOf(this.color, n);
            this.texture = Arrays.copyOf(this.texture, n);
            this.kind = Arrays.copyOf(this.kind, n);
        }
        System.arraycopy(p, 0, position, quads * 12, 12);
        System.arraycopy(t, 0, uv, quads * 8, 8);
        this.color[quads] = color;
        this.texture[quads] = texture;
        this.kind[quads++] = (byte) kind;
    }
}
