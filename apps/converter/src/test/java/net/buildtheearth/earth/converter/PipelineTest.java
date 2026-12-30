package net.buildtheearth.earth.converter;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Collectors;
import net.buildtheearth.earth.receiver.ReceiverServer;
import net.buildtheearth.earth.store.*;
import net.buildtheearth.earth.sync.*;
import net.buildtheearth.earth.testworld.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;

/**
 * Sends a world through the real upload service, archive, queue and converter.
 * TEST_DATABASE_URL must point at an empty throwaway database: the test deletes all tables in it.
 */
@EnabledIfEnvironmentVariable(named = "TEST_DATABASE_URL", matches = ".+")
class PipelineTest {
    @TempDir
    Path folder;

    private Database database;
    private Archive archive;
    private ReceiverServer receiver;
    private Resources resources;
    private String token, url;
    private RegionWriter blocks;

    @BeforeEach
    void setUp() throws Exception {
        String address = System.getenv("TEST_DATABASE_URL");
        try (var c = java.sql.DriverManager.getConnection(address);
                var s = c.createStatement()) {
            s.execute(
                    "drop table if exists services, alerts, garbage, overview, groups, cells, tiles, dirty_tiles, source_tiles, areas, worlds, servers cascade");
        }
        database = new Database(address);
        archive = new Archive(folder.resolve("archive"));
        receiver = new ReceiverServer(new InetSocketAddress("127.0.0.1", 0), database, archive);
        url = "http://127.0.0.1:" + receiver.port();
        token = database.addServer("team");
        Path pack = folder.resolve("pack");
        ResourcePackGenerator.generate(pack);
        resources = new Resources(List.of(pack));

        // hills, stone with ore below, and hollow houses with windows
        blocks = new RegionWriter(6001, -10210, -64, 256);
        var random = new Random(5);
        for (int x = 0; x < 512; x++)
            for (int z = 0; z < 512; z++) {
                int top = 20 + (int) (6 * Math.sin(x / 30.0) + 6 * Math.cos(z / 40.0));
                for (int y = -64; y < top; y++)
                    blocks.set(x, y, z, random.nextInt(50) == 0 ? "minecraft:bricks" : "minecraft:stone");
                blocks.set(x, top, z, "minecraft:grass_block");
            }
        for (int i = 0; i < 60; i++) house(random.nextInt(490), random.nextInt(490), 25 + random.nextInt(20));
    }

    private void house(int x0, int z0, int top) {
        for (int x = 0; x < 12; x++)
            for (int z = 0; z < 12; z++)
                for (int y = 10; y <= top; y++) {
                    boolean wall = x == 0 || z == 0 || x == 11 || z == 11;
                    blocks.set(
                            x0 + x,
                            y,
                            z0 + z,
                            y == top
                                    ? "minecraft:stone"
                                    : !wall
                                            ? "minecraft:air"
                                            : y % 4 == 0 && x % 3 == 0 ? "minecraft:glass" : "minecraft:bricks");
                }
    }

    @AfterEach
    void tearDown() {
        receiver.close();
    }

    private Path world() {
        return folder.resolve("world");
    }

    private int sync() throws Exception {
        try (var uploader = new HttpUploader(url, token, new RateLimiter(0))) {
            uploader.register("my world", 0, 0, 0);
            var stripper = new ChunkStripper(n -> Set.of("minecraft:stone", "minecraft:bricks", "minecraft:grass_block")
                    .contains(n));
            int sent = new WorldSync(
                            "my world",
                            world().resolve("region"),
                            folder.resolve("state"),
                            stripper,
                            uploader,
                            new RateLimiter(0),
                            m -> {})
                    .pass(60_000)
                    .uploaded();
            sql("update dirty_tiles set ready_at = now()"); // skip the pause of the first sync
            return sent;
        }
    }

    private void sql(String text) throws Exception {
        try (var c = database.transaction();
                var s = c.createStatement()) {
            s.execute(text);
            c.commit();
        }
    }

    private LiveConverter converter() throws Exception {
        return new LiveConverter(database, archive, resources, folder.resolve("live"), folder.resolve("work"), 2);
    }

