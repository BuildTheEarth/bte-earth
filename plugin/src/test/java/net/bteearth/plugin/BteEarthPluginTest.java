package net.bteearth.plugin;

import com.sun.net.httpserver.HttpServer;
import net.bteearth.sync.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

import java.net.InetSocketAddress;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.logging.Logger;

import static org.junit.jupiter.api.Assertions.*;

class BteEarthPluginTest {
    @TempDir Path folder;
    private final BlockingQueue<String> requests = new LinkedBlockingQueue<>();
    private volatile int answer = 204;
    private HttpServer map;

    @BeforeEach
    void setUp() throws Exception {
        map = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        map.createContext("/", e -> {
            String chunks = e.getRequestMethod().equals("POST") ? " " + ChunkBatch.decode(e.getRequestBody()).size() : "";
            requests.add(answer + " " + e.getRequestMethod() + " " + e.getRequestURI() + chunks);
            e.sendResponseHeaders(answer, -1);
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
    void syncsAndRecoversFromAnOutage() throws Exception {
        Path regions = Files.createDirectories(folder.resolve("world/region"));
        byte[][] packed = new byte[1024][];
        int[] timestamps = new int[1024];
        packed[0] = RegionFile.pack(Nbt.write(Map.of("DataVersion", 4556, "xPos", 0, "zPos", 0, "yPos", 0, "Status", "minecraft:full",
                "sections", List.of(Map.of("Y", (byte) 0, "block_states", Map.of("palette", List.of(Map.of("Name", "minecraft:stone"))))))));
        timestamps[0] = 1000;
        RegionFile.write(regions.resolve("r.0.0.mca"), packed, timestamps);

        answer = 503;
        var uploader = new HttpUploader("http://127.0.0.1:" + map.getAddress().getPort(), "token", new RateLimiter(0));
        var thread = new SyncThread(List.of(new SyncThread.Source("my world", regions, 1, 2, 3)), uploader, new ChunkStripper(n -> true),
                new RateLimiter(0), folder.resolve("state"), 10, Logger.getAnonymousLogger());
        thread.start();
        assertEquals("503 PUT /v1/worlds/my%20world?x=1&y=2&z=3", requests.poll(5, TimeUnit.SECONDS));
        Thread.sleep(300);
        assertTrue(thread.status().contains("Paused, retrying"), thread.status());
        answer = 204;
        assertEquals("204 PUT /v1/worlds/my%20world?x=1&y=2&z=3", requests.poll(15, TimeUnit.SECONDS));
        assertEquals("204 POST /v1/worlds/my%20world/chunks?live=false 1", requests.poll(5, TimeUnit.SECONDS));
        Thread.sleep(300);
        assertTrue(thread.status().contains("my world: up to date"), thread.status());
        thread.shutDown();
        assertFalse(thread.isAlive());
    }
}
