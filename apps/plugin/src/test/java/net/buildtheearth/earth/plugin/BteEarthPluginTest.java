package net.buildtheearth.earth.plugin;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.logging.Logger;
import net.buildtheearth.earth.sync.*;
import org.bukkit.GameMode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

class BteEarthPluginTest {
    @TempDir
    Path folder;

    private final BlockingQueue<String> requests = new LinkedBlockingQueue<>();
    private volatile int answer = 204;
    private HttpServer map;

    @BeforeEach
    void setUp() throws Exception {
        map = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        map.createContext("/", e -> {
            int status = answer; // the test may change it at any moment
            boolean text = List.of("/v1/status", "/v1/warps")
                    .contains(e.getRequestURI().getPath());
            String chunks = text
                    ? " " + new String(e.getRequestBody().readAllBytes())
                    : e.getRequestMethod().equals("POST")
                            ? " " + ChunkBatch.decode(e.getRequestBody()).size()
                            : "";
            requests.add(status + " " + e.getRequestMethod() + " " + e.getRequestURI() + chunks);
            e.sendResponseHeaders(status, -1);
            e.close();
        });
        map.start();
    }

    @AfterEach
    void tearDown() {
        map.stop(0);
        if (MockBukkit.isMocked()) MockBukkit.unmock();
    }

    @Test
    void startsWithoutSettingsAndExplainsItself() {
        ServerMock server = MockBukkit.mock();
        var plugin = MockBukkit.load(BteEarthPlugin.class);
        server.getScheduler().performTicks(5);
        assertTrue(plugin.isEnabled());
        assertTrue(Files.exists(plugin.getDataFolder().toPath().resolve("config.yml")));
        var admin = server.addPlayer();
        admin.setOp(true);
        admin.performCommand("bteearth");
        assertEquals("BTE Earth is not syncing. See the server log.", admin.nextMessage());
    }

    @Test
    void showsPlayersLateAndOnlyIfTheyMayBeSeen() throws Exception {
        ServerMock server = MockBukkit.mock();
        var plugin = MockBukkit.load(BteEarthPlugin.class);
        var world = server.addSimpleWorld("world");
        var lobby = server.addSimpleWorld("lobby");
        var uploader = new HttpUploader("http://127.0.0.1:" + map.getAddress().getPort(), "token", new RateLimiter(0));
        var reporter = new PlayerReporter(plugin, Set.of("world"), uploader, 10);
        reporter.start();
        var player = new PlayerMock(server, "Builder") {
            @Override
            public boolean isVisibleByDefault() {
                return true; // not in MockBukkit
            }
        };
        server.addPlayer(player);
        player.teleport(new org.bukkit.Location(world, 1.26, 70, -3));
        server.getScheduler().performTicks(50);
        assertTrue(player.nextMessage().contains("/bteearth hide"));

        long now = System.currentTimeMillis();
        assertEquals(0, reporter.due(now).size(), "too early");
        assertEquals(
                "[{\"name\":\"Builder\",\"skin\":\"\",\"world\":\"world\",\"x\":1.3,\"y\":70.0,\"z\":-3.0}]",
                reporter.due(now + 11_000).toString());

        List<Runnable> hiding = List.of(
                () -> reporter.setHidden(player, true),
                () -> player.setGameMode(GameMode.SPECTATOR),
                () -> player.setInvisible(true),
                () -> player.setMetadata("vanished", new org.bukkit.metadata.FixedMetadataValue(plugin, true)),
                () -> player.teleport(lobby.getSpawnLocation()));
        for (Runnable hide : hiding) {
            hide.run();
            server.getScheduler().performTicks(50);
            assertEquals(0, reporter.due(now + 60_000).size());
            reporter.setHidden(player, false);
            player.setGameMode(GameMode.CREATIVE);
            player.setInvisible(false);
            player.removeMetadata("vanished", plugin);
            player.teleport(world.getSpawnLocation());
            server.getScheduler().performTicks(50);
            assertEquals(1, reporter.due(now + 60_000).size());
        }
        player.disconnect();
        assertEquals(0, reporter.due(now + 60_000).size());
        assertNull(player.nextMessage(), "told only once");

        var invited = new PlayerMock(server, "Invited") {
            @Override
            public boolean isVisibleByDefault() {
                return true;
            }
        };
        invited.getPersistentDataContainer()
                .set(
                        new org.bukkit.NamespacedKey(plugin, "told"),
                        org.bukkit.persistence.PersistentDataType.BYTE,
                        (byte) 1);
        invited.getPersistentDataContainer()
                .set(
                        new org.bukkit.NamespacedKey(plugin, "invited"),
                        org.bukkit.persistence.PersistentDataType.BYTE,
                        (byte) 1);
        server.addPlayer(invited);
        invited.teleport(world.getSpawnLocation());
        server.getScheduler().performTicks(100);
        assertTrue(invited.nextMessage().contains("/bteearth hide"), "version 0.5 said something else");
        assertNull(invited.nextMessage(), "told only once");
        reporter.stop();
    }

