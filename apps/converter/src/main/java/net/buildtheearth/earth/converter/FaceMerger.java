package net.buildtheearth.earth.converter;

import java.util.ArrayDeque;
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

    /** @param layer more than 0 for faces in front of another in the same place, such as the green edge on the dirt side of a grass block */
    private record Plane(int axis, boolean positive, int offset16, int layer) {}

    /** The faces of one plane. Only the rows from first to last have any. */
    private static final class Grid {
        int[] faces;
        int first, last;
    }

    private int size, height;
    private Looks looks;
    private final Map<Plane, Grid> planes = new HashMap<>();
    /** Lengths are rounded up to this, so that tiles of about the same height can share them. */
    private static final int ROOM = 1 << 12;
    /** Empty ones to use again: making them takes longer than filling them. */
    private final ArrayDeque<int[]> spare = new ArrayDeque<>();
    /** Most numbers in all spare ones together: about 32 MB, which covers most tiles that are not very tall. */
    private static final int MOST_SPARE = 8 << 20;

    private int spareSize;
    /** The first layer of each plane by side and offset, where nearly all faces go. The same grids as in the map. */
    private final Grid[][] first = new Grid[6][0];

    /** Prepares for the next tile. */
    void start(int size, int height, Looks looks) {
        planes.clear(); // left behind if the last tile failed halfway
        for (int side = 0; side < 6; side++) first[side] = new Grid[(side >> 1 == 1 ? height : size) * 16 + 1];
        this.size = size;
        this.height = height;
        this.looks = looks;
    }

    private Grid grid(Look l, int offset16, int layer) {
        int side = l.axis * 2 + (l.positive ? 1 : 0);
        boolean direct = layer == 0 && offset16 >= 0 && offset16 < first[side].length;
        if (direct && first[side][offset16] != null) return first[side][offset16];
        Plane p = new Plane(l.axis, l.positive, offset16, layer);
        Grid g = planes.get(p);
        if (g == null) {
            planes.put(p, g = new Grid());
            int length = size * (l.axis == 1 ? size : height);
            int[] old = null;
            while (old == null && !spare.isEmpty()) {
                spareSize -= (old = spare.pop()).length;
                if (old.length < length) old = null;
            }
            g.faces = old == null ? new int[Math.ceilDiv(length, ROOM) * ROOM] : old;
            g.first = Integer.MAX_VALUE;
            g.last = -1;
        }
        if (direct) first[side][offset16] = g;
        return g;
    }

    /**
     * @param axis     normal axis: 0 = x, 1 = y, 2 = z. In-plane axes are (z, y), (x, z) and (x, y).
     * @param offset16 plane position along the axis in 1/16 units
     */
    void add(int offset16, int a, int b, int look) {
        Look l = looks.get(look);
        int at = b * size + a;
        for (int layer = 0; ; layer++) {
            Grid grid = grid(l, offset16, layer);
            if (grid.faces[at] != 0 && grid.faces[at] != look) continue;
            grid.faces[at] = look;
            grid.first = Math.min(grid.first, b);
            grid.last = Math.max(grid.last, b);
            return;
        }
    }

    void emit(MeshBuffer out) {
        // neighbouring planes in order: similar vertices next to each other compress far better
        var order = new ArrayList<>(planes.entrySet());
        order.sort(Comparator.comparing(
                Map.Entry::getKey,
                Comparator.comparingInt(Plane::axis)
                        .thenComparing(Plane::positive)
                        .thenComparingInt(Plane::offset16)
                        .thenComparingInt(Plane::layer)));
        for (var e : order) {
            int[] grid = e.getValue().faces;
            int rows = e.getValue().last + 1;
            for (int b = e.getValue().first; b < rows; b++)
                for (int a = 0; a < size; ) {
                    int id = grid[b * size + a];
                    if (id == 0) {
                        a++;
                        continue;
                    }
                    int w = 1, h = 1;
                    // the file has one byte for each side
                    while (a + w < size && grid[b * size + a + w] == id) w++;
                    grow:
                    for (; b + h < rows && h < 256; h++)
                        for (int i = 0; i < w; i++) if (grid[(b + h) * size + a + i] != id) break grow;
                    for (int j = 0; j < h; j++) Arrays.fill(grid, (b + j) * size + a, (b + j) * size + a + w, 0);
                    out.add(e.getKey().offset16, a, b, w, h, looks.get(id));
                    a += w;
                }
            if (spareSize + grid.length <= MOST_SPARE) {
                spare.push(grid); // everything in it was erased on the way
                spareSize += grid.length;
            }
        }
        planes.clear();
        for (Grid[] f : first) Arrays.fill(f, null);
    }
}
