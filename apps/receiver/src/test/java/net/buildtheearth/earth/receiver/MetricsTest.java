package net.buildtheearth.earth.receiver;

import static org.junit.jupiter.api.Assertions.*;

import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import java.sql.DriverManager;
import java.util.*;
import net.buildtheearth.earth.store.*;
import net.buildtheearth.earth.sync.ChunkBatch;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;

/** Uses a schema of its own in the test database. */
@EnabledIfEnvironmentVariable(named = "TEST_DATABASE_URL", matches = ".+")
class MetricsTest {
    @TempDir
    Path folder;

    private final HttpClient http = HttpClient.newHttpClient();

    private String send(String url, String method, String token, byte[] body) throws Exception {
        var r = http.send(
                HttpRequest.newBuilder(URI.create(url))
                        .header("Authorization", "Bearer " + token)
                        .method(method, HttpRequest.BodyPublishers.ofByteArray(body))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        return r.statusCode() + " " + r.body();
    }

    @Test
    void showsQueueServersAndUploads() throws Exception {
        String address = System.getenv("TEST_DATABASE_URL");
        try (var c = DriverManager.getConnection(address);
                var s = c.createStatement()) {
            s.execute("drop schema if exists metrics_test cascade; create schema metrics_test");
        }
        Database database = new Database(address + (address.contains("?") ? "&" : "?") + "currentSchema=metrics_test");
        Files.write(folder.resolve("file"), new byte[1234]);
        assertEquals(1234, MapMetrics.size(folder));
        assertEquals(0, MapMetrics.size(folder.resolve("missing")));

        try (ReceiverServer receiver =
                new ReceiverServer(new InetSocketAddress("127.0.0.1", 0), database, new Archive(folder))) {
            new MapMetrics(database, Map.of()).addTo(receiver.metrics);
            var page = receiver.metrics.serve(new InetSocketAddress("127.0.0.1", 0));
            String url = "http://127.0.0.1:" + receiver.port(),
                    metrics = "http://127.0.0.1:" + page.getLocalPort() + "/metrics",
                    token = database.addServer("Team \"One\"");

            String empty = send(metrics, "GET", "", new byte[0]);
            assertTrue(empty.contains("\nbteearth_live_wait_seconds 0\n"), empty);
            assertTrue(empty.contains("\nbteearth_uploads_total 0\n"), empty);

            assertTrue(send(url + "/v1/worlds/world", "PUT", token, new byte[0]).startsWith("204"));
            // a removed chunk in the middle of a tile
            assertTrue(send(
                            url + "/v1/worlds/world/chunks?live=true",
                            "POST",
                            token,
                            ChunkBatch.encode(List.of(new ChunkBatch.Update(3, 3, null))))
                    .startsWith("204"));
            assertTrue(send(url + "/v1/worlds/world/chunks", "POST", "wrong", new byte[0])
                    .startsWith("401"));
            assertTrue(send(
                            url + "/v1/status",
                            "POST",
                            token,
                            "{\"plugin\":\"0.4.0\",\"game\":\"1.21.8\",\"problem\":\"\",\"worlds\":[{\"name\":\"world\",\"waiting\":7,\"unreadable\":0},{\"name\":\"world\",\"waiting\":7,\"unreadable\":0}]}"
                                    .getBytes())
                    .startsWith("204"));
            database.beat("converter", "stuck");

            List<String> lines = send(metrics, "GET", "", new byte[0]).lines().toList();
            for (String line : List.of(
                    "bteearth_database_up 1",
                    "bteearth_converter_problem 1",
                    "bteearth_tiles_failed 0",
                    "bteearth_uploads_total 1",
                    "bteearth_uploads_running 0",
                    "bteearth_upload_chunks_total{server=\"Team \\\"One\\\"\",live=\"true\"} 1",
                    "bteearth_receiver_requests_total{kind=\"chunks\",status=\"204\"} 1",
                    "bteearth_receiver_requests_total{kind=\"chunks\",status=\"401\"} 1",
                    "bteearth_server_info{server=\"Team \\\"One\\\"\",plugin=\"0.4.0\",game=\"1.21.8\"} 1",
                    "bteearth_world_regions_waiting{server=\"Team \\\"One\\\"\",world=\"world\"} 7"))
                assertTrue(lines.contains(line), line + " is not in\n" + String.join("\n", lines));
            var series = lines.stream()
                    .filter(l -> !l.startsWith("#"))
                    .map(l -> l.substring(0, l.lastIndexOf(' ')))
                    .toList();
            assertEquals(new HashSet<>(series).size(), series.size(), "a series is there twice");
            assertTrue(send(metrics.replace("/metrics", "/"), "GET", "", new byte[0])
                    .startsWith("404"));
            page.close();
        }
    }

    @Test
    void goesOnAfterStuckCallsAndMissingMemory() throws Exception {
        boolean[] full = {true};
        Metrics metrics = new Metrics().counter("test_total", "Test", false).source(page -> {
            if (full[0]) throw new OutOfMemoryError("test");
        });
        try (var page = metrics.serve(new InetSocketAddress("127.0.0.1", 0));
                Socket stuck = new Socket("127.0.0.1", page.getLocalPort())) {
            stuck.getOutputStream().write("GET /metrics HTTP/1.1\r\nHost: x\r\n".getBytes()); // and never the rest
            String url = "http://127.0.0.1:" + page.getLocalPort() + "/metrics";
            assertThrows(java.io.IOException.class, () -> send(url, "GET", "", new byte[0]));
            full[0] = false;
            assertTrue(send(url, "GET", "", new byte[0]).contains("\ntest_total 0\n"));
        }
    }
}