    @Test
    void sendsWarpsWhenTheyChange() throws Exception {
        ServerMock server = MockBukkit.mock();
        var plugin = MockBukkit.load(BteEarthPlugin.class);
        var world = server.addSimpleWorld("world");
        var lobby = server.addSimpleWorld("lobby");
        List<WarpSource.Warp> warps = new ArrayList<>(List.of(
                new WarpSource.Warp("Station", "/warp Station", new org.bukkit.Location(world, 1.26, 70, -3)),
                new WarpSource.Warp("StaffRoom", "/warp StaffRoom", new org.bukkit.Location(world, 1, 70, -3)),
                new WarpSource.Warp("Lobby", "/warp Lobby", new org.bukkit.Location(lobby, 1, 70, -3))));
        WarpSource source = new WarpSource() {
            @Override
            public String id() {
                return "test";
            }

            @Override
            public List<Warp> warps() {
                return warps;
            }
        };
        answer = 503;
        var reporter = new WarpReporter(
                plugin,
                List.of(source),
                Set.of("world"),
                List.of("staffroom"),
                new HttpUploader("http://127.0.0.1:" + map.getAddress().getPort(), "token", new RateLimiter(0)));
        reporter.start();
        server.getScheduler().performTicks(110);
        String station =
                "POST /v1/warps [{\"name\":\"Station\",\"source\":\"test\",\"command\":\"/warp Station\",\"world\":\"world\",\"x\":1.3,\"y\":70.0,\"z\":-3.0}]";
        assertEquals("503 " + station, requests.poll(5, TimeUnit.SECONDS));
        answer = 204;
        server.getScheduler().performTicks(1200);
        assertEquals("204 " + station, requests.poll(5, TimeUnit.SECONDS), "tried again");
        server.getScheduler().performTicks(1200);
        assertNull(requests.poll(500, TimeUnit.MILLISECONDS), "nothing changed");
        warps.clear();
        server.getScheduler().performTicks(1200);
        assertEquals("204 POST /v1/warps []", requests.poll(5, TimeUnit.SECONDS));
        reporter.stop();
    }

    @Test
    void syncsAndRecoversFromAnOutage() throws Exception {
        Path regions = Files.createDirectories(folder.resolve("world/region"));
        byte[][] packed = new byte[1024][];
        int[] timestamps = new int[1024];
        packed[0] = RegionFile.pack(Nbt.write(Map.of(
                "DataVersion",
                4556,
                "xPos",
                0,
                "zPos",
                0,
                "yPos",
                0,
                "Status",
                "minecraft:full",
                "sections",
                List.of(Map.of(
                        "Y",
                        (byte) 0,
                        "block_states",
                        Map.of("palette", List.of(Map.of("Name", "minecraft:stone"))))))));
        timestamps[0] = 1000;
        RegionFile.write(regions.resolve("r.0.0.mca"), packed, timestamps);

        answer = 503;
        var uploader = new HttpUploader("http://127.0.0.1:" + map.getAddress().getPort(), "token", new RateLimiter(0));
        var thread = new SyncThread(
                List.of(new SyncThread.Source("my world", regions, 1, 2, 3)),
                uploader,
                new ChunkStripper(n -> true),
                new RateLimiter(0),
                folder.resolve("state"),
                10,
                Logger.getAnonymousLogger(),
                "1",
                "2");
        thread.start();
        assertEquals("503 PUT /v1/worlds/my%20world?x=1&y=2&z=3", requests.poll(5, TimeUnit.SECONDS));
        assertTrue(requests.poll(5, TimeUnit.SECONDS).startsWith("503 POST /v1/status {"));
        Thread.sleep(300);
        assertTrue(thread.status().contains("Paused, retrying"), thread.status());
        answer = 204;
        assertEquals("204 PUT /v1/worlds/my%20world?x=1&y=2&z=3", requests.poll(15, TimeUnit.SECONDS));
        assertEquals("204 POST /v1/worlds/my%20world/chunks?live=false 1", requests.poll(5, TimeUnit.SECONDS));
        assertEquals(
                "204 POST /v1/status {\"plugin\":\"1\",\"game\":\"2\",\"problem\":\"\",\"worlds\":[{\"name\":\"my world\",\"waiting\":0,\"unreadable\":0}]}",
                requests.poll(5, TimeUnit.SECONDS));
        Thread.sleep(300);
        assertTrue(thread.status().contains("my world: up to date"), thread.status());
        thread.shutDown();
        assertFalse(thread.isAlive());
    }
}