    /** Files reachable from the manifest. */
    private static Set<String> published(Path tiles) throws IOException {
        Set<String> out = new TreeSet<>();
        var uri = java.util.regex.Pattern.compile("\"((?:groups|cells|maps|overview)[/.][^\"]+\\.(?:json|png|bin))\"");
        var tile = java.util.regex.Pattern.compile("\"([0-9a-f]{3})([0-9a-f]{17})\"");
        Deque<String> open = new ArrayDeque<>(List.of("manifest.json"));
        while (!open.isEmpty()) {
            String text = Files.readString(tiles.resolve(open.pop()));
            for (var m = uri.matcher(text); m.find(); )
                if (out.add(m.group(1)) && m.group(1).endsWith(".json")) open.add(m.group(1));
            for (var m = tile.matcher(text); m.find(); )
                out.add("tiles/" + m.group(1) + "/" + m.group(1) + m.group(2) + ".tile");
        }
        for (String f : out) assertTrue(Files.exists(tiles.resolve(f)), f);
        return out;
    }

    private static Set<String> tileFiles(Set<String> files) {
        return files.stream().filter(f -> f.endsWith(".tile")).collect(Collectors.toSet());
    }

    /** What a direct conversion of the original world gives. */
    private Set<String> expected() throws Exception {
        Path out = Files.createTempDirectory(folder, "direct");
        BlockWorld world = new BlockWorld(world(), resources, false);
        new TilesetBuilder(world, new TileFiles(resources, out, u -> {})).build(world.regions(), 4);
        return tileFiles(published(out));
    }

    @Test
    void keepsWarpsAtTheirRealPlace() throws Exception {
        try (var uploader = new HttpUploader(url, token, new RateLimiter(0));
                var client = HttpClient.newHttpClient()) {
            var list = HttpRequest.newBuilder(URI.create(url + "/v1/warps")).build();
            double[] block = net.buildtheearth.earth.projection.BteProjection.fromGeo(4.35, 50.85);
            String warp = "{\"name\":\"%s\",\"source\":\"essentials\",\"command\":\"/warp a\",\"world\":\"%s\",\"x\":"
                    + (block[0] - 1000) + ",\"y\":120,\"z\":" + (block[1] - 2000) + "}";
            uploader.sendWarps(
                    "[" + warp.formatted("Grand Place", "warped") + "," + warp.formatted("Elsewhere", "unknown") + "]");
            assertEquals(
                    "{\"warps\":[]}",
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body(),
                    "its world is not known yet");
            uploader.register("warped", 1000, -50, 2000);
            String expected =
                    "{\"warps\":[{\"name\":\"Grand Place\",\"source\":\"essentials\",\"command\":\"/warp a\",\"lon\":4.35,\"lat\":50.85,\"height\":70.0}]}";
            assertEquals(
                    expected,
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body());
            for (String bad : List.of(
                    "{",
                    "{}",
                    "1",
                    "[1]",
                    "[{}]",
                    "[null]",
                    "[" + warp.formatted(" ", "warped") + "]",
                    "[" + warp.formatted("a\\n", "warped") + "]"))
                assertThrows(IOException.class, () -> uploader.sendWarps(bad), bad);
            assertEquals(
                    expected,
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body(),
                    "a bad list changes nothing");
            try (var stranger = new HttpUploader(url, "wrong", new RateLimiter(0))) {
                assertThrows(IOException.class, () -> stranger.sendWarps("[]"));
            }
            uploader.sendWarps("[]");
            assertEquals(
                    "{\"warps\":[]}",
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body());
        }
    }

