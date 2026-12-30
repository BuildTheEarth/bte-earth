package net.buildtheearth.earth.receiver;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;
import net.buildtheearth.earth.store.Archive;
import net.buildtheearth.earth.store.Database;
import net.buildtheearth.earth.store.Metrics;
import net.buildtheearth.earth.sync.ChunkBatch;
import net.buildtheearth.earth.sync.ChunkStripper;

/**
 * Receives chunks from the plugins.
 * PUT /v1/worlds/NAME?x=&y=&z= announces a world, POST /v1/worlds/NAME/chunks?live= adds a ChunkBatch.
 * POST /v1/players replaces the players of a server, GET /v1/players lists everyone for the web server.
 * POST /v1/warps replaces the warps of a server, GET /v1/warps lists all of them for the web server.
 * POST /v1/status says how a plugin is doing.
 * A 2xx answer means the chunks are stored and queued. Run it behind a proxy that adds HTTPS.
 */
public final class ReceiverServer implements AutoCloseable {
    private static final Pattern PATH = Pattern.compile("/v1/worlds/([^/]{1,300})(/chunks)?");
    private static final int MAX_BODY = 64 << 20,
            MAX_PLAYERS_BODY = 1 << 20,
            MAX_WARPS_BODY = 4 << 20,
            MAX_STATUS_BODY = 1 << 16,
            MAX_OFFSET = 60_000_000,
            MAX_UPLOADS = 4;

    private final Database database;
    private final Archive archive;
    private final Players players = new Players();
    private final HttpServer http;
    private final ExecutorService threads = Executors.newVirtualThreadPerTaskExecutor();
    /** Unpacked batches are large, so only a few are handled at once. */
    private final Semaphore uploads = new Semaphore(MAX_UPLOADS, true);

    private final ChunkStripper check = new ChunkStripper(name -> false);
    private final Map<Integer, String> names = new ConcurrentHashMap<>();
    final Metrics metrics = new Metrics()
            .counter(
                    "bteearth_receiver_requests_total",
                    "Requests from plugins and the web server, by what they are for",
                    true)
            .counter("bteearth_upload_bytes_total", "Compressed size of the chunks that arrived", true)
            .counter(
                    "bteearth_upload_chunks_total",
                    "Chunks that arrived; live ones are edits by players, the others a first upload",
                    true)
            .counter("bteearth_uploads_total", "Uploads that were stored", false)
            .counter(
                    "bteearth_upload_seconds_total", "Time spent on those uploads, including waiting for a turn", false)
            .gauge("bteearth_uploads_running", "Uploads being handled now, at most 4")
            .gauge("bteearth_players", "Players that a server shows on the map");

    private static final class Refused extends Exception {
        final int status;

