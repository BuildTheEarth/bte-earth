package net.buildtheearth.earth.converter;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import net.buildtheearth.earth.converter.TileFiles.*;
import net.buildtheearth.earth.projection.BteProjection;
import net.buildtheearth.earth.projection.OutOfBoundsException;
import net.buildtheearth.earth.store.Archive;
import net.buildtheearth.earth.store.Areas;
import net.buildtheearth.earth.store.Database;
import net.buildtheearth.earth.store.Metrics;

/**
 * Converts only what changed. One step handles some of the changed tiles of one cell and publishes it.
 * Several converters can share a database, an archive and an output folder; locks keep them on different tiles.
 */
final class LiveConverter implements AutoCloseable {
    private static final int TOP = TileFiles.LEVELS - 1;
    private static final int MAX_ATTEMPTS = 8;
    /** Most full-detail tiles in one step, so that new edits never wait long for a first sync. */
    private static final int STEP = 64;
    /** The same when there are no new edits: a cell is published less often, and its coarse tiles are made less often. */
    private static final int CATCH_UP_STEP = 256;

    private final Database database;
    private final Archive archive;
    private final Resources resources;
    /** Raise this when finished tiles look different, so that every map is converted again. 5: grass blocks have both layers of their sides. 6: water from afar. 7: blended colours from afar. */
    private static final String RENDERER_VERSION = "7";

    private final Path work;
    private final TileFiles files;
    private final ReplacedFiles replaced;
    private final Publisher publisher;
    private final ExecutorService pool;
    private final Map<Integer, BlockWorld> worlds = new HashMap<>();
    private Areas areas;
    final Metrics metrics = new Metrics()
            .counter("bteearth_converted_tiles_total", "Changed full-detail tiles that were converted", false)
            .counter(
                    "bteearth_conversion_steps_total",
                    "Steps of the converter, of up to " + CATCH_UP_STEP + " changed tiles each",
                    false)
            .counter("bteearth_conversion_seconds_total", "Time that those steps took", false)
            .counter("bteearth_conversion_failures_total", "Steps that failed", false);
    private long nextCleanUp = System.nanoTime();

    private record Change(Key key, long number) {}

    LiveConverter(Database database, Archive archive, Resources resources, Path tilesFolder, Path work, int threads)
            throws IOException, SQLException {
        this.database = database;
        this.archive = archive;
        this.resources = resources;
        this.work = work;
        this.replaced = new ReplacedFiles(database, tilesFolder);
        this.files = new TileFiles(resources, tilesFolder, replaced::keep);
        this.publisher = new Publisher(database, files);
        this.pool = Executors.newFixedThreadPool(threads);
        convertOldCells();
        convertOldMeshes();
        drawOldGroups();
        publisher.publishManifest(true); // in case the last run stopped just before this
    }

