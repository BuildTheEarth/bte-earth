package net.buildtheearth.earth.testworld;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.awt.*;
import java.awt.geom.Path2D;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Path;
import java.util.*;
import java.util.List;
import net.buildtheearth.earth.projection.BteProjection;

/** Builds one test area from map features, roughly in the style of a BTE build. */
final class AreaBuilder {
    private static final int MIN_Y = -64, HEIGHT = 512, PAD = 16;
    private static final String[] WALLS = {
        "bricks",
        "white_terracotta",
        "smooth_sandstone",
        "white_concrete",
        "stone_bricks",
        "yellow_terracotta",
        "quartz_block",
        "light_gray_concrete"
    };
    private static final String[] ROOFS = {"deepslate_tiles", "red_terracotta", "brown_terracotta", "deepslate_tiles"};
    private static final int GRASS = 0,
            PAVED = 1,
            WOOD = 2,
            PARK = 3,
            SAND = 4,
            WATER = 5,
            PATH = 6,
            SIDEWALK = 7,
            ROAD = 8,
            RAIL = 9;
    private final int minX, minZ, size, padded;
    private final Elevation elevation;
    private final Map<Long, RegionWriter> regions = new HashMap<>();
    private final List<JsonObject> features = new ArrayList<>();
    private int[] ground, surface, building;

    AreaBuilder(JsonObject area, Elevation elevation) {
        JsonObject box = area.getAsJsonObject("box");
        this.minX = box.get("minX").getAsInt();
        this.minZ = box.get("minZ").getAsInt();
        this.size = box.get("maxX").getAsInt() - minX;
        this.padded = size + 2 * PAD;
        this.elevation = elevation;
        area.getAsJsonArray("features").forEach(f -> features.add(f.getAsJsonObject()));
        this.dense = area.get("id").getAsString().equals("city");
    }

    private final boolean dense;

    void build(Path regionFolder) throws IOException {
        computeGround();
        paintSurface();
        List<int[]> buildings = paintBuildings();
        placeGround();
        placeBuildings(buildings);
        placeTrees();
        for (RegionWriter r : regions.values()) r.write(regionFolder);
    }

    private int index(int x, int z) {
        return (z + PAD) * padded + x + PAD;
    }

    private void computeGround() {
        ground = new int[padded * padded];
        for (int z = -PAD; z < size + PAD; z++)
            for (int x = -PAD; x < size + PAD; x++) {
                double[] g = BteProjection.toGeo(minX + x + 0.5, minZ + z + 0.5);
                ground[index(x, z)] = (int) Math.floor(elevation.at(g[0], g[1]));
            }
    }

    private interface Painter {
        void paint(Graphics2D g);
    }

