package net.buildtheearth.earth.converter;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.*;
import net.buildtheearth.earth.projection.BteProjection;
import net.buildtheearth.earth.projection.OutOfBoundsException;

/**
 * Writes a mesh in the map's own format, which apps/frontend/src/world/mesh.ts reads. Everything is little-endian:
 * <pre>
 * uint32    "BTE4", or "BTE5" if there are heads
 * uint32    number of quads of any shape: opaque, with holes, translucent
 * uint32    number of rectangles for each kind and side: kind * 6 + axis * 2 + (faces the positive direction)
 * float64   x 3: earth-centred position of the tile's corner
 * float32   x 12: metres that one cell to the east, up, and south moves, and what is added for x * z
 * float32   blocks per cell, lowest and highest point in cells
 * uint32    number of looks, then for each: red, green, blue, turn (1 = texture on its side, 2 = u backwards, 4 = v backwards), uint16 texture
 * bytes     rectangles, column by column: plane, b (both as steps from the last one), a, width - 1, height - 1, look
 * bytes     quads, column by column: 12 coordinates, 8 texture coordinates, texture, red, green, blue
 * uint32    only with heads, as all that follows: number of heads
 * bytes     heads, column by column: x, y, z, turn (0 to 15 from north by east, 16 to 19 on a wall), picture
 * ascii     x 64 for each picture: its name, filled up with spaces
 * uint32    number of pictures
 * </pre>
 * Numbers of 16 bits are split into a column of low and one of high bytes, because similar bytes next to each other compress far better.
 * Rectangles are sorted by kind and side, so that sides that face away can be skipped.
 */
final class TileWriter {
    private static final int MAGIC = 0x34455442, MAGIC_WITH_HEADS = 0x35455442;
    /** Steps per cell for the corners of quads. They may stick out one cell to every side, and be up to 2000 cells high. */
    static final int STEPS = 256, STEPS_UP = 32;

    static final int UV_STEPS = 128;

    private TileWriter() {}

    /** Where a tile sits: block position of its corner, cells per side and blocks per cell. */
    record Placement(int minX, int baseY, int minZ, int size, int cellBlocks) {
        double[] toEcef(double x, double y, double z) {
            return BteProjection.toEcef(minX + x * cellBlocks, baseY + y * cellBlocks, minZ + z * cellBlocks);
        }
    }

    /**
     * Where points of a square lie on Earth: origin + x * ex + y * up + z * ez + x * z * twist.
     * All corners are exact, so neighbouring squares always meet.
     */
    record Frame(double[] origin, double[] ex, double[] up, double[] ez, double[] twist) {
        static Frame of(Placement p) {
            double n = p.size;
            double[] o = p.toEcef(0, 0, 0), top = minus(p.toEcef(0, 16, 0), o, 1 / 16.0);
            try {
                double[] x = p.toEcef(n, 0, 0), z = p.toEcef(0, 0, n), xz = p.toEcef(n, 0, n), twist = new double[3];
                double longest = n * p.cellBlocks * 2;
                for (double[] c : List.of(x, z, xz))
                    if (Math.sqrt(square(minus(c, o, 1))) > longest * 1.5) throw new OutOfBoundsException();
                for (int i = 0; i < 3; i++) twist[i] = (xz[i] - x[i] - z[i] + o[i]) / (n * n);
                return new Frame(o, minus(x, o, 1 / n), top, minus(z, o, 1 / n), twist);
            } catch (OutOfBoundsException e) {
                // a corner lies past a cut in the projection: go by the surroundings of the first corner that does not
                return new Frame(o, minus(p.toEcef(1, 0, 0), o, 1), top, minus(p.toEcef(0, 0, 1), o, 1), new double[3]);
            }
        }

        private static double square(double[] v) {
            return v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
        }

        private static double[] minus(double[] a, double[] b, double f) {
            return new double[] {(a[0] - b[0]) * f, (a[1] - b[1]) * f, (a[2] - b[2]) * f};
        }

        /** All 15 numbers in a row. */
        double[] numbers() {
            double[] out = new double[15];
            double[][] all = {origin, ex, up, ez, twist};
            for (int i = 0; i < 15; i++) out[i] = all[i / 3][i % 3];
            return out;
        }
    }

