package net.bteearth.worker;

import net.bteearth.projection.BteProjection;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Writes a mesh as binary glTF, placed on the globe. */
final class GlbWriter {
    /** Vertex positions are stored as whole steps of 1/32 cell. */
    private static final int STEPS = 256;
    /** Merged faces overlap by one step on every side, which hides the hairline gaps between faces of different sizes. */
    static final float OVERLAP = 1f / STEPS;
    private static final int STRIDE = 20;
    private static final int UV_STEPS = 256;
    /** Faces of coarse tiles repeat a texture up to 1024 times, which needs larger steps. Marked by a vertex alpha of 128. */
    private static final int COARSE_UV_STEPS = 32;
    private static final String[] ALPHA = {"\"OPAQUE\"", "\"MASK\",\"alphaCutoff\":0.5", "\"BLEND\""};

    private GlbWriter() {}

    /** Where a tile sits: block position of its corner, cells per side and blocks per cell. */
    record Placement(int minX, int baseY, int minZ, int size, int cellBlocks) {
        /** Earth-centred position of a point given in cells. */
        double[] toEcef(double x, double y, double z) {
            return BteProjection.toEcef(minX + x * cellBlocks, baseY + y * cellBlocks, minZ + z * cellBlocks);
        }
    }

    /** Local axes at the tile centre: position = origin + x * ex + y * up + z * ez, in cells from the centre. */
    record Frame(double[] origin, double[] ex, double[] up, double[] ez) {
        static Frame of(Placement p) {
            double m = p.size / 2.0, h = m / 2;
            double[] o = p.toEcef(m, 0, m);
            return new Frame(o,
                    scaled(p.toEcef(m + h, 0, m), p.toEcef(m - h, 0, m), 1 / (2 * h)),
                    scaled(p.toEcef(m, 16, m), o, 1 / 16.0),
                    scaled(p.toEcef(m, 0, m + h), p.toEcef(m, 0, m - h), 1 / (2 * h)));
        }

        private static double[] scaled(double[] a, double[] b, double f) {
            return new double[]{(a[0] - b[0]) * f, (a[1] - b[1]) * f, (a[2] - b[2]) * f};
        }

        double[] apply(double x, double y, double z) {
            double[] r = new double[3];
            for (int i = 0; i < 3; i++) r[i] = origin[i] + ex[i] * x + up[i] * y + ez[i] * z;
            return r;
        }

        /** Converts an earth-centred offset to local cells. */
        double[] solve(double[] d) {
            double det = det(ex, up, ez);
            return new double[]{det(d, up, ez) / det, det(ex, d, ez) / det, det(ex, up, d) / det};
        }

