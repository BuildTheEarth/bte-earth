package net.bteearth.worker;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.concurrent.atomic.LongAdder;
import java.util.zip.GZIPOutputStream;

/**
 * Writes tiles and their index.
 * Output: tiles/HASH.glb and cells/ID.HASH.json (both never change once written), textures.HASH.png and manifest.json.
 * The .glb files are stored gzip-compressed and must be served with "Content-Encoding: gzip".
 */
final class TileFiles {
    static final int LEVELS = 4;
    /** Blocks per side of an independently loaded cell. */
    static final int CELL = 4096;
    /** Top-level tiles per side of a cell. */
    static final int PER_CELL = CELL / (TileMesher.SIZE << LEVELS - 1);

    record Key(int level, int x, int z) {
        Key parent() {
            return new Key(level + 1, x >> 1, z >> 1);
        }

        /** @param i x + 2 * z */
        Key child(int i) {
            return new Key(level - 1, x * 2 + (i & 1), z * 2 + (i >> 1));
        }
    }

    /** @param lo lowest corner of the mesh, in the tile's own units */
    record Tile(String uri, double[] lo, double[] hi, int baseY) {}

    /** @param tile null when there is nothing to see
     *  @param half colours for the next level */
    record Made(Tile tile, CellGrid half) {}

    /** Where a world's block 0, 0, 0 lies on the BTE grid. */
    record Offset(int x, int y, int z) {
        static final Offset NONE = new Offset(0, 0, 0);
    }

    record Cell(String id, String uri, double lon, double lat) {}

    /** Called before a file is written, so that a cleanup in progress cannot delete it afterwards. */
    interface Guard {
        void beforeWrite(String uri) throws IOException;
    }

    /** Work done per detail level. */
    static final class Stats {
        final LongAdder tiles = new LongAdder(), quads = new LongAdder(), bytes = new LongAdder(), nanos = new LongAdder();
    }

    final Stats[] stats = new Stats[LEVELS];
    private final Path out;
    private final TextureAtlas atlas;
    private final Guard guard;

    TileFiles(Resources resources, Path out, Guard guard) throws IOException {
        this.out = out;
        this.guard = guard;
        this.atlas = new TextureAtlas(resources.textures);
        for (int i = 0; i < LEVELS; i++) stats[i] = new Stats();
        Files.createDirectories(out.resolve("tiles"));
        Files.createDirectories(out.resolve("cells"));
    }

    /** @return null when no chunk in the tile is generated */
    Made detailed(TileMesher mesher, Key k, Offset offset) throws IOException {
        long start = System.nanoTime();
        TileMesher.Result r = mesher.mesh(k.x, k.z);
        return r == null ? null : new Made(save(k, r.mesh(), r.baseY(), offset, start), r.halfGrid());
    }

    /** @param parts half grids of the four tiles one level below, in x + 2 * z order; null where there is none */
    Made coarse(Key k, CellGrid[] parts, Offset offset) throws IOException {
        long start = System.nanoTime();
        CellGrid grid = CellGrid.join(parts, TileMesher.SIZE / 2, 1 << k.level);
        return new Made(save(k, grid.mesh(atlas.plain), grid.baseY, offset, start), k.level < LEVELS - 1 ? grid.half() : null);
    }

    private static GlbWriter.Placement placement(Key k, int baseY, Offset o) {
        int blocks = TileMesher.SIZE << k.level;
        return new GlbWriter.Placement(k.x * blocks + o.x, baseY + o.y, k.z * blocks + o.z, TileMesher.SIZE, 1 << k.level);
    }

    private Tile save(Key k, MeshBuffer mesh, int baseY, Offset offset, long start) throws IOException {
        if (mesh.quads == 0) return null;
        byte[] glb = GlbWriter.write(mesh, placement(k, baseY, offset));
        byte[] packed = gzip(glb);
        String uri = "tiles/" + hash(glb) + ".glb";
        write(uri, packed);
        double[][] e = GlbWriter.extent(mesh);
        Stats s = stats[k.level];
        s.tiles.increment();
        s.quads.add(mesh.quads);
        s.bytes.add(packed.length);
        s.nanos.add(System.nanoTime() - start);
        return new Tile(uri, e[0], e[1], baseY);
    }

