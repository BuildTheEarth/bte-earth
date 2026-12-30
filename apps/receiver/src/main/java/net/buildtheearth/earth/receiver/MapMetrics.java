package net.buildtheearth.earth.receiver;

import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import net.buildtheearth.earth.store.Database;
import net.buildtheearth.earth.store.Metrics;

/** What the database and the data folders say about the map: the queue, the converter, the servers and their worlds. */
final class MapMetrics {
    /** The converter tries a tile this often, see LiveConverter. */
    private static final int MAX_ATTEMPTS = 8;
    /** Counting every tile takes a second on a very large map, so that is not done for every call. */
    private static final long COUNT_SECONDS = 300;
    /** One tile covers 128 by 128 blocks of about a metre. */
    private static final double TILE_KM2 = 0.128 * 0.128;

    private record World(String server, String name, long tiles) {}

    private final Database database;
    private final Map<String, Path> folders = new TreeMap<>();
    private final Map<String, Long> sizes = new ConcurrentHashMap<>();
    private List<World> built = List.of();
    private long mapTiles, databaseBytes, counted;
    private Metrics metrics;

    MapMetrics(Database database, Map<String, String> settings) {
        this.database = database;
        for (String name : List.of("ARCHIVE_DIR", "TILES_DIR", "WORK_DIR"))
            if (settings.containsKey(name))
                folders.put(name.substring(0, name.length() - 4).toLowerCase(Locale.ROOT), Path.of(settings.get(name)));
    }

    void addTo(Metrics metrics) {
        this.metrics = metrics;
        metrics.gauge("bteearth_database_up", "1 if the database answers")
                .gauge(
                        "bteearth_tiles_waiting",
                        "Changed full-detail tiles that wait for the converter; live ones are edits by players, the others a first upload or a new conversion")
                .gauge("bteearth_tiles_failed", "Tiles that the converter gave up on")
                .gauge("bteearth_live_wait_seconds", "How long the oldest edit by a player waits for the converter")
                .gauge("bteearth_converter_last_seen_timestamp_seconds", "When the converter last said that it runs")
                .gauge("bteearth_converter_problem", "1 if the converter runs but cannot work")
                .gauge("bteearth_server_last_seen_timestamp_seconds", "When a Minecraft server last used its token")
                .gauge("bteearth_server_problem", "1 if a plugin says that it cannot sync")
                .gauge("bteearth_server_info", "Versions of the plugin and Minecraft on a server")
                .gauge(
                        "bteearth_world_regions_waiting",
                        "Region files that a plugin still has to send for the first time")
                .gauge("bteearth_world_chunks_unreadable", "Chunks that a plugin cannot read")
                .gauge("bteearth_world_area_km2", "Size of what a world sent")
                .gauge("bteearth_map_tiles", "Tiles on the map, all levels together")
                .gauge("bteearth_database_bytes", "Size of the database")
                .gauge("bteearth_folder_bytes", "Size of the data folders, measured about once an hour")
                .source(this::write)
                .source(page -> sizes.forEach((name, size) -> page.add("bteearth_folder_bytes", size, "folder", name)));
    }

