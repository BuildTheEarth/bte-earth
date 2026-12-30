package net.buildtheearth.earth.converter;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.concurrent.atomic.LongAdder;
import java.util.stream.Collectors;
import java.util.zip.GZIPOutputStream;
import javax.imageio.ImageIO;
import net.buildtheearth.earth.projection.BteProjection;
import net.buildtheearth.earth.projection.OutOfBoundsException;

/**
 * Writes tiles and their index.
 * Output: tiles/ABC/HASH.tile, cells/ID.HASH.json, maps/HASH.png (from above, of cells and of many cells at once), groups/ID.HASH.json, heads/HASH.bin (the game's own heads), overview.HASH.bin and textures.HASH.png,
 * which all never change once written, and manifest.json. The manifest lists groups and a group lists cells, so that nobody has to load the whole planet.
 * The .tile files, described in TileWriter, are stored gzip-compressed and must be served with "Content-Encoding: gzip".
 */
final class TileFiles {
    static final int LEVELS = 6;
    /** Blocks per side of an independently loaded cell. */
    static final int CELL = 4096;
    /** Top-level tiles per side of a cell. */
    static final int PER_CELL = CELL / (TileMesher.SIZE << LEVELS - 1);
    /** The picture from above has one pixel for this many blocks. It is drawn from the half-size grids of one level. */
    private static final int MAP_BLOCKS = 8;

    static final int MAP_LEVEL = 2;

    /** Blocks per side of a group of cells. */
    static final int GROUP = CELL * 32;
    /** Pixels per side of a cell's small picture. */
    private static final int VIEW = 16;

    record Key(int level, int x, int z) {
        Key parent() {
            return new Key(level + 1, x >> 1, z >> 1);
        }

        /** @param i x + 2 * z */
        Key child(int i) {
            return new Key(level - 1, x * 2 + (i & 1), z * 2 + (i >> 1));
        }
    }

    /** @param lo, hi lowest and highest point in blocks */
    record Tile(String uri, double lo, double hi) {}

    /** @param tile null when there is nothing to see or no place for it on Earth
     *  @param half half-size grid for the next level; the grid itself for the last level */
    record Made(Tile tile, CellGrid half) {}

    /** Where a world's block 0, 0, 0 lies on the BTE grid. */
    record Offset(int x, int y, int z) {
        static final Offset NONE = new Offset(0, 0, 0);
    }

    /** What a browser needs to show a cell before it knows its other tiles.
     *  @param tile  name of the coarsest tile
     *  @param lo, hi lowest and highest point in blocks
     *  @param frame the numbers of {@link TileWriter.Frame} for the whole cell, in blocks */
    record Root(String tile, int lo, int hi, double[] frame) {}

    /** @param map  picture of the cell from above
     *  @param x    west edge on the BTE grid
     *  @param z    north edge on the BTE grid
     *  @param view small picture from above: RGB for each pixel, black where there is nothing
     *  @param footprint which full-detail tiles exist, one bit each: row by row, eight tiles per byte */
    record Cell(
            String id,
            String uri,
            String map,
            double lon,
            double lat,
            int x,
            int z,
            byte[] view,
            byte[] footprint,
            Root root) {
        int groupX() {
            return Math.floorDiv(x, GROUP);
        }

        int groupZ() {
            return Math.floorDiv(z, GROUP);
        }
    }

    /** @param radius   kilometres from lon, lat to the farthest middle of a cell
     *  @param pictures files it uses besides its own: the picture of the whole group from above, then those of its parts */
    record Group(int x, int z, String uri, double lon, double lat, double radius, List<String> pictures) {}

    /** Finds the grid of a last-level tile. */
    interface Grids {
        CellGrid get(Key key) throws IOException;
    }

    /** Called before a file is written, so that a cleanup in progress cannot delete it afterwards. */
    interface Guard {
        void beforeWrite(String uri) throws IOException;
    }

    /** Work done per detail level. */
    static final class Stats {
        final LongAdder tiles = new LongAdder(),
                quads = new LongAdder(),
                bytes = new LongAdder(),
                nanos = new LongAdder();
    }