    private int[] raster(int background, Painter painter) {
        BufferedImage img = new BufferedImage(padded, padded, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = img.createGraphics();
        g.setColor(new Color(background));
        g.fillRect(0, 0, padded, padded);
        painter.paint(g);
        g.dispose();
        int[] rgb = img.getRGB(0, 0, padded, padded, null, 0, padded);
        for (int i = 0; i < rgb.length; i++) rgb[i] &= 0xFFFFFF;
        return rgb;
    }

    private void paintSurface() {
        surface = raster(dense ? PAVED : GRASS, g -> {
            each("landuse", (f, kind) -> {
                int s = switch (kind) {
                    case "wood", "forest", "nature_reserve" -> WOOD;
                    case "park", "garden", "cemetery", "golf_course", "zoo" -> PARK;
                    case "grass",
                            "meadow",
                            "farmland",
                            "pitch",
                            "playground",
                            "recreation_ground",
                            "scrub",
                            "grassland" -> GRASS;
                    case "beach", "sand" -> SAND;
                    case "pedestrian", "platform", "pier" -> PAVED;
                    default -> -1;
                };
                if (s >= 0) fill(g, f, s);
            });
            each("water", (f, kind) -> {
                if (isPolygon(f)) fill(g, f, WATER);
                else stroke(g, f, WATER, 3);
            });
            for (int pass = 0; pass < 2; pass++) {
                boolean sidewalk = pass == 0;
                each("roads", (f, kind) -> {
                    if (truthy(f, "is_tunnel")) return;
                    int width = switch (kind) {
                        case "highway" -> 14;
                        case "major_road" -> 10;
                        case "minor_road" -> 6;
                        case "path" -> 2;
                        case "rail" -> 3;
                        default -> 0;
                    };
                    if (width == 0) return;
                    if (sidewalk && width >= 6) stroke(g, f, SIDEWALK, width + 4);
                    if (!sidewalk) stroke(g, f, width == 2 ? PATH : width == 3 ? RAIL : ROAD, width);
                });
            }
        });
    }

    /** @return per building: base height, wall top, wall material, roof material, pitched */
    private List<int[]> paintBuildings() {
        List<JsonObject> list = new ArrayList<>(features.stream()
                .filter(f -> property(f, "layer").equals("buildings") && isPolygon(f))
                .toList());
        list.sort(Comparator.comparingDouble(f -> height(f)));
        building = raster(0, g -> {
            for (int i = 0; i < list.size(); i++) fill(g, list.get(i), i + 1);
        });
        long[] sum = new long[list.size() + 1], count = new long[list.size() + 1];
        for (int i = 0; i < building.length; i++) {
            sum[building[i]] += ground[i];
            count[building[i]]++;
        }
        List<int[]> result = new ArrayList<>();
        for (int i = 0; i < list.size(); i++) {
            int hash = list.get(i).getAsJsonObject("geometry").toString().hashCode() * 0x9E3779B1 >>> 8;
            double h = height(list.get(i));
            if (h <= 0) h = 7 + hash % 7;
            int base = count[i + 1] == 0 ? 0 : (int) (sum[i + 1] / count[i + 1]);
            result.add(new int[] {
                base, base + (int) Math.min(h, 250), hash % WALLS.length, hash / 11 % ROOFS.length, h < 22 ? 1 : 0
            });
        }
        return result;
    }

    private void placeGround() {
        for (int z = 0; z < size; z++)
            for (int x = 0; x < size; x++) {
                int i = index(x, z), y = ground[i];
                for (int d = MIN_Y; d < y - 3; d++) set(x, d, z, "stone");
                for (int d = Math.max(MIN_Y, y - 3); d < y; d++) set(x, d, z, "dirt");
                switch (surface[i]) {
                    case WATER -> {
                        set(x, y - 1, z, "sand");
                        set(x, y, z, "water[level=0]");
                    }
                    case PAVED -> set(x, y, z, "polished_andesite");
                    case SAND -> set(x, y, z, "sand");
                    case PATH -> set(x, y, z, "cobblestone");
                    case SIDEWALK -> set(x, y, z, "stone_bricks");
                    case ROAD -> set(x, y, z, "gray_concrete");
                    case RAIL -> set(x, y, z, "gray_concrete_powder");
                    default -> {
                        set(x, y, z, "grass_block");
                        if (building[i] == 0 && hash(x, z, 1) % 9 == 0) set(x, y + 1, z, "short_grass");
                    }
                }
            }
    }

    private void placeBuildings(List<int[]> buildings) {
        int[] distance = edgeDistance();
        for (int z = 0; z < size; z++)
            for (int x = 0; x < size; x++) {
                int i = index(x, z), id = building[i];
                if (id == 0) continue;
                int[] b = buildings.get(id - 1);
                int base = b[0], top = b[1], d = distance[i];
                String wall = WALLS[b[2]], roof = ROOFS[b[3]];
                if (d == 1) {
                    boolean blue = b[2] % 3 == 0;
                    for (int y = Math.min(base, ground[i]); y <= top; y++) {
                        int floor = Math.floorMod(y - base, 4), column = Math.floorMod(minX + x + minZ + z, 4);
                        boolean window = y > base && y < top && floor >= 2 && (column == 1 || column == 2);
                        set(x, y, z, window ? blue ? "light_blue_stained_glass" : "glass" : wall);
                    }
                    if (b[4] == 0) set(x, top + 1, z, "stone_brick_slab[type=bottom]");
                    else if (building[index(x - 1, z)] != id) set(x, top + 1, z, "brick_stairs[facing=east]");
                    else if (building[index(x + 1, z)] != id) set(x, top + 1, z, "brick_stairs[facing=west]");
                    else if (building[index(x, z - 1)] != id) set(x, top + 1, z, "brick_stairs[facing=south]");
                    else set(x, top + 1, z, "brick_stairs[facing=north]");
                } else {
                    for (int y = base; y < top; y += 4) set(x, y, z, "oak_planks");
                    for (int y = base + 1; y <= ground[i]; y++) set(x, y, z, y % 4 == base % 4 ? "oak_planks" : "air");
                    int rise = b[4] == 1 ? Math.min(d, 6) : 0;
                    set(x, top + rise, z, roof);
                    if (rise > 1) set(x, top + rise - 1, z, roof);
                }
            }
    }

    /** Distance in blocks to the edge of the same building; 1 is the wall. */
    private int[] edgeDistance() {
        int[] distance = new int[building.length];
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        int[] steps = {1, -1, padded, -padded};
        for (int z = 1; z < padded - 1; z++)
            for (int x = 1; x < padded - 1; x++) {
                int i = z * padded + x;
                if (building[i] == 0) continue;
                for (int s : steps)
                    if (building[i + s] != building[i]) {
                        distance[i] = 1;
                        queue.add(i);
                        break;
                    }
            }
        while (!queue.isEmpty()) {
            int i = queue.poll();
            for (int s : steps) {
                int n = i + s;
                if (n >= 0 && n < building.length && building[n] == building[i] && distance[n] == 0) {
                    distance[n] = distance[i] + 1;
                    queue.add(n);
                }
            }
        }
        return distance;
    }

    private void placeTrees() {
        for (int z = 0; z < size; z++)
            for (int x = 0; x < size; x++) {
                int density = switch (surface[index(x, z)]) {
                    case WOOD -> 28;
                    case PARK -> 130;
                    case GRASS -> dense ? 160 : 420;
                    default -> 0;
                };
                if (density == 0 || hash(x, z, 2) % density != 0 || nearBuilding(x, z)) continue;
                int y = ground[index(x, z)], trunk = 6 + hash(x, z, 3) % 6, radius = 2 + hash(x, z, 4) % 3;
                for (int dy = -radius; dy <= radius; dy++)
                    for (int dz = -radius; dz <= radius; dz++)
                        for (int dx = -radius; dx <= radius; dx++) {
                            if (dx * dx + dz * dz + dy * dy > radius * radius + 1
                                    || hash(x + dx * 31, z + dz * 17 + dy, 5) % 7 == 0) continue;
                            setIfAir(x + dx, y + trunk + dy, z + dz, "oak_leaves");
                        }
                for (int d = 1; d <= trunk; d++) set(x, y + d, z, "oak_log[axis=y]");
            }
    }

    private boolean nearBuilding(int x, int z) {
        for (int dz = -3; dz <= 3; dz++)
            for (int dx = -3; dx <= 3; dx++) if (building[index(x + dx, z + dz)] != 0) return true;
        return false;
    }

    private static int hash(int x, int z, int salt) {
        int h = x * 374761393 + z * 668265263 + salt * 1274126177;
        h = (h ^ h >>> 13) * 1274126177;
        return (h ^ h >>> 16) & 0x7FFFFFFF;
    }

    private RegionWriter region(int x, int z) {
        int rx = Math.floorDiv(minX + x, 512), rz = Math.floorDiv(minZ + z, 512);
        return regions.computeIfAbsent(
                (long) rx << 32 | rz & 0xFFFFFFFFL, k -> new RegionWriter(rx, rz, MIN_Y, HEIGHT));
    }

    private void set(int x, int y, int z, String block) {
        if (x < 0 || z < 0 || x >= size || z >= size) return;
        region(x, z).set(Math.floorMod(minX + x, 512), y, Math.floorMod(minZ + z, 512), "minecraft:" + block);
    }

    private void setIfAir(int x, int y, int z, String block) {
        if (x < 0 || z < 0 || x >= size || z >= size) return;
        if (region(x, z)
                .get(Math.floorMod(minX + x, 512), y, Math.floorMod(minZ + z, 512))
                .equals("minecraft:air")) set(x, y, z, block);
    }

    // --- map features ---

    private interface FeatureVisitor {
        void visit(JsonObject feature, String kind);
    }

    private void each(String layer, FeatureVisitor visitor) {
        for (JsonObject f : features) if (property(f, "layer").equals(layer)) visitor.visit(f, property(f, "kind"));
    }

    private static String property(JsonObject f, String name) {
        JsonElement e = f.getAsJsonObject("properties").get(name);
        return e == null || e.isJsonNull() ? "" : e.getAsString();
    }

    private static boolean truthy(JsonObject f, String name) {
        return property(f, name).equals("true");
    }

    private static double height(JsonObject f) {
        String h = property(f, "height");
        return h.isEmpty() ? 0 : Double.parseDouble(h);
    }

    private static boolean isPolygon(JsonObject f) {
        return f.getAsJsonObject("geometry").get("type").getAsString().endsWith("Polygon");
    }

    private void fill(Graphics2D g, JsonObject f, int value) {
        if (!isPolygon(f)) return;
        g.setColor(new Color(value));
        g.fill(path(f));
    }

    private void stroke(Graphics2D g, JsonObject f, int value, int width) {
        if (f.getAsJsonObject("geometry").get("type").getAsString().endsWith("Point")) return;
        g.setColor(new Color(value));
        g.setStroke(new BasicStroke(width, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(path(f));
    }

    private Path2D path(JsonObject f) {
        Path2D path = new Path2D.Double(Path2D.WIND_EVEN_ODD);
        lines(f.getAsJsonObject("geometry").getAsJsonArray("coordinates"), path);
        return path;
    }

    private void lines(JsonArray c, Path2D path) {
        if (c.isEmpty()) return;
        if (c.get(0).getAsJsonArray().get(0).isJsonArray()) {
            for (JsonElement e : c) lines(e.getAsJsonArray(), path);
            return;
        }
        for (int i = 0; i < c.size(); i++) {
            JsonArray p = c.get(i).getAsJsonArray();
            double[] b = BteProjection.fromGeo(p.get(0).getAsDouble(), p.get(1).getAsDouble());
            double x = b[0] - minX + PAD, z = b[1] - minZ + PAD;
            if (i == 0) path.moveTo(x, z);
            else path.lineTo(x, z);
        }
    }
}