    /** @return false when nothing is waiting */
    boolean convertNext() throws SQLException, IOException, InterruptedException {
        try (Connection c = database.transaction()) {
            Key top = null;
            int worldId = 0;
            Set<String> tried = new HashSet<>();
            try (var s = c.prepareStatement(
                    "select world_id, x, z from dirty_tiles where ready_at <= now() and attempts < ? order by live desc, ready_at limit 2000")) {
                Database.set(s, MAX_ATTEMPTS);
                try (ResultSet r = s.executeQuery()) {
                    while (top == null && r.next()) {
                        Key k = new Key(TOP, r.getInt(2) >> TOP, r.getInt(3) >> TOP);
                        String name = "tile:" + r.getInt(1) + ":" + k.x() + ":" + k.z();
                        if (!tried.add(name) || !Database.tryLock(c, name)) continue;
                        top = k;
                        worldId = r.getInt(1);
                    }
                }
            }
            if (top == null) return false;

            // Read again now that the tile is ours: another converter may have just finished it.
            List<Change> changes = new ArrayList<>();
            try (var s = c.prepareStatement(
                    "select x, z, change, live, attempts from dirty_tiles where world_id = ? and x between ? and ? and z between ? and ? and ready_at <= now() and attempts < ? "
                            + "order by live desc, attempts > 0, x >> 3, z >> 3 limit " + CATCH_UP_STEP)) {
                Database.set(
                        s,
                        worldId,
                        top.x() << TOP,
                        (top.x() + 1 << TOP) - 1,
                        top.z() << TOP,
                        (top.z() + 1 << TOP) - 1,
                        MAX_ATTEMPTS);
                try (ResultSet r = s.executeQuery()) {
                    int most = CATCH_UP_STEP;
                    while (changes.size() < most && r.next()) {
                        boolean live = r.getBoolean(4), failed = r.getInt(5) > 0;
                        if (failed && !changes.isEmpty()) break;
                        if (failed) most = 1; // on its own, so that one bad tile does not hold back the ones around it
                        else if (live && changes.isEmpty()) most = STEP;
                        changes.add(new Change(new Key(0, r.getInt(1), r.getInt(2)), r.getLong(3)));
                    }
                }
            }
            if (changes.isEmpty()) return true;

            long start = System.nanoTime();
            Savepoint before = c.setSavepoint();
            try {
                convert(c, Database.findWorld(c, worldId), top, changes);
            } catch (ExecutionException e) {
                // A tile that cannot be converted must not hold up the others.
                c.rollback(before);
                fail(c, worldId, changes, e.getCause());
                c.commit();
                metrics.add("bteearth_conversion_failures_total", 1);
                return true;
            }
            c.commit();
            metrics.add("bteearth_converted_tiles_total", changes.size());
            metrics.add("bteearth_conversion_steps_total", 1);
            metrics.add("bteearth_conversion_seconds_total", (System.nanoTime() - start) / 1e9);
            System.out.printf(
                    Locale.ROOT,
                    "World %d: %d changed tiles near block %d, %d in %.1f s%n",
                    worldId,
                    changes.size(),
                    changes.getFirst().key.x() * TileMesher.SIZE,
                    changes.getFirst().key.z() * TileMesher.SIZE,
                    (System.nanoTime() - start) / 1e9);
        }
        publisher.publishManifest(false);
        return true;
    }