        static double det(double[] a, double[] b, double[] c) {
            return a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);
        }
    }

    /** Largest distance in cells between the flat frame and the true projection at the tile's corners. */
    static double flatError(Placement p, Frame f) {
        double max = 0, m = p.size / 2.0;
        for (int i = 0; i < 4; i++) {
            double x = (i & 1) * p.size, z = (i >> 1) * p.size;
            double[] t = p.toEcef(x, 0, z), a = f.apply(x - m, 0, z - m);
            max = Math.max(max, Math.sqrt(Math.pow(t[0] - a[0], 2) + Math.pow(t[1] - a[1], 2) + Math.pow(t[2] - a[2], 2)));
        }
        return max / p.cellBlocks;
    }

    static byte[] write(MeshBuffer mesh, Placement place) {
        Frame frame = Frame.of(place);
        double center = place.size / 2.0;
        // The frame is exact to under a millimetre almost everywhere. Near projection seams each vertex is moved.
        boolean bend = flatError(place, frame) > 1.0 / 32;

        int uvSteps = place.cellBlocks == 1 ? UV_STEPS : COARSE_UV_STEPS;

        int[] count = new int[3];
        for (int q = 0; q < mesh.quads; q++) count[mesh.kind[q]]++;
        int parts = 0;
        for (int c : count) if (c > 0) parts++;

        ByteArrayOutputStream packed = new ByteArrayOutputStream(mesh.quads * 8);
        int rawSize = 0;
        StringBuilder views = new StringBuilder(), accessors = new StringBuilder(), primitives = new StringBuilder(), materials = new StringBuilder();
        double minY = Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        for (int i = 0; i < mesh.quads * 4; i++) {
            minY = Math.min(minY, mesh.position[i * 3 + 1]);
            maxY = Math.max(maxY, mesh.position[i * 3 + 1]);
        }
        int floorY = (int) Math.floor(minY) - 1, stepsY = STEPS;
        while (stepsY > 16 && (maxY - floorY + 1) * stepsY > 65535) stepsY /= 2;

        int part = 0;
        for (int kind = 0; kind < 3; kind++) {
            if (count[kind] == 0) continue;
            int vertices = count[kind] * 4;
            ByteBuffer bin = ByteBuffer.allocate(vertices * STRIDE).order(ByteOrder.LITTLE_ENDIAN);
            int[] lo = {65535, 65535, 65535}, hi = new int[3];
            for (int q = 0; q < mesh.quads; q++) {
                if (mesh.kind[q] != kind) continue;
                for (int v = q * 4; v < q * 4 + 4; v++) {
                    double x = mesh.position[v * 3], y = mesh.position[v * 3 + 1], z = mesh.position[v * 3 + 2];
                    if (bend) {
                        double[] t = place.toEcef(x, y, z);
                        double[] l = frame.solve(new double[]{t[0] - frame.origin[0], t[1] - frame.origin[1], t[2] - frame.origin[2]});
                        x = l[0] + center;
                        y = l[1];
                        z = l[2] + center;
                    }
                    int[] s = {step(x + 1, STEPS), step(y - floorY, stepsY), step(z + 1, STEPS)};
                    for (int i = 0; i < 3; i++) {
                        lo[i] = Math.min(lo[i], s[i]);
                        hi[i] = Math.max(hi[i], s[i]);
                        bin.putShort((short) s[i]);
                    }
                    bin.putShort((short) 0);
                    bin.putShort((short) Math.round(mesh.uv[v * 2] * uvSteps)).putShort((short) Math.round(mesh.uv[v * 2 + 1] * uvSteps));
                    int c = mesh.color[q];
                    bin.put((byte) (c >> 16)).put((byte) (c >> 8)).put((byte) c).put((byte) (uvSteps == UV_STEPS ? 255 : 128));
                    bin.putShort((short) mesh.texture[q]).putShort((short) 0);
                }
            }
            String comma = part == 0 ? "" : ",";
            views.append(comma);
            rawSize += view(views, packed, MeshoptEncoder.vertices(bin.array(), STRIDE), rawSize, vertices, STRIDE, "ATTRIBUTES", 34962);
            views.append(',');
            rawSize += view(views, packed, MeshoptEncoder.quadIndices(count[kind]), rawSize, count[kind] * 6, 4, "INDICES", 34963);
            int bv = part * 2, a = part * 5;
            accessors.append(comma).append(("{\"bufferView\":%1$d,\"byteOffset\":0,\"componentType\":5123,\"count\":%2$d,\"type\":\"VEC3\",\"min\":[%3$d,%4$d,%5$d],\"max\":[%6$d,%7$d,%8$d]},"
                    + "{\"bufferView\":%1$d,\"byteOffset\":8,\"componentType\":5123,\"count\":%2$d,\"type\":\"VEC2\"},"
                    + "{\"bufferView\":%1$d,\"byteOffset\":12,\"componentType\":5121,\"normalized\":true,\"count\":%2$d,\"type\":\"VEC4\"},"
                    + "{\"bufferView\":%1$d,\"byteOffset\":16,\"componentType\":5123,\"count\":%2$d,\"type\":\"SCALAR\"},"
                    + "{\"bufferView\":%9$d,\"componentType\":5125,\"count\":%10$d,\"type\":\"SCALAR\"}")
                    .formatted(bv, vertices, lo[0], lo[1], lo[2], hi[0], hi[1], hi[2], bv + 1, count[kind] * 6));
            primitives.append(comma).append("{\"attributes\":{\"POSITION\":%d,\"TEXCOORD_0\":%d,\"COLOR_0\":%d,\"_LAYER\":%d},\"indices\":%d,\"material\":%d}"
                    .formatted(a, a + 1, a + 2, a + 3, a + 4, part));
            materials.append(comma).append("{\"pbrMetallicRoughness\":{\"metallicFactor\":0},\"extensions\":{\"KHR_materials_unlit\":{}},\"alphaMode\":").append(ALPHA[kind]).append('}');
            part++;
        }

        // Node matrix: vertex steps -> cells -> earth-centred metres -> glTF's y-up axes (x, z, -y).
        double[] o = frame.apply(-center - 1, floorY, -center - 1);
        StringBuilder matrix = new StringBuilder();
        double[][] columns = {frame.ex, frame.up, frame.ez, o};
        for (int c = 0; c < 4; c++) {
            double f = c == 3 ? 1 : 1.0 / (c == 1 ? stepsY : STEPS);
            matrix.append(String.format(Locale.ROOT, "%s%.12g,%.12g,%.12g,%d", c == 0 ? "" : ",", columns[c][0] * f, columns[c][2] * f, -columns[c][1] * f, c == 3 ? 1 : 0));
        }
        String json = "{\"asset\":{\"version\":\"2.0\",\"generator\":\"bte-earth\"},\"extensionsUsed\":[\"KHR_materials_unlit\",\"KHR_mesh_quantization\",\"EXT_meshopt_compression\"],\"extensionsRequired\":[\"KHR_mesh_quantization\",\"EXT_meshopt_compression\"],"
                + "\"scene\":0,\"scenes\":[{\"nodes\":[0]}],\"nodes\":[{\"mesh\":0,\"matrix\":[" + matrix + "]}],\"meshes\":[{\"primitives\":[" + primitives + "]}],"
                + "\"materials\":[" + materials + "],\"accessors\":[" + accessors + "],\"bufferViews\":[" + views + "],\"buffers\":[{\"byteLength\":" + packed.size() + "},"
                + "{\"byteLength\":" + rawSize + ",\"extensions\":{\"EXT_meshopt_compression\":{\"fallback\":true}}}]}";
        byte[] text = json.getBytes(StandardCharsets.UTF_8);
        int textLength = (text.length + 3) & ~3, binLength = (packed.size() + 3) & ~3;
        ByteBuffer glb = ByteBuffer.allocate(12 + 8 + textLength + 8 + binLength).order(ByteOrder.LITTLE_ENDIAN);
        glb.putInt(0x46546C67).putInt(2).putInt(glb.capacity());
        glb.putInt(textLength).putInt(0x4E4F534A).put(text);
        while (glb.position() < 20 + textLength) glb.put((byte) ' ');
        glb.putInt(binLength).putInt(0x004E4942).put(packed.toByteArray());
        return glb.array();
    }

    /** Adds a compressed buffer view and returns the size it unpacks to. */
    private static int view(StringBuilder json, ByteArrayOutputStream packed, byte[] data, int rawOffset, int count, int stride, String mode, int target) {
        while (packed.size() % 4 != 0) packed.write(0);
        json.append("{\"buffer\":1,\"byteOffset\":%d,\"byteLength\":%d,%s\"target\":%d,\"extensions\":{\"EXT_meshopt_compression\":{\"buffer\":0,\"byteOffset\":%d,\"byteLength\":%d,\"byteStride\":%d,\"count\":%d,\"mode\":\"%s\"}}}"
                .formatted(rawOffset, count * stride, target == 34962 ? "\"byteStride\":" + stride + "," : "", target, packed.size(), data.length, stride, count, mode));
        packed.writeBytes(data);
        return count * stride;
    }

    private static int step(double v, int steps) {
        return Math.clamp(Math.round(v * steps), 0, 65535);
    }

    /** Lowest and highest vertex position of a mesh, in cells. */
    static double[][] extent(MeshBuffer mesh) {
        double[] lo = {1e9, 1e9, 1e9}, hi = {-1e9, -1e9, -1e9};
        for (int i = 0; i < mesh.quads * 12; i++) {
            lo[i % 3] = Math.min(lo[i % 3], mesh.position[i]);
            hi[i % 3] = Math.max(hi[i % 3], mesh.position[i]);
        }
        return new double[][]{lo, hi};
    }

    /** 3D Tiles oriented bounding box in earth-centred metres, one cell larger than the extent on every side. */
    static double[] boundingBox(double[] lo, double[] hi, Placement place) {
        Frame f = Frame.of(place);
        double m = place.size / 2.0;
        double[] c = f.apply((lo[0] + hi[0]) / 2 - m, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2 - m), box = new double[12];
        System.arraycopy(c, 0, box, 0, 3);
        double[][] axes = {f.ex, f.up, f.ez};
        for (int a = 0; a < 3; a++) for (int i = 0; i < 3; i++) box[3 + a * 3 + i] = axes[a][i] * ((hi[a] - lo[a]) / 2 + 1);
        return box;
    }
}