    @Test
    void listsPlayersAtTheirRealPlace() throws Exception {
        try (var uploader = new HttpUploader(url, token, new RateLimiter(0));
                var client = HttpClient.newHttpClient()) {
            var list = HttpRequest.newBuilder(URI.create(url + "/v1/players")).build();
            uploader.register("shifted", 1000, -50, 2000);
            double[] block = net.buildtheearth.earth.projection.BteProjection.fromGeo(4.35, 50.85);
            String player = "{\"name\":\"%s\",\"skin\":\"%s\",\"world\":\"%s\",\"x\":" + (block[0] - 1000)
                    + ",\"y\":120,\"z\":" + (block[1] - 2000) + "}";
            uploader.sendPlayers("[" + player.formatted("Builder", "ab12", "shifted") + ","
                    + player.formatted("Elsewhere", "", "unknown") + "," + player.formatted("Odd", "../x", "shifted")
                    + "]");
            String answer =
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body();
            assertTrue(
                    answer.contains(
                            "{\"name\":\"Builder\",\"skin\":\"ab12\",\"lon\":4.35,\"lat\":50.85,\"height\":70.0}"),
                    answer);
            assertFalse(answer.contains("Elsewhere") || answer.contains(".."), answer);
            for (String bad : List.of(
                    "{", "{}", "1", "[1]", "[{}]", "[null]", "{\"players\":1}", player.formatted("a", "", "shifted")))
                assertThrows(IOException.class, () -> uploader.sendPlayers(bad), bad);
            uploader.sendPlayers("[]");
            assertEquals(
                    "{\"players\":[]}",
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body());
            // as plugin 0.5 sends it
            uploader.sendPlayers(
                    "{\"consent\":true,\"players\":[" + player.formatted("Builder", "ab12", "shifted") + "]}");
            assertTrue(client.send(list, HttpResponse.BodyHandlers.ofString())
                    .body()
                    .contains("Builder"));
            uploader.sendPlayers("[]");
            assertEquals(
                    "{\"players\":[]}",
                    client.send(list, HttpResponse.BodyHandlers.ofString()).body());
            try (var stranger = new HttpUploader(url, "wrong", new RateLimiter(0))) {
                assertThrows(IOException.class, () -> stranger.sendPlayers("[]"));
            }
        }
    }

    @Test
    void liveMapAlwaysMatchesTheWorld() throws Exception {
        Path file = blocks.write(world().resolve("region"));
        Files.setLastModifiedTime(file, java.nio.file.attribute.FileTime.fromMillis(1_700_000_000_000L));
        assertEquals(1024, sync());
        try (LiveConverter a = converter();
                LiveConverter b = converter();
                var pool = Executors.newFixedThreadPool(2)) {
            var jobs = new ArrayList<Future<?>>();
            for (LiveConverter c : List.of(a, b))
                jobs.add(pool.submit(() -> {
                    while (c.convertNext())
                        ;
                    return null;
                }));
            for (var j : jobs) j.get();
            assertEquals(expected(), tileFiles(published(folder.resolve("live"))));

            // maps from before there were pictures for far away get them without converting anything
            Set<String> whole = published(folder.resolve("live"));
            sql("update groups set pictures = null");
            try (LiveConverter c = converter()) {
                assertFalse(c.convertNext());
            }
            Set<String> again = published(folder.resolve("live")); // the overview may be newer
            for (Set<String> s : List.of(whole, again)) s.removeIf(f -> f.startsWith("overview"));
            assertEquals(whole, again);

            // one new house near a tile corner
            Set<String> before = tileFiles(published(folder.resolve("live")));
            house(250, 250, 50);
            blocks.write(world().resolve("region"));
            int sent = sync();
            assertTrue(sent >= 1 && sent <= 4, sent + " chunks sent");
            while (a.convertNext())
                ;
            Set<String> after = tileFiles(published(folder.resolve("live")));
            assertEquals(expected(), after);
            assertNotEquals(before, after);
            var replaced = new HashSet<>(before);
            replaced.removeAll(after);
            assertTrue(replaced.size() <= 15, replaced.size() + " tiles replaced"); // 4 + 4 + 4 + 1 + 1 + 1

            // replaced files stay for open browsers, then go
            for (String f : before)
                assertTrue(Files.exists(folder.resolve("live").resolve(f)));
            a.cleanUp(0);
            Path live = folder.resolve("live");
            try (var files = Files.walk(live)) {
                Set<String> left = files.filter(Files::isRegularFile)
                        .map(f -> live.relativize(f).toString())
                        .filter(f -> !f.startsWith("textures.") && !f.equals("manifest.json"))
                        .collect(Collectors.toSet());
                assertEquals(published(live), left);
            }
            assertEquals(after, tileFiles(published(folder.resolve("live"))));

            // moving the world converts it all again, at the new place
            database.putWorld(database.findServer(token), "my world", 1024, 0, 0);
            while (a.convertNext())
                ;
            assertTrue(Collections.disjoint(after, tileFiles(published(folder.resolve("live")))));

            // a deleted region disappears from the map
            Files.delete(file);
            sync();
            while (a.convertNext())
                ;
            assertEquals(1, published(folder.resolve("live")).size(), "only the overview is left");
        }
    }

