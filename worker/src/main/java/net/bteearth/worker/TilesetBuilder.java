package net.bteearth.worker;

import com.flowpowered.math.vector.Vector2i;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;
import java.util.zip.GZIPOutputStream;

/**
 * Converts every generated tile of a world.
 * Output: tiles/HASH.glb and cells/X_Z.HASH.json (both never change once written), textures.HASH.png and manifest.json.
 * The .glb files are stored gzip-compressed and must be served with "Content-Encoding: gzip".
 */
final class TilesetBuilder {
    static final int LEVELS = 4;
    /** Blocks per side of an independently loaded cell. */
    static final int CELL = 4096;

    record Key(int level, int x, int z) {
        Key parent() {
            return new Key(level + 1, x >> 1, z >> 1);
        }
    }

    private record Tile(String uri, double[] box, double[] lo, double[] hi, int baseY) {}

    /** Work done per detail level. */
    static final class Stats {
        final LongAdder tiles = new LongAdder(), quads = new LongAdder(), bytes = new LongAdder(), nanos = new LongAdder();
    }

    final Stats[] stats = new Stats[LEVELS];
    private final BlockWorld world;
    private final Path out;
    private final TextureAtlas atlas;
    private final Map<Key, Tile> tiles = new ConcurrentHashMap<>();
    private final Map<Key, CellGrid> grids = new ConcurrentHashMap<>();

    TilesetBuilder(BlockWorld world, Path out) throws IOException {
        this.world = world;
        this.out = out;
        this.atlas = new TextureAtlas(world.textures);
        for (int i = 0; i < LEVELS; i++) stats[i] = new Stats();
        Files.createDirectories(out.resolve("tiles"));
        Files.createDirectories(out.resolve("cells"));
    }

    void build(Collection<Vector2i> regions, int threads) throws Exception {
        List<Key> keys = new ArrayList<>();
        int perRegion = 512 / TileMesher.SIZE;
        for (Vector2i r : regions) for (int i = 0; i < perRegion * perRegion; i++)
            keys.add(new Key(0, r.getX() * perRegion + i % perRegion, r.getY() * perRegion + i / perRegion));

        try (ExecutorService pool = Executors.newFixedThreadPool(threads)) {
            ThreadLocal<TileMesher> meshers = ThreadLocal.withInitial(() -> new TileMesher(world));
            run(pool, keys, k -> detailed(meshers.get(), k));
            for (int level = 1; level < LEVELS; level++) {
                Set<Key> parents = new HashSet<>();
                for (Key k : grids.keySet()) if (k.level == level - 1) parents.add(k.parent());
                run(pool, parents, this::coarse);
            }
        }
        writeIndex();
    }

    private static void run(ExecutorService pool, Collection<Key> keys, Consumer job) throws Exception {
        List<Future<?>> futures = new ArrayList<>();
        for (Key k : keys) futures.add(pool.submit(() -> {
            job.accept(k);
            return null;
        }));
        for (Future<?> f : futures) f.get();
    }

    private interface Consumer {
        void accept(Key key) throws IOException;
    }

    private void detailed(TileMesher mesher, Key k) throws IOException {
        long start = System.nanoTime();
        TileMesher.Result r = mesher.mesh(k.x, k.z);
        if (r == null) return;
        save(k, r.mesh(), r.baseY(), start);
        grids.put(k, r.halfGrid());
    }

    private void coarse(Key k) throws IOException {
        long start = System.nanoTime();
        CellGrid[] parts = new CellGrid[4];
        for (int i = 0; i < 4; i++) parts[i] = grids.remove(new Key(k.level - 1, k.x * 2 + (i & 1), k.z * 2 + (i >> 1)));
        CellGrid grid = CellGrid.join(parts, TileMesher.SIZE / 2, 1 << k.level);
        save(k, grid.mesh(atlas.plain), grid.baseY, start);
        if (k.level < LEVELS - 1) grids.put(k, grid.half());
    }

    private static GlbWriter.Placement placement(Key k, int baseY) {
        int blocks = TileMesher.SIZE << k.level;
        return new GlbWriter.Placement(k.x * blocks, baseY, k.z * blocks, TileMesher.SIZE, 1 << k.level);
    }

    private void save(Key k, MeshBuffer mesh, int baseY, long start) throws IOException {
        if (mesh.quads == 0) return;
        GlbWriter.Placement place = placement(k, baseY);
        byte[] glb = GlbWriter.write(mesh, place);
        byte[] packed = gzip(glb);
        String uri = "tiles/" + hash(glb) + ".glb";
        Files.write(out.resolve(uri), packed);
        double[][] e = GlbWriter.extent(mesh);
        tiles.put(k, new Tile(uri, GlbWriter.boundingBox(e[0], e[1], place), e[0], e[1], baseY));
        Stats s = stats[k.level];
        s.tiles.increment();
        s.quads.add(mesh.quads);
        s.bytes.add(packed.length);
        s.nanos.add(System.nanoTime() - start);
    }