    final Stats[] stats = new Stats[LEVELS];
    private final Path out;
    private final TextureAtlas atlas;
    private final byte[] names;
    private final Guard guard;
    private final FarPictures far;
    /** The manifest's part about textures, once their files are written. */
    private String textures;

    TileFiles(Resources resources, Path out, Guard guard) throws IOException {
        this.out = out;
        this.guard = guard;
        this.far = new FarPictures(out, new FarPictures.Writer() {
            @Override
            public String write(byte[] png) throws IOException {
                return picture(png);
            }

            @Override
            public void keep(String uri) throws IOException {
                guard.beforeWrite(uri);
            }
        });
        this.atlas = resources.atlas;
        this.names = resources.names;
        for (int i = 0; i < LEVELS; i++) stats[i] = new Stats();
        Files.createDirectories(out.resolve("tiles"));
        Files.createDirectories(out.resolve("cells"));
        Files.createDirectories(out.resolve("maps"));
        Files.createDirectories(out.resolve("groups"));
        Files.createDirectories(out.resolve("heads"));
        for (var e : resources.heads.pictures.entrySet()) write("heads/" + e.getKey() + ".bin", e.getValue());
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
        return new Made(
                save(k, grid.mesh(atlas.white), grid.baseY, offset, start), k.level < LEVELS - 1 ? grid.half() : grid);
    }

    private static TileWriter.Placement placement(Key k, int baseY, Offset o) {
        int blocks = TileMesher.SIZE << k.level;
        return new TileWriter.Placement(
                k.x * blocks + o.x, baseY + o.y, k.z * blocks + o.z, TileMesher.SIZE, 1 << k.level);
    }

    private Tile save(Key k, MeshBuffer mesh, int baseY, Offset offset, long start) throws IOException {
        if (mesh.isEmpty()) return null;
        byte[] data;
        try {
            data = TileWriter.write(mesh, placement(k, baseY, offset));
        } catch (OutOfBoundsException e) {
            return null; // such as a lobby at block 0, 0, which has no place on Earth
        }
        byte[] packed = gzip(data);
        String name = hash(data),
                uri =
                        "tiles/" + name.substring(0, 3) + "/" + name
                                + ".tile"; // a file system cannot hold them all in one folder
        write(uri, packed);
        double[] heights = mesh.heights();
        Stats s = stats[k.level];
        s.tiles.increment();
        s.quads.add(mesh.rects + mesh.quads);
        s.bytes.add(packed.length);
        s.nanos.add(System.nanoTime() - start);
        int up = baseY + offset.y;
        return new Tile(uri, up + heights[0] * (1 << k.level), up + heights[1] * (1 << k.level));
    }