    /** Sends a test world as it looks after leaving out some chunks. */
    private Path upload(
            String server,
            String token,
            RegionWriter content,
            int offsetX,
            java.util.function.BiPredicate<Integer, Integer> keep)
            throws Exception {
        Path world = folder.resolve(server);
        Path file = content.write(Files.createDirectories(world.resolve("region")));
        only(file, keep);
        try (var uploader = new HttpUploader(url, token, new RateLimiter(0))) {
            uploader.register("world", offsetX, 0, 0);
            new WorldSync(
                            "world",
                            world.resolve("region"),
                            folder.resolve("state-" + server),
                            new ChunkStripper(n -> false),
                            uploader,
                            new RateLimiter(0),
                            m -> {})
                    .pass(60_000);
        }
        sql("update dirty_tiles set ready_at = now()");
        return world;
    }

    /** Empties all chunks that the test on x and z (0 to 31) refuses. */
    private static void only(Path file, java.util.function.BiPredicate<Integer, Integer> keep) throws IOException {
        byte[][] packed = new byte[RegionFile.CHUNKS][];
        int[] times = new int[RegionFile.CHUNKS];
        try (RegionFile r = new RegionFile(file)) {
            for (int i = 0; i < RegionFile.CHUNKS; i++)
                if (keep.test(i % 32, i / 32)) {
                    packed[i] = r.packed(i);
                    times[i] = r.timestamp(i) + 1;
                }
        }
        RegionFile.write(file, packed, times);
    }

    private Set<String> direct(Path source, int offsetX, java.util.function.BiPredicate<Integer, Integer> keep)
            throws Exception {
        Path copy = Files.createTempDirectory(folder, "copy"),
                region = Files.createDirectories(copy.resolve("region")),
                out = Files.createTempDirectory(folder, "direct");
        for (Path f : Files.list(source.resolve("region")).toList())
            only(Files.copy(f, region.resolve(f.getFileName())), keep);
        BlockWorld world = new BlockWorld(copy, resources, false);
        new TilesetBuilder(world, new TileFiles(resources, out, u -> {}), new TileFiles.Offset(offsetX, 0, 0))
                .build(world.regions(), 4);
        return tileFiles(published(out));
    }

    @Test
    void oneBadTileDoesNotHoldBackTheOthers() throws Exception {
        blocks.write(world().resolve("region"));
        sync();
        try (LiveConverter c = converter()) {
            // its grid cannot be saved where a folder with something in it already is
            int x = 6001 * 4 + 1, z = -10210 * 4 + 2;
            Path blocked = folder.resolve("work/1/0/" + (x >> 6) + "_" + (z >> 6) + "/" + x + "_" + z + ".grid");
            Files.createDirectories(blocked.resolve("something"));
            while (c.convertNext())
                ;
            assertEquals(36, waiting()); // all in one step at first, with the empty ones around the region
            sql("update dirty_tiles set ready_at = now()");
            while (c.convertNext())
                ;
            assertEquals(
                    4,
                    waiting()); // it and the three that share a coarse tile with it, which cannot be made from a folder
            Files.delete(blocked.resolve("something"));
            Files.delete(blocked);
            sql("update dirty_tiles set ready_at = now()");
            while (c.convertNext())
                ;
            assertEquals(0, waiting());
            assertEquals(expected(), tileFiles(published(folder.resolve("live"))));
        }
    }