    /** Never leaves a half-written file under its final name. */
    private void write(String uri, byte[] data) throws IOException {
        guard.beforeWrite(uri);
        Path file = out.resolve(uri), temporary = Files.createTempFile(file.getParent(), "new", ".tmp");
        Files.write(temporary, data);
        Files.setPosixFilePermissions(temporary, java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    /**
     * Writes the index of one cell.
     * @param id    unique name of the cell on the whole map
     * @param tiles all tiles of the cell
     * @return null when the cell is empty
     */
    Cell writeCell(String id, int cx, int cz, Map<Key, Tile> tiles, Offset o) throws IOException {
        int scale = 1 << LEVELS - 1;
        StringJoiner children = new StringJoiner(",");
        double[] lo = {1e9, 1e9, 1e9}, hi = {-1e9, -1e9, -1e9};
        List<Key> tops = tiles.keySet().stream().filter(k -> k.level == LEVELS - 1).sorted(Comparator.comparingInt(Key::x).thenComparingInt(Key::z)).toList();
        if (tops.isEmpty()) return null;
        for (Key k : tops) {
            children.add(node(k, tiles, o));
            Tile t = tiles.get(k);
            double[] shift = {k.x * TileMesher.SIZE - cx * (CELL / scale), t.baseY / (double) scale, k.z * TileMesher.SIZE - cz * (CELL / scale)};
            for (int i = 0; i < 3; i++) {
                lo[i] = Math.min(lo[i], t.lo[i] + shift[i]);
                hi[i] = Math.max(hi[i], t.hi[i] + shift[i]);
            }
        }
        var place = new GlbWriter.Placement(cx * CELL + o.x, o.y, cz * CELL + o.z, CELL / scale, scale);
        byte[] json = ("{\"asset\":{\"version\":\"1.1\"},\"geometricError\":4096,\"root\":{\"boundingVolume\":{\"box\":" + numbers(GlbWriter.boundingBox(lo, hi, place))
                + "},\"geometricError\":2048,\"refine\":\"REPLACE\",\"children\":[" + children + "]}}").getBytes(StandardCharsets.UTF_8);
        String uri = "cells/" + id + "." + hash(json) + ".json";
        write(uri, json);
        double[] m = net.bteearth.projection.BteProjection.toGeo((cx + 0.5) * CELL + o.x, (cz + 0.5) * CELL + o.z);
        return new Cell(id, uri, m[0], m[1]);
    }

    private static String node(Key k, Map<Key, Tile> tiles, Offset o) {
        Tile t = tiles.get(k);
        StringJoiner children = new StringJoiner(",", ",\"children\":[", "]").setEmptyValue("");
        if (k.level > 0) for (int i = 0; i < 4; i++) {
            Key c = k.child(i);
            if (tiles.containsKey(c)) children.add(node(c, tiles, o));
        }
        double error = k.level == 0 ? 0 : 1 << k.level;
        return "{\"boundingVolume\":{\"box\":" + numbers(GlbWriter.boundingBox(t.lo, t.hi, placement(k, t.baseY, o))) + "},\"geometricError\":" + error + ",\"content\":{\"uri\":\"../" + t.uri + "\"}" + children + "}";
    }

    void writeManifest(Collection<Cell> cells) throws IOException {
        String textures = "textures." + hash(atlas.png) + ".png";
        write(textures, atlas.png);
        StringJoiner list = new StringJoiner(",\n", "[\n", "\n  ]").setEmptyValue("[]");
        for (Cell c : cells) list.add(String.format(Locale.ROOT, "    {\"id\": \"%s\", \"uri\": \"%s\", \"center\": [%.6f, %.6f]}", c.id, c.uri, c.lon, c.lat));
        write("manifest.json", ("{\n  \"version\": 1,\n  \"textures\": {\"uri\": \"%s\", \"columns\": %d, \"rows\": %d},\n  \"cells\": %s\n}\n"
                .formatted(textures, TextureAtlas.COLUMNS, atlas.rows, list)).getBytes(StandardCharsets.UTF_8));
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
