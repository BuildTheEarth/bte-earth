package net.buildtheearth.earth.converter;

import java.io.IOException;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import net.buildtheearth.earth.store.Archive;
import net.buildtheearth.earth.store.Database;

/**
 * Usage: converter WORLD_FOLDER OUTPUT_FOLDER RESOURCE_PACK... [--region X,Z]
 *    or: converter serve RESOURCE_PACK..., with settings from DATABASE_URL, ARCHIVE_DIR, TILES_DIR and WORK_DIR
 */
public final class Main {
    public static void main(String[] args) throws Exception {
        if (args.length > 1 && args[0].equals("serve")) {
            serve(Arrays.stream(args).skip(1).map(Path::of).toList());
            return;
        }
        List<Path> paths = new ArrayList<>();
        String region = null;
        for (int i = 0; i < args.length; i++) {
            if (args[i].equals("--region")) region = args[++i];
            else paths.add(Path.of(args[i]));
        }
        if (paths.size() < 3) {
            System.err.println("Usage: converter WORLD_FOLDER OUTPUT_FOLDER RESOURCE_PACK... [--region X,Z]");
            System.exit(2);
        }
        Resources resources = new Resources(paths.subList(2, paths.size()));
        BlockWorld world = new BlockWorld(paths.get(0), resources, false);
        String only = region;
        var regions = world.regions().stream()
                .filter(r -> only == null || only.equals(r.getX() + "," + r.getY()))
                .toList();
        int threads = Runtime.getRuntime().availableProcessors();
        long start = System.nanoTime();
        TileFiles files = new TileFiles(resources, paths.get(1), uri -> {});
        new TilesetBuilder(world, files).build(regions, threads);
        double seconds = (System.nanoTime() - start) / 1e9, km2 = regions.size() * 0.512 * 0.512;

        System.out.printf(
                "%d regions (%.2f million blocks of ground) in %.1f s on %d threads%n",
                regions.size(), km2, seconds, threads);
        System.out.println("level  tiles      quads      MB  MB/km2  ms/tile");
        long bytes = 0;
        for (int i = 0; i < TileFiles.LEVELS; i++) {
            var s = files.stats[i];
            long tiles = Math.max(1, s.tiles.sum());
            bytes += s.bytes.sum();
            System.out.printf(
                    "%5d %6d %10d %7.2f %7.2f %8.0f%n",
                    i,
                    s.tiles.sum(),
                    s.quads.sum(),
                    s.bytes.sum() / 1e6,
                    s.bytes.sum() / 1e6 / km2,
                    s.nanos.sum() / 1e6 / tiles);
        }
        System.out.printf(
                "total %.2f MB, %.2f MB/km2, %.1f core-seconds/km2%n",
                bytes / 1e6, bytes / 1e6 / km2, seconds * threads / km2);
        System.exit(0); // BlueMap keeps background threads alive
    }

    private static void serve(List<Path> packs) throws Exception {
        Database database = new Database(setting("DATABASE_URL"));
        int threads = Integer.parseInt(System.getenv()
                .getOrDefault("THREADS", "" + Runtime.getRuntime().availableProcessors()));
        try (LiveConverter converter = new LiveConverter(
                database,
                new Archive(Path.of(setting("ARCHIVE_DIR"))),
                new Resources(packs),
                Path.of(setting("TILES_DIR")),
                Path.of(setting("WORK_DIR")),
                threads)) {
            converter.metrics.serve(System.getenv());
            System.out.println("Waiting for changed chunks");
            AtomicReference<String> problem = new AtomicReference<>("");
            Thread loop = Thread.currentThread();
            var heart = Executors.newSingleThreadScheduledExecutor(
                    Thread.ofPlatform().daemon().name("heartbeat").factory());
            heart.scheduleWithFixedDelay(
                    () -> {
                        try {
                            if (loop.isAlive()) database.beat("converter", problem.get());
                        } catch (Throwable e) {
                            // Anything thrown here would stop the heartbeat for good, also when memory is short for a
                            // moment.
                            // The monitor notices a database that is down by itself.
                        }
                    },
                    0,
                    30,
                    TimeUnit.SECONDS);
            while (true) {
                boolean busy = false;
                try {
                    busy = converter.convertNext();
                    if (!busy) converter.cleanUp();
                    problem.set("");
                } catch (SQLException | IOException e) {
                    System.err.println("Paused, retrying: " + e); // database or disk trouble, not a bad tile
                    problem.set(e.toString());
                    Thread.sleep(10_000);
                }
                if (!busy) Thread.sleep(2000);
            }
        }
    }

    private static String setting(String name) {
        return Objects.requireNonNull(System.getenv(name), name + " is not set");
    }
}