    /** Never leaves a half-written file under its final name. */
    private void write(String uri, byte[] data) throws IOException {
        guard.beforeWrite(uri);
        Path file = out.resolve(uri);
        if (uri.startsWith("tiles/")) Files.createDirectories(file.getParent());
        Path temporary = Files.createTempFile(file.getParent(), "new", ".tmp");
        Files.write(temporary, data);
        if (Files.getFileStore(temporary).supportsFileAttributeView("posix"))
            Files.setPosixFilePermissions(
                    temporary, java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    /**
     * Writes the index of one cell.
     * @param id    unique name of the cell on the whole map
     * @param tiles all tiles of the cell
     * @return null when the cell is empty
     */
    Cell writeCell(String id, int cx, int cz, Map<Key, Tile> tiles, Grids grids, Offset o) throws IOException {
        if (tiles.isEmpty()) return null;
        BufferedImage view = new BufferedImage(CELL / MAP_BLOCKS, CELL / MAP_BLOCKS, BufferedImage.TYPE_INT_ARGB);
        byte[] footprint = new byte[CELL / TileMesher.SIZE * (CELL / TileMesher.SIZE) / 8];
        // for each level, coarsest first: x, z, name, lowest and highest point of every tile, in a fixed order
        List<List<Object>> levels = new ArrayList<>();
        for (int i = 0; i < LEVELS; i++) levels.add(new ArrayList<>());
        double lo = Double.MAX_VALUE, hi = -Double.MAX_VALUE;
        String top = "";
        for (Key k : tiles.keySet().stream()
                .sorted(Comparator.comparingInt(Key::level)
                        .thenComparingInt(Key::z)
                        .thenComparingInt(Key::x))
                .toList()) {
            int n = CELL / (TileMesher.SIZE << k.level), x = k.x - cx * n, z = k.z - cz * n;
            Tile t = tiles.get(k);
            String name = t.uri.substring(t.uri.lastIndexOf('/') + 1, t.uri.lastIndexOf('.'));
            levels.get(LEVELS - 1 - k.level)
                    .addAll(List.of(x, z, "\"" + name + "\"", (int) Math.floor(t.lo), (int) Math.ceil(t.hi)));
            lo = Math.min(lo, t.lo);
            hi = Math.max(hi, t.hi);
            if (k.level == LEVELS - 1) top = name;
            if (k.level == 0) {
                int i = z * n + x;
                footprint[i / 8] |= (byte) (1 << i % 8);
            }
            CellGrid grid = k.level == MAP_LEVEL ? grids.get(k) : null;
            if (grid != null)
                view.setRGB(x * grid.size, z * grid.size, grid.size, grid.size, grid.topView(), 0, grid.size);
        }
        double[] m, frame;
        try {
            m = BteProjection.toGeo((cx + 0.5) * CELL + o.x, (cz + 0.5) * CELL + o.z);
            frame = TileWriter.Frame.of(new TileWriter.Placement(cx * CELL + o.x, 0, cz * CELL + o.z, CELL, 1))
                    .numbers();
        } catch (OutOfBoundsException e) {
            return null;
        }
        ByteArrayOutputStream png = new ByteArrayOutputStream();
        ImageIO.write(view, "png", png);
        String map = picture(png.toByteArray());
        byte[] json = levels.toString().replace(" ", "").getBytes(StandardCharsets.UTF_8);
        String uri = "cells/" + id + "." + hash(json) + ".json";
        write(uri, json);
        return new Cell(
                id,
                uri,
                map,
                m[0],
                m[1],
                cx * CELL + o.x,
                cz * CELL + o.z,
                shrink(view),
                footprint,
                new Root(top, (int) Math.floor(lo), (int) Math.ceil(hi), frame));
    }

    private String picture(byte[] png) throws IOException {
        String uri = "maps/" + hash(png) + ".png";
        write(uri, png);
        return uri;
    }

    /** Averages what there is. A pixel stays black unless at least a quarter of it is covered. */
    private static byte[] shrink(BufferedImage image) {
        int n = image.getWidth() / VIEW;
        byte[] out = new byte[VIEW * VIEW * 3];
        for (int i = 0; i < VIEW * VIEW; i++) {
            int[] sum = new int[3];
            int count = 0;
            for (int k = 0; k < n * n; k++) {
                int color = image.getRGB(i % VIEW * n + k % n, i / VIEW * n + k / n);
                if (color >>> 24 == 0) continue;
                count++;
                for (int c = 0; c < 3; c++) sum[c] += color >> 16 - 8 * c & 255;
            }
            if (count * 4 >= n * n) for (int c = 0; c < 3; c++) out[i * 3 + c] = (byte) Math.max(1, sum[c] / count);
        }
        return out;
    }

    /** @param cells all cells of one group, at least one, in a fixed order */
    Group writeGroup(List<Cell> cells) throws IOException {
        Cell middle = cells.get(cells.size() / 2);
        double radius = 0;
        Map<String, String> parts = far.parts(cells);
        StringJoiner list = new StringJoiner(
                ",\n",
                "{\"cells\":[\n",
                "\n],\n\"parts\":["
                        + parts.entrySet().stream()
                                .map(e -> "[" + e.getKey() + ",\"" + e.getValue() + "\"]")
                                .collect(Collectors.joining(","))
                        + "]}\n");
        for (Cell c : cells) {
            radius = Math.max(radius, kilometres(middle.lon, middle.lat, c.lon, c.lat));
            list.add(String.format(
                    Locale.ROOT,
                    "{\"id\":\"%s\",\"uri\":\"%s\",\"map\":\"%s\",\"center\":[%.5f,%.5f],\"origin\":[%d,%d],\"top\":\"%s\",\"heights\":[%d,%d],\"frame\":%s,\"footprint\":\"%s\",\"view\":\"%s\"}",
                    c.id,
                    c.uri,
                    c.map,
                    c.lon,
                    c.lat,
                    c.x,
                    c.z,
                    c.root.tile,
                    c.root.lo,
                    c.root.hi,
                    numbers(c.root.frame),
                    Base64.getEncoder().encodeToString(c.footprint),
                    Base64.getEncoder().encodeToString(c.view)));
        }
        byte[] json = list.toString().getBytes(StandardCharsets.UTF_8);
        String uri = "groups/" + middle.groupX() + "_" + middle.groupZ() + "." + hash(json) + ".json";
        write(uri, json);
        List<String> pictures = new ArrayList<>(List.of(far.group(cells)));
        pictures.addAll(parts.values());
        return new Group(middle.groupX(), middle.groupZ(), uri, middle.lon, middle.lat, radius, pictures);
    }

    private static double kilometres(double lon1, double lat1, double lon2, double lat2) {
        double a = Math.toRadians(lat1),
                b = Math.toRadians(lat2),
                u = Math.sin((b - a) / 2),
                v = Math.sin(Math.toRadians(lon2 - lon1) / 2);
        return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(u * u + Math.cos(a) * Math.cos(b) * v * v)));
    }

