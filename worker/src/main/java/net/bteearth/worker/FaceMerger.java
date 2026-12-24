package net.bteearth.worker;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Joins neighbouring unit faces that look identical into larger rectangles.
 * Faces are grouped by plane; each plane is a size x size (or size x height) grid of face ids.
 */
final class FaceMerger {
    /** Everything two faces must share to be merged. uv maps the in-plane axes to texture axes. */
    record Look(int axis, boolean positive, int texture, int color, int kind, int ua, int ub, int va, int vb) {}

    /** Numbers looks from 1, so grids can store plain integers. Not thread-safe. */
    static final class Looks {
        private final Map<Look, Integer> ids = new HashMap<>();
        private final List<Look> list = new ArrayList<>(Collections.singletonList(null));

        int id(Look look) {
            Integer id = ids.get(look);
            if (id == null) {
                ids.put(look, id = list.size());
                list.add(look);
            }
            return id;
        }

        Look get(int id) {
            return list.get(id);
        }
    }

    private record Plane(int axis, boolean positive, int offset16) {}

    private final int size, height;
    private final Looks looks;
    private final Map<Plane, int[]> planes = new HashMap<>();

    FaceMerger(int size, int height, Looks looks) {
        this.looks = looks;
        this.size = size;
        this.height = height;
    }

    /**
     * @param axis     normal axis: 0 = x, 1 = y, 2 = z. In-plane axes are (z, y), (x, z) and (x, y).
     * @param offset16 plane position along the axis in 1/16 units
     */
    void add(int offset16, int a, int b, int look) {
        Look l = looks.get(look);
        int[] grid = planes.computeIfAbsent(new Plane(l.axis, l.positive, offset16),
                k -> new int[size * (l.axis == 1 ? size : height)]);
        grid[b * size + a] = look;
    }

    void emit(MeshBuffer out) {
        // neighbouring planes in order: similar vertices next to each other compress far better
        var order = new ArrayList<>(planes.entrySet());
        order.sort(Comparator.comparing(Map.Entry::getKey, Comparator.comparingInt(Plane::axis).thenComparing(Plane::positive).thenComparingInt(Plane::offset16)));
        for (var e : order) {
            int[] grid = e.getValue();
            int rows = grid.length / size;
            for (int b = 0; b < rows; b++) for (int a = 0; a < size; ) {
                int id = grid[b * size + a];
                if (id == 0) {
                    a++;
                    continue;
                }
                int w = 1, h = 1;
                while (a + w < size && grid[b * size + a + w] == id) w++;
                grow:
                for (; b + h < rows; h++) for (int i = 0; i < w; i++) if (grid[(b + h) * size + a + i] != id) break grow;
                for (int j = 0; j < h; j++) Arrays.fill(grid, (b + j) * size + a, (b + j) * size + a + w, 0);
                quad(out, looks.get(id), e.getKey().offset16 / 16f, a, b, w, h);
                a += w;
            }
        }
        planes.clear();
    }

    private final float[] p = new float[12], t = new float[8];

    private void quad(MeshBuffer out, Look k, float plane, int a, int b, int w, int h) {
        // counter-clockwise seen from outside
        boolean flip = switch (k.axis) {
            case 0, 1 -> k.positive;
            default -> !k.positive;
        };
        int minU = Math.min(0, k.ua * w) + Math.min(0, k.ub * h), minV = Math.min(0, k.va * w) + Math.min(0, k.vb * h);
        for (int i = 0; i < 4; i++) {
            int c = flip ? 3 - i : i;
            int da = c == 1 || c == 2 ? w : 0, db = c >= 2 ? h : 0;
            float pa = a + da, pb = b + db;
            pa += da == 0 ? -GlbWriter.OVERLAP : GlbWriter.OVERLAP;
            pb += db == 0 ? -GlbWriter.OVERLAP : GlbWriter.OVERLAP;
            p[i * 3] = k.axis == 0 ? plane : pa;
            p[i * 3 + 1] = k.axis == 1 ? plane : pb;
            p[i * 3 + 2] = k.axis == 0 ? pa : k.axis == 1 ? pb : plane;
            t[i * 2] = k.ua * da + k.ub * db - minU;
            t[i * 2 + 1] = k.va * da + k.vb * db - minV;
        }
        out.add(p, t, k.color, k.texture, k.kind);
    }
}