    private void writeIndex() throws IOException {
        int top = LEVELS - 1, topBlocks = TileMesher.SIZE << top, perCell = CELL / topBlocks;
        SortedMap<String, List<Key>> cells = new TreeMap<>();
        for (Key k : tiles.keySet()) if (k.level == top)
            cells.computeIfAbsent(Math.floorDiv(k.x, perCell) + "_" + Math.floorDiv(k.z, perCell), x -> new ArrayList<>()).add(k);

        StringBuilder manifest = new StringBuilder("{\n  \"version\": 1,\n");
        String textures = "textures." + hash(atlas.png) + ".png";
        Files.write(out.resolve(textures), atlas.png);
        manifest.append("  \"textures\": {\"uri\": \"%s\", \"columns\": %d, \"rows\": %d},\n  \"cells\": [".formatted(textures, TextureAtlas.COLUMNS, atlas.rows));
        String separator = "\n";
        for (var cell : cells.entrySet()) {
            cell.getValue().sort(Comparator.comparingInt(Key::x).thenComparingInt(Key::z));
            StringJoiner children = new StringJoiner(",");
            double[] lo = {1e9, 1e9, 1e9}, hi = {-1e9, -1e9, -1e9};
            Key first = cell.getValue().getFirst();
            int cx = Math.floorDiv(first.x, perCell), cz = Math.floorDiv(first.z, perCell), scale = 1 << top;
            for (Key k : cell.getValue()) {
                children.add(node(k));
                Tile t = tiles.get(k);
                double[] offset = {k.x * TileMesher.SIZE - cx * (CELL / scale), t.baseY / (double) scale, k.z * TileMesher.SIZE - cz * (CELL / scale)};
                for (int i = 0; i < 3; i++) {
                    lo[i] = Math.min(lo[i], t.lo[i] + offset[i]);
                    hi[i] = Math.max(hi[i], t.hi[i] + offset[i]);
                }
            }
            var place = new GlbWriter.Placement(cx * CELL, 0, cz * CELL, CELL / scale, scale);
            byte[] json = ("{\"asset\":{\"version\":\"1.1\"},\"geometricError\":4096,\"root\":{\"boundingVolume\":{\"box\":" + numbers(GlbWriter.boundingBox(lo, hi, place))
                    + "},\"geometricError\":2048,\"refine\":\"REPLACE\",\"children\":[" + children + "]}}").getBytes(StandardCharsets.UTF_8);
            String uri = "cells/" + cell.getKey() + "." + hash(json) + ".json";
            Files.write(out.resolve(uri), json);
            double[] m = net.bteearth.projection.BteProjection.toGeo((cx + 0.5) * CELL, (cz + 0.5) * CELL);
            manifest.append(separator).append("    {\"id\": \"%s\", \"uri\": \"%s\", \"center\": [%.6f, %.6f]}".formatted(cell.getKey(), uri, m[0], m[1]));
            separator = ",\n";
        }
        manifest.append("\n  ]\n}\n");
        Path temporary = out.resolve("manifest.json.tmp");
        Files.writeString(temporary, manifest);
        Files.move(temporary, out.resolve("manifest.json"), java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
    }

    private String node(Key k) {
        Tile t = tiles.get(k);
        StringJoiner children = new StringJoiner(",", ",\"children\":[", "]").setEmptyValue("");
        if (k.level > 0) for (int i = 0; i < 4; i++) {
            Key c = new Key(k.level - 1, k.x * 2 + (i & 1), k.z * 2 + (i >> 1));
            if (tiles.containsKey(c)) children.add(node(c));
        }
        double error = k.level == 0 ? 0 : 1 << k.level;
        return "{\"boundingVolume\":{\"box\":" + numbers(t.box) + "},\"geometricError\":" + error + ",\"content\":{\"uri\":\"../" + t.uri + "\"}" + children + "}";
    }

    private static String numbers(double[] values) {
        StringJoiner j = new StringJoiner(",", "[", "]");
        for (double v : values) j.add(String.format(Locale.ROOT, "%.3f", v));
        return j.toString();
    }

    private static byte[] gzip(byte[] data) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(data.length / 4);
        try (var gz = new GZIPOutputStream(bytes)) {
            gz.write(data);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return bytes.toByteArray();
    }

    private static String hash(byte[] data) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data), 0, 10);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