    static byte[] write(MeshBuffer mesh, Placement place) {
        Frame frame = Frame.of(place);
        int[] rectCounts = new int[18], quadCounts = new int[3];
        Integer[] order = new Integer[mesh.rects];
        for (int i = 0; i < mesh.rects; i++) {
            order[i] = i;
            rectCounts[side(mesh.look[i])]++;
        }
        // the merger's own order, which is by plane, stays within each side
        Arrays.sort(order, Comparator.comparingInt(i -> side(mesh.look[i])));
        for (int q = 0; q < mesh.quads; q++) quadCounts[mesh.kind[q]]++;

        Map<Long, Integer> looks = new LinkedHashMap<>();
        Columns r = new Columns(mesh.rects, 9);
        int plane = 0, b = 0;
        for (int i : order) {
            int at = i * 5;
            FaceMerger.Look k = mesh.look[i];
            boolean side = k.ua() == 0;
            int turn = (side ? 1 : 0) | ((side ? k.ub() : k.ua()) < 0 ? 2 : 0) | ((side ? k.va() : k.vb()) < 0 ? 4 : 0);
            int look =
                    looks.computeIfAbsent((long) turn << 48 | (long) k.texture() << 24 | k.color(), x -> looks.size());
            if (look > 65535) throw new IllegalStateException("Too many different faces in one tile");
            r.wide(mesh.rect[at] - plane);
            r.wide(mesh.rect[at + 2] - b);
            r.narrow(mesh.rect[at + 1]);
            r.narrow(mesh.rect[at + 3] - 1);
            r.narrow(mesh.rect[at + 4] - 1);
            r.wide(look);
            plane = mesh.rect[at];
            b = mesh.rect[at + 2];
        }

        Columns q = new Columns(mesh.quads, 24 + 8 + 2 + 3);
        int[] last = new int[3];
        for (int kind = 0; kind < 3; kind++)
            for (int i = 0; i < mesh.quads; i++) {
                if (mesh.kind[i] != kind) continue;
                for (int c = 0; c < 12; c++) {
                    float v = mesh.position[i * 12 + c];
                    int step = c % 3 == 1
                            ? Math.clamp(Math.round(v * STEPS_UP), 0, 65535)
                            : Math.clamp(Math.round((v + 1) * STEPS), 0, 65535);
                    q.wide(step - last[c % 3]);
                    last[c % 3] = step;
                }
                for (int c = 0; c < 8; c++) q.narrow(Math.clamp(Math.round(mesh.uv[i * 8 + c] * UV_STEPS), 0, 255));
                q.wide(mesh.texture[i]);
                q.narrow(mesh.color[i] >> 16);
                q.narrow(mesh.color[i] >> 8);
                q.narrow(mesh.color[i]);
            }

        Columns h = new Columns(mesh.heads.size(), 7);
        for (int[] head : mesh.heads) {
            h.narrow(head[0]);
            h.wide(head[1]);
            h.narrow(head[2]);
            h.narrow(head[3]);
            h.wide(head[4]);
        }
        boolean heads = !mesh.heads.isEmpty();

        double[] heights = mesh.heights();
        ByteBuffer out = ByteBuffer.allocate(4
                        + 21 * 4
                        + 24
                        + 48
                        + 12
                        + 4
                        + looks.size() * 6
                        + r.data.length
                        + q.data.length
                        + (heads ? 8 + h.data.length + mesh.pictures.size() * 64 : 0))
                .order(ByteOrder.LITTLE_ENDIAN);
        out.putInt(heads ? MAGIC_WITH_HEADS : MAGIC);
        for (int n : quadCounts) out.putInt(n);
        for (int n : rectCounts) out.putInt(n);
        double[] f = frame.numbers();
        for (int i = 0; i < 3; i++) out.putDouble(f[i]);
        for (int i = 3; i < 15; i++) out.putFloat((float) f[i]);
        out.putFloat(place.cellBlocks).putFloat((float) heights[0]).putFloat((float) heights[1]);
        out.putInt(looks.size());
        for (long k : looks.keySet())
            out.put((byte) (k >> 16))
                    .put((byte) (k >> 8))
                    .put((byte) k)
                    .put((byte) (k >> 48))
                    .putShort((short) (k >> 24));
        out.put(r.data).put(q.data);
        if (heads) {
            out.putInt(mesh.heads.size()).put(h.data);
            for (String name : mesh.pictures.keySet())
                out.put("%-64s".formatted(name).getBytes(StandardCharsets.US_ASCII));
            out.putInt(mesh.pictures.size());
        }
        return out.array();
    }

    private static int side(FaceMerger.Look k) {
        return k.kind() * 6 + k.axis() * 2 + (k.positive() ? 1 : 0);
    }

    /** A table that is filled row by row and stored column by column. */
    private static final class Columns {
        final byte[] data;
        private final int rows, width;
        private int row, column;

        Columns(int rows, int width) {
            this.rows = rows;
            this.width = width;
            this.data = new byte[rows * width];
        }

        void narrow(int v) {
            data[column * rows + row] = (byte) v;
            if (++column == width) {
                column = 0;
                row++;
            }
        }

        void wide(int v) {
            narrow(v);
            narrow(v >> 8);
        }
    }
}
