package net.bteearth.worker;

import net.bteearth.ingest.IngestServer;
import net.bteearth.store.*;
import net.bteearth.sync.*;
import net.bteearth.testworld.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Sends a world through the real upload service, archive, queue and converter.
 * TEST_DATABASE_URL must point at an empty throwaway database: the test deletes all tables in it.
 */
@EnabledIfEnvironmentVariable(named = "TEST_DATABASE_URL", matches = ".+")
class PipelineTest {
    @TempDir Path folder;
    private Database database;
    private Archive archive;
    private IngestServer ingest;
    private Resources resources;
    private String token, url;
    private RegionWriter blocks;

    @BeforeEach
    void setUp() throws Exception {
        String address = System.getenv("TEST_DATABASE_URL");
        try (var c = java.sql.DriverManager.getConnection(address); var s = c.createStatement()) {
            s.execute("drop table if exists garbage, cells, tiles, dirty_tiles, worlds, servers cascade");
        }
        database = new Database(address);
        archive = new Archive(folder.resolve("archive"));
        ingest = new IngestServer(new InetSocketAddress("127.0.0.1", 0), database, archive);
        url = "http://127.0.0.1:" + ingest.port();
        token = database.addServer("team");
        Path pack = folder.resolve("pack");
        ResourcePackGenerator.generate(pack);
        resources = new Resources(List.of(pack));

        // hills, stone with ore below, and hollow houses with windows
        blocks = new RegionWriter(6001, -10210, -64, 256);
        var random = new Random(5);
        for (int x = 0; x < 512; x++) for (int z = 0; z < 512; z++) {
            int top = 20 + (int) (6 * Math.sin(x / 30.0) + 6 * Math.cos(z / 40.0));
            for (int y = -64; y < top; y++) blocks.set(x, y, z, random.nextInt(50) == 0 ? "minecraft:bricks" : "minecraft:stone");
            blocks.set(x, top, z, "minecraft:grass_block");
        }
        for (int i = 0; i < 60; i++) house(random.nextInt(490), random.nextInt(490), 25 + random.nextInt(20));
    }

    private void house(int x0, int z0, int top) {
        for (int x = 0; x < 12; x++) for (int z = 0; z < 12; z++) for (int y = 10; y <= top; y++) {
            boolean wall = x == 0 || z == 0 || x == 11 || z == 11;
            blocks.set(x0 + x, y, z0 + z, y == top ? "minecraft:stone" : !wall ? "minecraft:air" : y % 4 == 0 && x % 3 == 0 ? "minecraft:glass" : "minecraft:bricks");
        }
    }

    @AfterEach
    void tearDown() {
        ingest.close();
    }

    private Path world() {
        return folder.resolve("world");
    }

    private int sync() throws Exception {
        try (var uploader = new HttpUploader(url, token, new RateLimiter(0))) {
            uploader.register("my world", 0, 0, 0);
            var stripper = new ChunkStripper(n -> Set.of("minecraft:stone", "minecraft:bricks", "minecraft:grass_block").contains(n));
            int sent = new WorldSync("my world", world().resolve("region"), folder.resolve("state"), stripper, uploader, new RateLimiter(0), m -> {}).pass(60_000).uploaded();
            sql("update dirty_tiles set ready_at = now()"); // skip the pause of the first sync
            return sent;
        }
    }