    private void convert(Connection c, Database.World info, Key top, List<Change> changes)
            throws SQLException, IOException, InterruptedException, ExecutionException {
        BlockWorld world = worlds.get(info.id());
        if (world == null) worlds.put(info.id(), world = new BlockWorld(archive.world(info.id()), resources, true));
        world.world.invalidateChunkCache();
        BlockWorld source = world;
        Offset offset = new Offset(info.offsetX(), info.offsetY(), info.offsetZ());

        TileMesher.Hidden hidden = hidden(c, info);

        Map<Key, Tile> made = new ConcurrentHashMap<>();
        Set<Key> touched = new TreeSet<>(
                Comparator.comparingInt(Key::level).thenComparingInt(Key::x).thenComparingInt(Key::z));
        // not a ThreadLocal: the threads would keep the large buffers of finished steps
        Queue<TileMesher> meshers = new ConcurrentLinkedQueue<>();
        Collection<Key> keys = changes.stream().map(Change::key).toList();
        for (int level = 0; level <= TOP; level++) {
            touched.addAll(keys);
            run(keys, k -> {
                Made m;
                if (k.level() == 0) {
                    TileMesher mesher = meshers.poll();
                    if (mesher == null) mesher = new TileMesher(source, hidden);
                    m = files.detailed(mesher, k, offset);
                    meshers.add(mesher);
                } else m = coarse(info.id(), k, offset);
                if (m != null && m.tile() != null) made.put(k, m.tile());
                Path file = gridFile(info.id(), k);
                if (m == null) Files.deleteIfExists(file);
                else m.half().save(file);
            });
            meshers.clear();
            keys = keys.stream().map(Key::parent).distinct().toList();
        }

        for (Key k : touched) {
            String uri = null;
            try (var s =
                    c.prepareStatement("select uri from tiles where world_id = ? and level = ? and x = ? and z = ?")) {
                Database.set(s, info.id(), k.level(), k.x(), k.z());
                try (ResultSet r = s.executeQuery()) {
                    if (r.next()) uri = r.getString(1);
                }
            }
            Tile t = made.get(k);
            if (uri != null && (t == null || !t.uri().equals(uri))) ReplacedFiles.discard(c, uri);
            if (t == null) {
                try (var s =
                        c.prepareStatement("delete from tiles where world_id = ? and level = ? and x = ? and z = ?")) {
                    Database.set(s, info.id(), k.level(), k.x(), k.z());
                    s.executeUpdate();
                }
                continue;
            }
            try (var s = c.prepareStatement(
                    "insert into tiles (world_id, level, x, z, uri, lo, hi) values (?, ?, ?, ?, ?, ?, ?) "
                            + "on conflict (world_id, level, x, z) do update set uri = excluded.uri, lo = excluded.lo, hi = excluded.hi")) {
                Database.set(s, info.id(), k.level(), k.x(), k.z(), t.uri(), t.lo(), t.hi());
                s.executeUpdate();
            }
        }
        // Chunks that arrived meanwhile got a new change number and stay queued.
        try (var s =
                c.prepareStatement("delete from dirty_tiles where world_id = ? and x = ? and z = ? and change = ?")) {
            for (Change change : changes) {
                Database.set(s, info.id(), change.key.x(), change.key.z(), change.number);
                s.addBatch();
            }
            s.executeBatch();
        }
        publisher.publishCell(
                c,
                info.id(),
                Math.floorDiv(top.x(), TileFiles.PER_CELL),
                Math.floorDiv(top.z(), TileFiles.PER_CELL),
                k -> CellGrid.load(gridFile(info.id(), k), resources.atlas.average),
                offset);
    }

    /**
     * Decides chunk by chunk which of several worlds is shown: the one of the team that owns the land,
     * or the next in line if that team has nothing there.
     */
    private TileMesher.Hidden hidden(Connection c, Database.World self) throws SQLException {
        List<Database.World> others =
                Database.worlds(c).stream().filter(w -> w.id() != self.id()).toList();
        if (others.isEmpty()) return (x, z) -> false;
        if (areas == null || areas.version != Areas.currentVersion(c)) areas = Areas.load(c);
        Areas known = areas;
        Archive.Presence presence = archive.new Presence();
        return (chunkX, chunkZ) -> {
            int x = chunkX * 16 + 8 + self.offsetX(), z = chunkZ * 16 + 8 + self.offsetZ(), own = -1;
            double[] place = null;
            for (Database.World other : others) {
                if (!presence.has(
                        other.id(), Math.floorDiv(x - other.offsetX(), 16), Math.floorDiv(z - other.offsetZ(), 16)))
                    continue;
                if (place == null) {
                    try {
                        place = BteProjection.toGeo(x, z);
                    } catch (OutOfBoundsException e) {
                        return false; // not on Earth, so it is not drawn anyway
                    }
                    own = known.rank(self.team(), place[0], place[1]);
                }
                int rank = known.rank(other.team(), place[0], place[1]);
                if (rank < own || rank == own && other.id() < self.id()) return true;
            }
            return false;
        };
    }

    private Made coarse(int world, Key k, Offset offset) throws IOException {
        CellGrid[] parts = new CellGrid[4];
        boolean any = false;
        for (int i = 0; i < 4; i++)
            any |= (parts[i] = CellGrid.load(gridFile(world, k.child(i)), resources.atlas.average)) != null;
        return any ? files.coarse(k, parts, offset) : null;
    }

    private Path gridFile(int world, Key k) {
        return work.resolve(world + "/" + k.level() + "/" + (k.x() >> 6) + "_" + (k.z() >> 6) + "/" + k.x() + "_"
                + k.z() + ".grid");
    }