    private void write(Metrics.Page page) throws SQLException {
        try (Connection c = database.transaction();
                Statement s = c.createStatement()) {
            s.setQueryTimeout(8); // Prometheus stops waiting after 10 seconds
            try (ResultSet r = s.executeQuery("select count(*) filter (where live and attempts < " + MAX_ATTEMPTS
                    + "), count(*) filter (where not live and attempts < " + MAX_ATTEMPTS + "), "
                    + "count(*) filter (where attempts >= " + MAX_ATTEMPTS
                    + "), greatest(0, extract(epoch from now() - min(ready_at) filter (where live and attempts < "
                    + MAX_ATTEMPTS + "))) from dirty_tiles")) {
                r.next();
                page.add("bteearth_tiles_waiting", r.getLong(1), "live", "true");
                page.add("bteearth_tiles_waiting", r.getLong(2), "live", "false");
                page.add("bteearth_tiles_failed", r.getLong(3));
                page.add("bteearth_live_wait_seconds", r.getDouble(4)); // null, when nothing waits, becomes 0
            }
            try (ResultSet r =
                    s.executeQuery("select extract(epoch from seen), problem from services where name = 'converter'")) {
                if (r.next()) {
                    page.add("bteearth_converter_last_seen_timestamp_seconds", r.getDouble(1));
                    page.add("bteearth_converter_problem", r.getString(2).isEmpty() ? 0 : 1);
                }
            }
            try (ResultSet r = s.executeQuery(
                    "select name, extract(epoch from last_seen), report from servers where not revoked order by name")) {
                while (r.next()) server(page, r.getString(1), r.getDouble(2), r.getString(3));
            }
            if (counted == 0 || System.nanoTime() - counted > TimeUnit.SECONDS.toNanos(COUNT_SECONDS)) count(s);
            for (World w : built)
                page.add("bteearth_world_area_km2", w.tiles * TILE_KM2, "server", w.server, "world", w.name);
            page.add("bteearth_map_tiles", mapTiles);
            page.add("bteearth_database_bytes", databaseBytes);
            page.add("bteearth_database_up", 1);
        } catch (SQLException e) {
            page.add("bteearth_database_up", 0);
            throw e;
        }
    }

    private void server(Metrics.Page page, String name, double seen, String json) {
        // so that the first upload after a restart is seen as a change
        metrics.add("bteearth_upload_bytes_total", 0, "server", name);
        for (String live : List.of("false", "true"))
            metrics.add("bteearth_upload_chunks_total", 0, "server", name, "live", live);
        if (seen > 0) page.add("bteearth_server_last_seen_timestamp_seconds", seen, "server", name);
        if (json == null) return;
        ServerReport report;
        try {
            report = ServerReport.parse(json);
        } catch (IOException e) {
            return; // written by a newer version of the upload service
        }
        page.add("bteearth_server_info", 1, "server", name, "plugin", report.plugin(), "game", report.game());
        page.add("bteearth_server_problem", report.problem().isEmpty() ? 0 : 1, "server", name);
        Set<String> worlds = new HashSet<>(); // Prometheus refuses an answer that has a series twice
        for (var w : report.worlds())
            if (worlds.add(w.name())) {
                page.add("bteearth_world_regions_waiting", w.waiting(), "server", name, "world", w.name());
                page.add("bteearth_world_chunks_unreadable", w.unreadable(), "server", name, "world", w.name());
            }
    }

    private void count(Statement s) throws SQLException {
        List<World> found = new ArrayList<>();
        try (ResultSet r = s.executeQuery(
                "select v.name, w.name, t.n from (select world_id, count(*) n from source_tiles group by world_id) t join worlds w on w.id = t.world_id join servers v on v.id = w.server_id")) {
            while (r.next()) found.add(new World(r.getString(1), r.getString(2), r.getLong(3)));
        }
        try (ResultSet r =
                s.executeQuery("select (select count(*) from tiles), pg_database_size(current_database())")) {
            r.next();
            mapTiles = r.getLong(1);
            databaseBytes = r.getLong(2);
        }
        built = found;
        counted = System.nanoTime();
    }

    /** Keeps measuring the data folders. They can hold very many files, so it rests twenty times as long as it works. */
    void measureFolders() {
        Thread.ofPlatform().daemon().name("folder sizes").start(() -> {
            try {
                while (true) {
                    long start = System.nanoTime();
                    for (var f : folders.entrySet()) {
                        try {
                            sizes.put(f.getKey(), size(f.getValue()));
                        } catch (IOException e) {
                            sizes.remove(f.getKey());
                            System.err.println("The size of " + f.getValue() + " is unknown: " + e);
                        }
                    }
                    Thread.sleep(Math.max(
                            TimeUnit.HOURS.toMillis(1), 20 * TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)));
                }
            } catch (InterruptedException e) {
                // the program stops
            }
        });
    }

    static long size(Path folder) throws IOException {
        if (!Files.exists(folder)) return 0;
        long[] sum = {0};
        Files.walkFileTree(folder, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes info) {
                sum[0] += info.size();
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFileFailed(Path file, IOException e) throws IOException {
                if (e instanceof NoSuchFileException) return FileVisitResult.CONTINUE; // replaced meanwhile
                throw e;
            }
        });
        return sum[0];
    }
}