    private void sql(String text) throws Exception {
        try (var c = database.transaction(); var s = c.createStatement()) {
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
        var uri = java.util.regex.Pattern.compile("\"uri\": ?\"(?:\\.\\./)?((?:cells|tiles)/[^\"]+)\"");
        var m = uri.matcher(Files.readString(tiles.resolve("manifest.json")));
        while (m.find()) {
            out.add(m.group(1));
            var t = uri.matcher(Files.readString(tiles.resolve(m.group(1))));
            while (t.find()) out.add(t.group(1));
        }
        for (String f : out) assertTrue(Files.exists(tiles.resolve(f)), f);
        return out;
    }

    private static Set<String> glb(Set<String> files) {
        return files.stream().filter(f -> f.endsWith(".glb")).collect(Collectors.toSet());
    }

    /** What a direct conversion of the original world gives. */
    private Set<String> expected() throws Exception {
        Path out = Files.createTempDirectory(folder, "direct");
        BlockWorld world = new BlockWorld(world(), resources, false);
        new TilesetBuilder(world, new TileFiles(resources, out, u -> {})).build(world.regions(), 4);
        return glb(published(out));
    }

    @Test
    void liveMapAlwaysMatchesTheWorld() throws Exception {
        Path file = blocks.write(world().resolve("region"));
        Files.setLastModifiedTime(file, java.nio.file.attribute.FileTime.fromMillis(1_700_000_000_000L));
        assertEquals(1024, sync());
        try (LiveConverter a = converter(); LiveConverter b = converter(); var pool = Executors.newFixedThreadPool(2)) {
            var jobs = new ArrayList<Future<?>>();
            for (LiveConverter c : List.of(a, b)) jobs.add(pool.submit(() -> {
                while (c.convertNext()) ;
                return null;
            }));
            for (var j : jobs) j.get();
            assertEquals(expected(), glb(published(folder.resolve("live"))));

            // one new house near a tile corner
            Set<String> before = glb(published(folder.resolve("live")));
            house(250, 250, 50);
            blocks.write(world().resolve("region"));
            int sent = sync();
            assertTrue(sent >= 1 && sent <= 4, sent + " chunks sent");
            while (a.convertNext()) ;
            Set<String> after = glb(published(folder.resolve("live")));
            assertEquals(expected(), after);
            assertNotEquals(before, after);
            var replaced = new HashSet<>(before);
            replaced.removeAll(after);
            assertTrue(replaced.size() <= 13, replaced.size() + " tiles replaced"); // 4 + 4 + 4 + 1

            // replaced files stay for open browsers, then go
            for (String f : before) assertTrue(Files.exists(folder.resolve("live").resolve(f)));
            a.cleanUp(0);
            try (var files = Files.list(folder.resolve("live/tiles"))) {
                assertEquals(after, files.map(f -> "tiles/" + f.getFileName()).collect(Collectors.toSet()));
            }
            assertEquals(after, glb(published(folder.resolve("live"))));

            // moving the world converts it all again, at the new place
            database.putWorld(database.findServer(token), "my world", 1024, 0, 0);
            while (a.convertNext()) ;
            assertTrue(Collections.disjoint(after, published(folder.resolve("live"))));

            // a deleted region disappears from the map
            Files.delete(file);
            sync();
            while (a.convertNext()) ;
            assertEquals(Set.of(), published(folder.resolve("live")));
        }
    }

    @Test
    void refusesBadUploads() throws Exception {
        database.putWorld(database.findServer(token), "w", 0, 0, 0);
        byte[] empty = ChunkBatch.encode(List.of());
        byte[] junkChunk = ChunkBatch.encode(List.of(new ChunkBatch.Update(0, 0, "junk".getBytes(StandardCharsets.UTF_8))));
        assertEquals(204, post("w", token, empty));
        assertEquals(401, post("w", "wrong", empty));
        assertEquals(404, post("..%2F..", token, empty));
        assertEquals(400, post("w", token, "junk".getBytes(StandardCharsets.UTF_8)));
        assertEquals(400, post("w", token, junkChunk));
        String other = database.addServer("other");
        assertEquals(404, post("w", other, empty), "worlds of other servers are out of reach");
        assertTrue(database.revokeServer("team"));
        assertEquals(401, post("w", token, empty));
        try (var c = database.transaction(); var s = c.createStatement(); var r = s.executeQuery("select count(*) from dirty_tiles")) {
            r.next();
            assertEquals(0, r.getInt(1));
        }
        assertThrows(IllegalArgumentException.class, () -> new HttpUploader("http://map.example", token, new RateLimiter(0)));
    }

    private int post(String world, String token, byte[] body) throws Exception {
        try (var client = HttpClient.newHttpClient()) {
            return client.send(HttpRequest.newBuilder(URI.create(url + "/v1/worlds/" + world + "/chunks")).header("Authorization", "Bearer " + token)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(body)).build(), HttpResponse.BodyHandlers.ofString()).statusCode();
        }
    }
}
