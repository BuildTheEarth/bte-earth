package net.bteearth.worker;

import net.bteearth.projection.BteProjection;
import net.bteearth.projection.OutOfBoundsException;
import net.bteearth.store.Archive;
import net.bteearth.store.Areas;
import net.bteearth.store.Database;
import net.bteearth.worker.TileFiles.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;

/**
 * Converts only what changed. One step handles the changed tiles below one top-level tile and publishes its cell.
 * Several workers can share a database, an archive and an output folder; locks keep them on different tiles.
 */
final class LiveConverter implements AutoCloseable {
    private static final int TOP = TileFiles.LEVELS - 1;
    private static final int MAX_ATTEMPTS = 8;

    private final Database database;
    private final Archive archive;
    private final Resources resources;
    private final Path tilesFolder, work;
    private final TileFiles files;
    private final ExecutorService pool;
    private final Map<Integer, BlockWorld> worlds = new HashMap<>();
    private Areas areas;
    private long nextCleanUp = System.nanoTime();

    private record Change(Key key, long number) {}

    LiveConverter(Database database, Archive archive, Resources resources, Path tilesFolder, Path work, int threads) throws IOException, SQLException {
        this.database = database;
        this.archive = archive;
        this.resources = resources;
        this.tilesFolder = tilesFolder;
        this.work = work;
        this.files = new TileFiles(resources, tilesFolder, this::keepFile);
        this.pool = Executors.newFixedThreadPool(threads);
        publishManifest(); // in case the last run stopped just before this
    }