    private int waiting() throws Exception {
        try (var c = database.transaction();
                var s = c.createStatement();
                var r = s.executeQuery("select count(*) from dirty_tiles")) {
            r.next();
            return r.getInt(1);
        }
    }

    @Test
    void headsKeepTheirPictures() throws Exception {
        String picture = "ab".repeat(32);
        blocks.head(100, 50, 100, "minecraft:player_head[rotation=5]", picture);
        blocks.head(101, 50, 100, "minecraft:player_wall_head[facing=west]", picture);
        blocks.write(world().resolve("region"));
        sync();
        try (LiveConverter c = converter()) {
            while (c.convertNext())
                ;
        }
        Set<String> files = tileFiles(published(folder.resolve("live")));
        assertEquals(expected(), files);
        List<byte[]> found = new ArrayList<>();
        for (String f : files)
            try (var in = new java.util.zip.GZIPInputStream(
                    Files.newInputStream(folder.resolve("live").resolve(f)))) {
                byte[] tile = in.readAllBytes();
                if (new String(tile, 0, 4, StandardCharsets.US_ASCII).equals("BTE5")) found.add(tile);
            }
        assertEquals(1, found.size());
        byte[] tile = found.getFirst();
        var end = java.nio.ByteBuffer.wrap(tile, tile.length - 4 - 64 - 14 - 4, 86)
                .order(java.nio.ByteOrder.LITTLE_ENDIAN);
        assertEquals(2, end.getInt());
        byte[] rows = new byte[14], name = new byte[64];
        end.get(rows).get(name);
        assertArrayEquals(
                new byte[] {100, 101, 114, 114, 0, 0, 100, 100, 5, 19, 0, 0, 0, 0}, rows); // the world starts at -64
        assertEquals(picture, new String(name, StandardCharsets.US_ASCII));
        assertEquals(1, end.getInt());
    }

    @Test
    void convertsEverythingAgainWhenBlocksAreDrawnDifferently() throws Exception {
        blocks.write(world().resolve("region"));
        sync();
        Path version = folder.resolve("work/renderer-version");
        try (LiveConverter c = converter()) {
            while (c.convertNext())
                ;
        }
        try (LiveConverter c = converter()) {
            assertFalse(c.convertNext(), "nothing to do after a normal restart");
        }
        Files.delete(version); // like a map from before there were versions
        try (LiveConverter c = converter()) {
            assertTrue(Files.exists(version));
            assertTrue(c.convertNext());
        }
    }

    @Test
    void overlappingWorldsAreSplitByTeamArea() throws Exception {
        // the same place in two worlds, one of which is stored 512 blocks further west
        RegionWriter other = new RegionWriter(6000, -10210, -64, 64);
        for (int x = 0; x < 512; x++)
            for (int z = 0; z < 512; z++) for (int y = -64; y < 30; y++) other.set(x, y, z, "minecraft:bricks");
        String second = database.addServer("second");
        database.setTeam("team", "team-a");
        database.setTeam("second", "team-b");

        // team A owns the whole region; team B owns the smaller part east of the middle
        int x0 = 6001 * 512, z0 = -10210 * 512;
        database.setAreas(areas(
                new int[] {x0 - 100, z0 - 100, x0 + 612, z0 + 612}, new int[] {x0 + 256, z0 - 50, x0 + 562, z0 + 562}));
        // team B has no chunks in the last three rows
        Path a = upload("team", token, blocks, 0, (x, z) -> true);
        try (LiveConverter converter = converter()) {
            while (converter.convertNext())
                ;
            assertEquals(direct(a, 0, (x, z) -> true), tileFiles(published(folder.resolve("live"))));

            Path b = upload("second", second, other, 512, (x, z) -> z < 29);
            while (converter.convertNext())
                ;
            Set<String> expected = new TreeSet<>(direct(a, 0, (x, z) -> x < 16 || z >= 29));
            expected.addAll(direct(b, 512, (x, z) -> x >= 16 && z < 29));
            assertEquals(expected, tileFiles(published(folder.resolve("live"))));

            // the border moves four chunks to the east
            database.setAreas(areas(
                    new int[] {x0 - 100, z0 - 100, x0 + 612, z0 + 612},
                    new int[] {x0 + 320, z0 - 50, x0 + 562, z0 + 562}));
            while (converter.convertNext())
                ;
            expected = new TreeSet<>(direct(a, 0, (x, z) -> x < 20 || z >= 29));
            expected.addAll(direct(b, 512, (x, z) -> x >= 20 && z < 29));
            assertEquals(expected, tileFiles(published(folder.resolve("live"))));

            // team B moves its world away: team A is complete again
            database.putWorld(database.findServer(second), "world", 512 + 4096, 0, 0);
            while (converter.convertNext())
                ;
            expected = new TreeSet<>(direct(a, 0, (x, z) -> true));
            expected.addAll(direct(b, 512 + 4096, (x, z) -> z < 29));
            assertEquals(expected, tileFiles(published(folder.resolve("live"))));
        }
    }