    /** One colour per cell for the view of the whole planet. Each takes 12 bytes: x and z of its corner (little-endian), RGB, and how much of it is covered (0 to 255). */
    String writeOverview(Collection<Cell> cells) throws IOException {
        ByteBuffer data = ByteBuffer.allocate(cells.size() * 12).order(ByteOrder.LITTLE_ENDIAN);
        for (Cell c : cells) {
            int[] sum = new int[3];
            int count = 0;
            for (int i = 0; i < c.view.length; i += 3)
                if (c.view[i] != 0) {
                    count++;
                    for (int k = 0; k < 3; k++) sum[k] += c.view[i + k] & 255;
                }
            data.putInt(c.x).putInt(c.z);
            for (int k = 0; k < 3; k++) data.put((byte) (count == 0 ? 0 : sum[k] / count));
            data.put((byte) Math.min(255, count));
        }
        String uri = "overview." + hash(data.array()) + ".bin";
        write(uri, data.array());
        return uri;
    }

    void writeManifest(Collection<Group> groups, String overview) throws IOException {
        if (textures == null) {
            String picture = "textures." + hash(atlas.png) + ".png", index = "textures." + hash(names) + ".json";
            write(picture, atlas.png);
            write(index, names);
            textures = "{\"uri\": \"%s\", \"columns\": %d, \"rows\": %d, \"names\": \"%s\"}"
                    .formatted(picture, TextureAtlas.COLUMNS, atlas.rows, index);
        }
        StringJoiner list = new StringJoiner(",\n", "[\n", "\n  ]").setEmptyValue("[]");
        for (Group g : groups)
            list.add(String.format(
                    Locale.ROOT,
                    "    {\"uri\": \"%s\", \"center\": [%.3f, %.3f], \"radius\": %.1f, \"far\": \"%s\"}",
                    g.uri,
                    g.lon,
                    g.lat,
                    g.radius + 0.1,
                    g.pictures.getFirst()));
        write(
                "manifest.json",
                ("{\n  \"version\": 4,\n  \"textures\": %s,\n  \"overview\": \"%s\",\n  \"groups\": %s\n}\n"
                                .formatted(textures, overview, list))
                        .getBytes(StandardCharsets.UTF_8));
    }

    private static String numbers(double[] values) {
        StringJoiner j = new StringJoiner(",", "[", "]");
        for (double v : values) j.add(String.format(Locale.ROOT, "%.9g", v));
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

    static String hash(byte[] data) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data), 0, 10);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