        Refused(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    public ReceiverServer(InetSocketAddress address, Database database, Archive archive) throws IOException {
        this.database = database;
        this.archive = archive;
        metrics.source(page -> {
            page.add("bteearth_uploads_running", MAX_UPLOADS - uploads.availablePermits());
            for (var p : players.count(System.currentTimeMillis()).entrySet())
                page.add("bteearth_players", p.getValue(), "server", name(p.getKey()));
        });
        this.http = HttpServer.create(address, 1024);
        http.createContext("/", this::handle);
        http.setExecutor(threads);
        http.start();
    }

    public int port() {
        return http.getAddress().getPort();
    }

    private void handle(HttpExchange e) throws IOException {
        int status = 204;
        String answer = "";
        try {
            if (e.getRequestURI().getPath().equals("/health")) status = 200;
            else if (e.getRequestURI().getPath().equals("/v1/players")
                    && e.getRequestMethod().equals("GET")) {
                status = 200;
                answer = players.list(System.currentTimeMillis());
                e.getResponseHeaders().set("Content-Type", "application/json");
            } else if (e.getRequestURI().getPath().equals("/v1/warps")
                    && e.getRequestMethod().equals("GET")) {
                status = 200;
                answer = Warps.list(database);
                e.getResponseHeaders().set("Content-Type", "application/json");
            } else route(e);
        } catch (Refused r) {
            status = r.status;
            answer = r.getMessage();
        } catch (Exception x) {
            System.err.println(e.getRequestMethod() + " " + e.getRequestURI() + " failed");
            x.printStackTrace();
            status = 500;
            answer = "Internal error, try again later";
        }
        metrics.add(
                "bteearth_receiver_requests_total",
                1,
                "kind",
                kind(e.getRequestURI().getRawPath()),
                "status",
                "" + status);
        byte[] body = answer.getBytes(StandardCharsets.UTF_8);
        try (e) {
            e.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
            if (body.length > 0) e.getResponseBody().write(body);
        }
    }

    /** Only a few fixed words, whatever address strangers try. */
    private static String kind(String path) {
        return switch (path) {
            case "/health", "/v1/players", "/v1/warps", "/v1/status" -> path.substring(path.lastIndexOf('/') + 1);
            default -> {
                Matcher m = PATH.matcher(path);
                yield !m.matches() ? "other" : m.group(2) == null ? "world" : "chunks";
            }
        };
    }

    private String name(int server) throws SQLException {
        String name = names.get(server);
        if (name == null) names.put(server, name = database.serverName(server));
        return name;
    }

    private void route(HttpExchange e) throws Exception {
        boolean forPlayers = e.getRequestURI().getRawPath().equals("/v1/players");
        Matcher m = PATH.matcher(e.getRequestURI().getRawPath());
        boolean forStatus = e.getRequestURI().getRawPath().equals("/v1/status");
        boolean forWarps = e.getRequestURI().getRawPath().equals("/v1/warps");
        if (!forPlayers && !forWarps && !forStatus && !m.matches()) throw new Refused(404, "Not found");
        String authorization = Objects.requireNonNullElse(e.getRequestHeaders().getFirst("Authorization"), "");
        Integer server = authorization.startsWith("Bearer ") ? database.findServer(authorization.substring(7)) : null;
        if (server == null) throw new Refused(401, "Unknown token");
        if (forStatus) {
            if (!e.getRequestMethod().equals("POST")) throw new Refused(405, "Not allowed");
            byte[] body = e.getRequestBody().readNBytes(MAX_STATUS_BODY + 1);
            if (body.length > MAX_STATUS_BODY) throw new Refused(413, "Status is too long");
            try {
                database.setReport(
                        server,
                        ServerReport.parse(new String(body, StandardCharsets.UTF_8))
                                .toJson());
            } catch (IOException x) {
                throw new Refused(400, x.getMessage());
            }
            return;
        }
        if (forWarps) {
            if (!e.getRequestMethod().equals("POST")) throw new Refused(405, "Not allowed");
            byte[] body = e.getRequestBody().readNBytes(MAX_WARPS_BODY + 1);
            if (body.length > MAX_WARPS_BODY) throw new Refused(413, "Too many warps");
            try {
                database.setWarps(server, Warps.parse(new String(body, StandardCharsets.UTF_8)));
            } catch (IOException x) {
                throw new Refused(400, x.getMessage());
            }
            return;
        }
        if (forPlayers) {
            if (!e.getRequestMethod().equals("POST")) throw new Refused(405, "Not allowed");
            byte[] body = e.getRequestBody().readNBytes(MAX_PLAYERS_BODY + 1);
            if (body.length > MAX_PLAYERS_BODY) throw new Refused(413, "Too many players");
            try {
                players.replace(
                        server,
                        new String(body, StandardCharsets.UTF_8),
                        world -> database.findWorld(server, world),
                        System.currentTimeMillis());
            } catch (IOException x) {
                throw new Refused(400, x.getMessage());
            }
            return;
        }

        String name;
        Map<String, String> query = new HashMap<>();
        try {
            name = URLDecoder.decode(m.group(1), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException x) {
            throw new Refused(400, "Bad world name");
        }
        if (name.isBlank() || name.length() > 100 || name.chars().anyMatch(Character::isISOControl))
            throw new Refused(400, "Bad world name");
        if (e.getRequestURI().getRawQuery() != null)
            for (String p : e.getRequestURI().getRawQuery().split("&")) {
                String[] kv = p.split("=", 2);
                if (kv.length == 2) query.put(kv[0], kv[1]);
            }

        String action = e.getRequestMethod() + (m.group(2) == null ? "" : m.group(2));
        switch (action) {
            case "PUT" -> database.putWorld(server, name, offset(query, "x"), offset(query, "y"), offset(query, "z"));
            case "POST/chunks" -> receive(e, server, name, "true".equals(query.get("live")));
            default -> throw new Refused(405, "Not allowed");
        }
    }

    private static int offset(Map<String, String> query, String key) throws Refused {
        try {
            int v = Integer.parseInt(query.getOrDefault(key, "0"));
            if (Math.abs((long) v) <= MAX_OFFSET) return v;
        } catch (NumberFormatException ignored) {
            // refused below
        }
        throw new Refused(400, "Bad offset " + key);
    }

    private void receive(HttpExchange e, int server, String name, boolean live) throws Exception {
        Database.World world = database.findWorld(server, name);
        if (world == null) throw new Refused(404, "Unknown world, announce it first");
        long start = System.nanoTime(), size;
        uploads.acquire();
        try {
            List<ChunkBatch.Update> updates = new ArrayList<>();
            try {
                byte[] body = e.getRequestBody().readNBytes(MAX_BODY + 1);
                if (body.length > MAX_BODY) throw new Refused(413, "Batch is too large");
                size = body.length;
                for (var u : ChunkBatch.decode(new java.io.ByteArrayInputStream(body))) {
                    if (Math.abs((long) u.x()) > MAX_OFFSET / 16 || Math.abs((long) u.z()) > MAX_OFFSET / 16)
                        throw new IOException("Chunk is outside the world");
                    // Also makes sure that nothing but blocks and biomes is ever stored.
                    byte[] clean = u.nbt() == null ? null : check.strip(u.nbt(), u.x(), u.z());
                    if (u.nbt() != null && clean == null) throw new IOException("Chunk is not finished");
                    updates.add(new ChunkBatch.Update(u.x(), u.z(), clean));
                }
            } catch (IOException x) {
                throw new Refused(400, "Bad batch: " + x.getMessage());
            }
            try (Connection c = database.transaction()) {
                archive.store(c, world.id(), updates, live);
                c.commit();
            }
            metrics.add("bteearth_uploads_total", 1);
            metrics.add("bteearth_upload_seconds_total", (System.nanoTime() - start) / 1e9);
            metrics.add("bteearth_upload_bytes_total", size, "server", name(server));
            metrics.add("bteearth_upload_chunks_total", updates.size(), "server", name(server), "live", "" + live);
        } finally {
            uploads.release();
        }
    }

    @Override
    public void close() {
        http.stop(1);
        threads.close();
    }
}