    private void run(Collection<Key> keys, TilesetBuilder.Job job) throws InterruptedException, ExecutionException {
        List<Future<?>> futures = new ArrayList<>();
        for (Key k : keys)
            futures.add(pool.submit(() -> {
                job.accept(k);
                return null;
            }));
        // wait for all of them, so that no job still writes files after a failure was handled
        ExecutionException failed = null;
        for (Future<?> f : futures)
            try {
                f.get();
            } catch (ExecutionException e) {
                failed = e;
            }
        if (failed != null) throw failed;
    }

    private static void fail(Connection c, int world, List<Change> changes, Throwable cause) throws SQLException {
        System.err.println("World " + world + ": cannot convert tiles near " + changes.getFirst().key);
        cause.printStackTrace();
        try (var s = c.prepareStatement(
                "update dirty_tiles set attempts = attempts + 1, error = ?, ready_at = now() + power(2, attempts) * interval '1 minute' "
                        + "where world_id = ? and x = ? and z = ? and change = ?")) {
            for (Change change : changes) {
                Database.set(s, String.valueOf(cause), world, change.key.x(), change.key.z(), change.number);
                s.addBatch();
            }
            s.executeBatch();
        }
    }

    /** Everything is made again if the files are from before the format with version 4. */
    private void convertOldCells() throws SQLException, IOException {
        try (Connection c = database.transaction();
                var s = c.createStatement()) {
            boolean old;
            try (ResultSet r = s.executeQuery("select exists (select 1 from cells where frame is null)")) {
                old = r.next() && r.getBoolean(1);
            }
            if (!old) return;
            // the coarser grids had another size
            try (var worlds = Files.newDirectoryStream(work)) {
                for (Path world : worlds)
                    for (int level = TileFiles.MAP_LEVEL + 1; level < TileFiles.LEVELS; level++) {
                        Path folder = world.resolve("" + level);
                        if (!Files.isDirectory(folder)) continue;
                        try (var files = Files.walk(folder)) {
                            for (Path f :
                                    files.sorted(Comparator.reverseOrder()).toList()) Files.delete(f);
                        }
                    }
            } catch (NoSuchFileException e) {
                // nothing was saved yet
            }
            s.executeUpdate(
                    "insert into garbage (uri) select uri from cells where frame is null union select map from cells where frame is null on conflict do nothing");
            s.executeUpdate("delete from cells where frame is null");
            s.executeUpdate("update groups set changed = true");
            c.commit();
        }
        System.out.println(
                "The map was made by an older version: converting " + database.convertAgain() + " tiles again");
    }

    /** Everything is made again after a change to how blocks are drawn. */
    private void convertOldMeshes() throws SQLException, IOException {
        Path file = work.resolve("renderer-version");
        if (Files.exists(file) && Files.readString(file).strip().equals(RENDERER_VERSION)) return;
        int tiles = database.convertAgain();
        Files.createDirectories(work);
        Files.writeString(file, RENDERER_VERSION);
        if (tiles > 0) System.out.println("Blocks are drawn better now: converting " + tiles + " tiles again");
    }

    /** Groups from before there were pictures for the view from far away. Their cells stay as they are. */
    private void drawOldGroups() throws SQLException {
        try (Connection c = database.transaction();
                var s = c.createStatement()) {
            s.executeUpdate("update groups set changed = true where pictures is null");
            c.commit();
        }
    }

    /** Deletes files that were replaced more than a day ago. Does something at most every ten minutes. */
    void cleanUp() throws SQLException, IOException {
        if (System.nanoTime() - nextCleanUp < 0) return;
        nextCleanUp = System.nanoTime() + TimeUnit.MINUTES.toNanos(10);
        publisher.publishManifest(false);
        cleanUp(24 * 60);
    }

    void cleanUp(int minutes) throws SQLException, IOException {
        replaced.delete(minutes);
    }

    @Override
    public void close() {
        pool.shutdownNow();
        replaced.close();
    }
}