    /** @return false when nothing is waiting */
    boolean convertNext() throws SQLException, IOException, InterruptedException {
        try (Connection c = database.transaction()) {
            Key top = null;
            int worldId = 0;
            Set<String> tried = new HashSet<>();
            try (var s = c.prepareStatement("select world_id, x, z from dirty_tiles where ready_at <= now() and attempts < ? order by live desc, ready_at limit 2000")) {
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

            // Read again now that the tile is ours: another worker may have just finished it.
            List<Change> changes = new ArrayList<>();
            try (var s = c.prepareStatement("select x, z, change from dirty_tiles where world_id = ? and x between ? and ? and z between ? and ? and ready_at <= now() and attempts < ?")) {
                Database.set(s, worldId, top.x() << TOP, (top.x() + 1 << TOP) - 1, top.z() << TOP, (top.z() + 1 << TOP) - 1, MAX_ATTEMPTS);
                try (ResultSet r = s.executeQuery()) {
                    while (r.next()) changes.add(new Change(new Key(0, r.getInt(1), r.getInt(2)), r.getLong(3)));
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
                return true;
            }
            c.commit();
            System.out.printf(Locale.ROOT, "World %d: %d changed tiles near block %d, %d in %.1f s%n", worldId, changes.size(),
                    changes.getFirst().key.x() * TileMesher.SIZE, changes.getFirst().key.z() * TileMesher.SIZE, (System.nanoTime() - start) / 1e9);
        }
        publishManifest();
        return true;
    }

    private void convert(Connection c, Database.World info, Key top, List<Change> changes) throws SQLException, IOException, InterruptedException, ExecutionException {
        BlockWorld world = worlds.get(info.id());
        if (world == null) worlds.put(info.id(), world = new BlockWorld(archive.world(info.id()), resources, true));
        world.world.invalidateChunkCache();
        BlockWorld source = world;
        Offset offset = new Offset(info.offsetX(), info.offsetY(), info.offsetZ());

        TileMesher.Hidden hidden = hidden(c, info);

        Map<Key, Made> made = new ConcurrentHashMap<>();
        Set<Key> touched = new TreeSet<>(Comparator.comparingInt(Key::level).thenComparingInt(Key::x).thenComparingInt(Key::z));
        ThreadLocal<TileMesher> meshers = ThreadLocal.withInitial(() -> new TileMesher(source, hidden));
        Collection<Key> keys = changes.stream().map(Change::key).toList();
        for (int level = 0; level <= TOP; level++) {
            touched.addAll(keys);
            run(keys, k -> {
                Made m = k.level() == 0 ? files.detailed(meshers.get(), k, offset) : coarse(info.id(), k, offset);
                if (m != null) made.put(k, m);
                Path file = gridFile(info.id(), k);
                if (m == null) Files.deleteIfExists(file);
                else m.half().save(file);
            });
            keys = keys.stream().map(Key::parent).distinct().toList();
        }

        for (Key k : touched) {
            String uri = null;
            try (var s = c.prepareStatement("select uri from tiles where world_id = ? and level = ? and x = ? and z = ?")) {
                Database.set(s, info.id(), k.level(), k.x(), k.z());
                try (ResultSet r = s.executeQuery()) {
                    if (r.next()) uri = r.getString(1);
                }
            }
            Tile t = made.containsKey(k) ? made.get(k).tile() : null;
            if (uri != null && (t == null || !t.uri().equals(uri))) discard(c, uri);
            if (t == null) {
                try (var s = c.prepareStatement("delete from tiles where world_id = ? and level = ? and x = ? and z = ?")) {
                    Database.set(s, info.id(), k.level(), k.x(), k.z());
                    s.executeUpdate();
                }
                continue;
            }
            try (var s = c.prepareStatement("insert into tiles (world_id, level, x, z, uri, base_y, lo, hi) values (?, ?, ?, ?, ?, ?, ?, ?) "
                    + "on conflict (world_id, level, x, z) do update set uri = excluded.uri, base_y = excluded.base_y, lo = excluded.lo, hi = excluded.hi")) {
                Database.set(s, info.id(), k.level(), k.x(), k.z(), t.uri(), t.baseY(), t.lo(), t.hi());
                s.executeUpdate();
            }
        }
        // Chunks that arrived meanwhile got a new change number and stay queued.
        try (var s = c.prepareStatement("delete from dirty_tiles where world_id = ? and x = ? and z = ? and change = ?")) {
            for (Change change : changes) {
                Database.set(s, info.id(), change.key.x(), change.key.z(), change.number);
                s.addBatch();
            }
            s.executeBatch();
        }
        publishCell(c, info.id(), Math.floorDiv(top.x(), TileFiles.PER_CELL), Math.floorDiv(top.z(), TileFiles.PER_CELL), offset);
    }

    /**
     * Decides chunk by chunk which of several worlds is shown: the one of the team that owns the land,
     * or the next in line if that team has nothing there.
     */
    private TileMesher.Hidden hidden(Connection c, Database.World self) throws SQLException {
        List<Database.World> others = Database.worlds(c).stream().filter(w -> w.id() != self.id()).toList();
        if (others.isEmpty()) return (x, z) -> false;
        if (areas == null || areas.version != Areas.currentVersion(c)) areas = Areas.load(c);
        Areas known = areas;
        Archive.Presence presence = archive.new Presence();
        return (chunkX, chunkZ) -> {
            int x = chunkX * 16 + 8 + self.offsetX(), z = chunkZ * 16 + 8 + self.offsetZ(), own = -1;
            double[] place = null;
            for (Database.World other : others) {
                if (!presence.has(other.id(), Math.floorDiv(x - other.offsetX(), 16), Math.floorDiv(z - other.offsetZ(), 16))) continue;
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
        for (int i = 0; i < 4; i++) any |= (parts[i] = CellGrid.load(gridFile(world, k.child(i)))) != null;
        return any ? files.coarse(k, parts, offset) : null;
    }

    private Path gridFile(int world, Key k) {
        return work.resolve(world + "/" + k.level() + "/" + (k.x() >> 6) + "_" + (k.z() >> 6) + "/" + k.x() + "_" + k.z() + ".grid");
    }

    private void run(Collection<Key> keys, TilesetBuilder.Job job) throws InterruptedException, ExecutionException {
        List<Future<?>> futures = new ArrayList<>();
        for (Key k : keys) futures.add(pool.submit(() -> {
            job.accept(k);
            return null;
        }));
        // wait for all of them, so that no job still writes files after a failure was handled
        ExecutionException failed = null;
        for (Future<?> f : futures) try {
            f.get();
        } catch (ExecutionException e) {
            failed = e;
        }
        if (failed != null) throw failed;
    }

    private static void fail(Connection c, int world, List<Change> changes, Throwable cause) throws SQLException {
        System.err.println("World " + world + ": cannot convert tiles near " + changes.getFirst().key);
        cause.printStackTrace();
        try (var s = c.prepareStatement("update dirty_tiles set attempts = attempts + 1, error = ?, ready_at = now() + power(2, attempts) * interval '1 minute' "
                + "where world_id = ? and x = ? and z = ? and change = ?")) {
            for (Change change : changes) {
                Database.set(s, String.valueOf(cause), world, change.key.x(), change.key.z(), change.number);
                s.addBatch();
            }
            s.executeBatch();
        }
    }

    // --- publishing ---

    private void publishCell(Connection c, int world, int cx, int cz, Offset offset) throws SQLException, IOException {
        String id = world + "_" + cx + "_" + cz;
        Database.lock(c, "cell:" + id);
        Map<Key, Tile> tiles = new HashMap<>();
        for (int level = 0; level <= TOP; level++) {
            int n = TileFiles.CELL / (TileMesher.SIZE << level);
            try (var s = c.prepareStatement("select x, z, uri, base_y, lo, hi from tiles where world_id = ? and level = ? and x between ? and ? and z between ? and ?")) {
                Database.set(s, world, level, cx * n, cx * n + n - 1, cz * n, cz * n + n - 1);
                try (ResultSet r = s.executeQuery()) {
                    while (r.next()) tiles.put(new Key(level, r.getInt(1), r.getInt(2)), new Tile(r.getString(3), numbers(r, 5), numbers(r, 6), r.getInt(4)));
                }
            }
        }
        Cell cell = files.writeCell(id, cx, cz, tiles, k -> CellGrid.load(gridFile(world, k)), offset);
        try (var s = c.prepareStatement("select uri, map from cells where id = ?")) {
            Database.set(s, id);
            try (ResultSet r = s.executeQuery()) {
                if (r.next()) {
                    if (cell == null || !r.getString(1).equals(cell.uri())) discard(c, r.getString(1));
                    if (cell == null || !r.getString(2).equals(cell.map())) discard(c, r.getString(2));
                }
            }
        }
        if (cell == null) {
            try (var s = c.prepareStatement("delete from cells where id = ?")) {
                Database.set(s, id);
                s.executeUpdate();
            }
        } else {
            try (var s = c.prepareStatement("insert into cells (id, uri, map, lon, lat) values (?, ?, ?, ?, ?) on conflict (id) do update set uri = excluded.uri, map = excluded.map, lon = excluded.lon, lat = excluded.lat")) {
                Database.set(s, id, cell.uri(), cell.map(), cell.lon(), cell.lat());
                s.executeUpdate();
            }
        }
    }

    private static double[] numbers(ResultSet r, int column) throws SQLException {
        Double[] values = (Double[]) r.getArray(column).getArray();
        return Arrays.stream(values).mapToDouble(Double::doubleValue).toArray();
    }

    private void publishManifest() throws SQLException, IOException {
        try (Connection c = database.transaction()) {
            Database.lock(c, "manifest");
            List<Cell> cells = new ArrayList<>();
            try (var s = c.createStatement(); ResultSet r = s.executeQuery("select id, uri, map, lon, lat from cells order by id")) {
                while (r.next()) cells.add(new Cell(r.getString(1), r.getString(2), r.getString(3), r.getDouble(4), r.getDouble(5)));
            }
            files.writeManifest(cells);
        }
    }

    // --- replaced files ---

    private static void discard(Connection c, String uri) throws SQLException {
        try (var s = c.prepareStatement("insert into garbage (uri) values (?) on conflict (uri) do update set since = now()")) {
            Database.set(s, uri);
            s.executeUpdate();
        }
    }

    /** A replaced tile can come back, for example when a change is undone. */
    private void keepFile(String uri) throws IOException {
        try (Connection c = database.transaction(); var s = c.prepareStatement("delete from garbage where uri = ?")) {
            Database.set(s, uri);
            if (s.executeUpdate() > 0) c.commit();
        } catch (SQLException e) {
            throw new IOException(e);
        }
    }

    /** Deletes files that were replaced more than a day ago. Does something at most every ten minutes. */
    void cleanUp() throws SQLException, IOException {
        if (System.nanoTime() - nextCleanUp < 0) return;
        nextCleanUp = System.nanoTime() + TimeUnit.MINUTES.toNanos(10);
        cleanUp(24 * 60);
    }

    void cleanUp(int minutes) throws SQLException, IOException {
        try (Connection c = database.transaction()) {
            List<String> old = new ArrayList<>();
            // Identical tiles share a file, so it goes only when nothing uses it any more.
            try (var s = c.prepareStatement("delete from garbage where since <= now() - ? * interval '1 minute' returning uri, "
                    + "exists (select 1 from tiles t where t.uri = garbage.uri) or exists (select 1 from cells x where garbage.uri in (x.uri, x.map))")) {
                Database.set(s, minutes);
                try (ResultSet r = s.executeQuery()) {
                    while (r.next()) if (!r.getBoolean(2)) old.add(r.getString(1));
                }
            }
            for (String uri : old) Files.deleteIfExists(tilesFolder.resolve(uri));
            c.commit();
        }
    }

    @Override
    public void close() {
        pool.shutdownNow();
    }
}
