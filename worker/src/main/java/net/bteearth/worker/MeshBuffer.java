package net.bteearth.worker;

import java.util.Arrays;

/** Growable lists of faces in tile-local cell units: merged rectangles, and quads of any other shape. */
final class MeshBuffer {
    static final int OPAQUE = 0, CUTOUT = 1, TRANSLUCENT = 2;

    int rects;
    /** Plane in 1/16 cell, a, b, width, height per rectangle. */
    int[] rect = new int[5 * 256];
    FaceMerger.Look[] look = new FaceMerger.Look[256];

    int quads;
    /** x, y, z per vertex. */
    float[] position = new float[12 * 64];
    /** u, v per vertex, in whole textures. */
    float[] uv = new float[8 * 64];
    /** 0xRRGGBB per quad. */
    int[] color = new int[64];
    int[] texture = new int[64];
    byte[] kind = new byte[64];

    boolean isEmpty() {
        return rects + quads == 0;
    }

    void add(int plane16, int a, int b, int w, int h, FaceMerger.Look k) {
        if (rects == look.length) {
            rect = Arrays.copyOf(rect, rects * 10);
            look = Arrays.copyOf(look, rects * 2);
        }
        int i = rects * 5;
        rect[i] = plane16;
        rect[i + 1] = a;
        rect[i + 2] = b;
        rect[i + 3] = w;
        rect[i + 4] = h;
        look[rects++] = k;
    }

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

    /** Lowest and highest point, in cells. */
    double[] heights() {
        double lo = Double.MAX_VALUE, hi = -Double.MAX_VALUE;
        for (int i = 0; i < quads * 4; i++) {
            lo = Math.min(lo, position[i * 3 + 1]);
            hi = Math.max(hi, position[i * 3 + 1]);
        }
        for (int i = 0; i < rects; i++) {
            boolean flat = look[i].axis() == 1;
            lo = Math.min(lo, flat ? rect[i * 5] / 16.0 : rect[i * 5 + 2]);
            hi = Math.max(hi, flat ? rect[i * 5] / 16.0 : rect[i * 5 + 2] + rect[i * 5 + 4]);
        }
        return new double[]{lo, hi};
    }
}