    /** Rectangles in block coordinates, for team-a, team-b, ... */
    private Path areas(int[]... rectangles) throws IOException {
        var features = new StringJoiner(",");
        char team = 'a';
        for (int[] r : rectangles) {
            var points = new StringJoiner(",", "[", "]");
            // many points per side, because straight lines on the globe are bent in block coordinates
            for (int side = 0; side < 4; side++)
                for (int i = 0; i < 20; i++) {
                    double t = i / 20.0,
                            x =
                                    side == 0
                                            ? r[0] + t * (r[2] - r[0])
                                            : side == 1 ? r[2] : side == 2 ? r[2] - t * (r[2] - r[0]) : r[0];
                    double z = side == 0
                            ? r[1]
                            : side == 1 ? r[1] + t * (r[3] - r[1]) : side == 2 ? r[3] : r[3] - t * (r[3] - r[1]);
                    points.add(Arrays.toString(net.buildtheearth.earth.projection.BteProjection.toGeo(x, z)));
                }
            features.add("{\"properties\":{\"team\":\"team-" + team++ + "\",\"name\":\"\",\"manual\":false,\"km2\":"
                    + (r[2] - r[0]) + "},\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[" + points + "]}}");
        }
        return Files.writeString(folder.resolve("areas.geojson"), "{\"features\":[" + features + "]}");
    }

    @Test
    void refusesBadUploads() throws Exception {
        database.putWorld(database.findServer(token), "w", 0, 0, 0);
        byte[] empty = ChunkBatch.encode(List.of());
        byte[] junkChunk =
                ChunkBatch.encode(List.of(new ChunkBatch.Update(0, 0, "junk".getBytes(StandardCharsets.UTF_8))));
        assertEquals(204, post("w", token, empty));
        assertEquals(401, post("w", "wrong", empty));
        assertEquals(404, post("..%2F..", token, empty));
        assertEquals(400, post("w", token, "junk".getBytes(StandardCharsets.UTF_8)));
        assertEquals(400, post("w", token, junkChunk));
        String other = database.addServer("other");
        assertEquals(404, post("w", other, empty), "worlds of other servers are out of reach");
        assertTrue(database.revokeServer("team"));
        assertEquals(401, post("w", token, empty));
        try (var c = database.transaction();
                var s = c.createStatement();
                var r = s.executeQuery("select count(*) from dirty_tiles")) {
            r.next();
            assertEquals(0, r.getInt(1));
        }
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpUploader("http://map.example", token, new RateLimiter(0)));
    }

    private int post(String world, String token, byte[] body) throws Exception {
        try (var client = HttpClient.newHttpClient()) {
            return client.send(
                            HttpRequest.newBuilder(URI.create(url + "/v1/worlds/" + world + "/chunks"))
                                    .header("Authorization", "Bearer " + token)
                                    .POST(HttpRequest.BodyPublishers.ofByteArray(body))
                                    .build(),
                            HttpResponse.BodyHandlers.ofString())
                    .statusCode();
        }
    }
}
