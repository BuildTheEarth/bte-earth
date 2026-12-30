package net.buildtheearth.earth.receiver;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.*;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.time.*;
import java.util.*;
import net.buildtheearth.earth.store.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;

/** Breaks one service after the other and reads what the monitor tells Discord. Uses a schema of its own in the test database. */
@EnabledIfEnvironmentVariable(named = "TEST_DATABASE_URL", matches = ".+")
class MonitorTest {
    @TempDir
    Path folder;

    private final HttpClient http = HttpClient.newHttpClient();
    private final List<JsonObject> messages = Collections.synchronizedList(new ArrayList<>());
    private volatile String websiteProblems = "";
    private volatile int discordAnswer = 204;
    private Database database;
    private ReceiverServer receiver;
    private HttpServer outside;
    private String token;
    private Map<String, String> settings;
    private Instant now = Instant.now();

    @BeforeEach
    void setUp() throws Exception {
        String address = System.getenv("TEST_DATABASE_URL");
        try (var c = DriverManager.getConnection(address);
                var s = c.createStatement()) {
            s.execute("drop schema if exists monitor_test cascade; create schema monitor_test");
        }
        database = new Database(address + (address.contains("?") ? "&" : "?") + "currentSchema=monitor_test");
        receiver = new ReceiverServer(new InetSocketAddress("127.0.0.1", 0), database, new Archive(folder));
        token = database.addServer("Team *One*");
        database.beat("converter", "");
        outside = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        outside.createContext("/", e -> {
            try (e) {
                if (e.getRequestURI().getPath().equals("/discord")) {
                    String body = new String(e.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                    if (discordAnswer == 204)
                        messages.add(JsonParser.parseString(body).getAsJsonObject());
                    e.sendResponseHeaders(discordAnswer, -1);
                } else {
                    byte[] body = ("{\"problems\":[" + websiteProblems + "]}").getBytes(StandardCharsets.UTF_8);
                    e.sendResponseHeaders(200, body.length);
                    e.getResponseBody().write(body);
                }
            }
        });
        outside.start();
        String url = "http://127.0.0.1:" + outside.getAddress().getPort();
        settings = Map.of(
                "RECEIVER_URL",
                "http://127.0.0.1:" + receiver.port(),
                "FRONTEND_URL",
                url,
                "DISCORD_WEBHOOK",
                url + "/discord",
                "ARCHIVE_DIR",
                folder.toString());
    }

    @AfterEach
    void tearDown() {
        receiver.close();
        outside.stop(0);
    }

    private void sql(String text) throws Exception {
        try (var c = database.transaction();
                var s = c.createStatement()) {
            s.execute(text);
            c.commit();
        }
    }

    /** @return what Discord got during this many rounds */
    private String rounds(Monitor m, int n) throws Exception {
        messages.clear();
        for (int i = 0; i < n; i++) m.round(now = now.plusSeconds(60));
        return String.join(
                "\n", messages.stream().map(o -> o.get("content").getAsString()).toList());
    }

    private int status(String body) throws Exception {
        return http.send(
                        HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + receiver.port() + "/v1/status"))
                                .header("Authorization", "Bearer " + token)
                                .POST(HttpRequest.BodyPublishers.ofString(body))
                                .build(),
                        HttpResponse.BodyHandlers.discarding())
                .statusCode();
    }

    private static String report(String problem, int unreadable) {
        return "{\"plugin\":\"0.4.0\",\"game\":\"1.21.8\",\"problem\":\"" + problem
                + "\",\"worlds\":[{\"name\":\"earth\",\"waiting\":12,\"unreadable\":" + unreadable + "}]}";
    }

    @Test
    void tellsOnceWhenSomethingBreaksAndOnceWhenItWorksAgain() throws Exception {
        Monitor m = new Monitor(database, settings);
        assertEquals("", rounds(m, 3));

        sql("update services set seen = now() - interval '4 minutes'");
        assertEquals("", rounds(m, 1), "one bad round may be a hiccup");
        assertTrue(rounds(m, 1).contains("🔴 The converter has stopped"));
        assertEquals("", rounds(m, 5));
        assertEquals("", rounds(new Monitor(database, settings), 3), "a restart does not repeat it");
        now = now.plus(Duration.ofHours(25));
        assertTrue(rounds(m, 1).contains("Still not solved: The converter"));

        database.beat("converter", "");
        assertEquals("", rounds(m, 1));
        assertTrue(rounds(m, 1).startsWith("🟢 Solved after"));
        assertEquals("", rounds(m, 3));
    }

    @Test
    void watchesServersQueueAndWebsite() throws Exception {
        Monitor m = new Monitor(database, settings);
        assertEquals(204, status(report("", 0)));
        assertEquals("", rounds(m, 3));
        assertEquals(400, status("{}"));
        assertEquals(400, status("[1"));
        assertEquals(413, status(" ".repeat(70_000)));

        assertEquals(204, status(report("disk <b>broken</b>", 0)));
        String told = rounds(m, 2);
        assertTrue(told.contains("Team \\*One\\* cannot sync: disk \\<b\\>broken"), told);
        assertEquals(
                0,
                messages.getFirst()
                        .getAsJsonObject("allowed_mentions")
                        .getAsJsonArray("parse")
                        .size());
        String page = StatusPage.page(m.state, now);
        assertTrue(
                page.contains("1 problem")
                        && page.contains("first sync, 12 region files left")
                        && page.contains("disk &lt;b&gt;")
                        && !page.contains("<b>broken"),
                page);
        assertEquals(204, status(report("", 0)));
        assertTrue(rounds(m, 2).contains("🟢"));

        sql("update servers set last_seen = now() - interval '20 minutes'");
        assertTrue(rounds(m, 2).contains("silent for more than 15 minutes"));
        now = now.plus(Duration.ofHours(25));
        assertEquals("", rounds(m, 2), "a server that is switched off is announced once");
        assertEquals(204, status(report("", 0)));
        assertTrue(rounds(m, 2).contains("🟢"));

        sql("insert into worlds (server_id, name, offset_x, offset_y, offset_z) select id, 'w', 0, 0, 0 from servers");
        sql(
                "insert into dirty_tiles (world_id, x, z, change, live, ready_at) select id, 0, 0, 1, true, now() - interval '11 minutes' from worlds");
        assertTrue(rounds(m, 2).contains("New changes take more than 10 minutes"));
        sql("update dirty_tiles set attempts = 8, error = 'bad block'");
        told = rounds(m, 2);
        assertTrue(told.contains("🟢") && told.contains("1 map tiles cannot be converted: bad block"), told);
        sql("delete from dirty_tiles");
        rounds(m, 2);

        websiteProblems = "\"claims could not be refreshed for 25 hours\"";
        assertTrue(rounds(m, 2).contains("Website: claims could not be refreshed"));
        websiteProblems = "\"claims could not be refreshed for 26 hours\"";
        assertEquals("", rounds(m, 3), "a number that counts up is the same problem");
        outside.stop(0);
        m.round(now = now.plusSeconds(60));
        m.round(now = now.plusSeconds(60));
        assertTrue(m.state.alerts().containsKey("website"));
        assertEquals(2, m.state.alerts().size(), "what the website said before is unknown now, not solved");
    }

    @Test
    void noticesStoppedUploadsAndKeepsMessagesDiscordRefused() throws Exception {
        Monitor m = new Monitor(database, settings);
        rounds(m, 1);
        receiver.close();
        discordAnswer = 429;
        assertEquals("", rounds(m, 3));
        discordAnswer = 204;
        assertTrue(rounds(m, 1).contains("upload service does not answer"));
        assertEquals("", rounds(m, 2));
    }

    @Test
    void databaseOutageDoesNotSolveOtherProblems() throws Exception {
        sql("update services set seen = now() - interval '4 minutes'");
        Monitor m = new Monitor(database, settings);
        assertTrue(rounds(m, 2).contains("converter has stopped"));
        sql("alter schema monitor_test rename to monitor_test_away");
        try {
            String told = rounds(m, 3);
            assertTrue(told.contains("The database does not answer"), told);
            assertFalse(told.contains("🟢"), told);
        } finally {
            sql("drop schema if exists monitor_test cascade");
            sql("alter schema monitor_test_away rename to monitor_test");
        }
        String told = rounds(m, 2);
        assertTrue(told.contains("🟢") && !told.contains("🔴"), told);
    }

    @Test
    void statusPageNeedsThePassword() throws Exception {
        Monitor m = new Monitor(database, settings);
        rounds(m, 1);
        StatusPage page = new StatusPage(new InetSocketAddress("127.0.0.1", 0), "sécret:1", () -> m.state);
        try {
            URI uri = URI.create("http://127.0.0.1:" + page.port() + "/");
            assertEquals(
                    401,
                    http.send(HttpRequest.newBuilder(uri).build(), HttpResponse.BodyHandlers.ofString())
                            .statusCode());
            for (String login : List.of("a:wrong", "a:", "nothing"))
                assertEquals(
                        401,
                        http.send(login(uri, login), HttpResponse.BodyHandlers.ofString())
                                .statusCode());
            assertEquals(
                    401,
                    http.send(
                                    HttpRequest.newBuilder(uri)
                                            .header("Authorization", "Basic %%%")
                                            .build(),
                                    HttpResponse.BodyHandlers.ofString())
                            .statusCode());
            var r = http.send(login(uri, "staff:sécret:1"), HttpResponse.BodyHandlers.ofString());
            assertEquals(200, r.statusCode());
            assertTrue(r.body().contains("Everything works") && r.body().contains("Team *One*"));
        } finally {
            page.close();
        }
    }

    private static HttpRequest login(URI uri, String login) {
        return HttpRequest.newBuilder(uri)
                .header(
                        "Authorization",
                        "Basic " + Base64.getEncoder().encodeToString(login.getBytes(StandardCharsets.UTF_8)))
                .build();
    }
}
