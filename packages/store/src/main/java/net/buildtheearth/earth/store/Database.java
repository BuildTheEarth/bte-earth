package net.buildtheearth.earth.store;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.sql.*;
import java.util.*;

/** Everything the services share through PostgreSQL. */
public final class Database {
    public static final int TILE = 128;
    /** The converter looks one chunk beyond a tile, so a chunk also affects tiles one chunk away. */
    private static final int MARGIN = 16;

    private static final String SELECT_WORLD =
            "select w.id, w.name, w.offset_x, w.offset_y, w.offset_z, s.team from worlds w join servers s on s.id = w.server_id";

    private final String url;

    public record World(int id, String name, int offsetX, int offsetY, int offsetZ, String team) {}

    /** @param url a jdbc:postgresql: address, including user and password */
    public Database(String url) throws SQLException, IOException {
        this.url = url;
        String schema;
        try (var in = Database.class.getResourceAsStream("schema.sql")) {
            schema = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        try (Connection c = transaction();
                Statement s = c.createStatement()) {
            lock(c, "schema");
            s.execute(schema);
            c.commit();
        }
    }

    /** A new connection with auto-commit off. Closing it without a commit undoes everything. */
    public Connection transaction() throws SQLException {
        Connection c = DriverManager.getConnection(url);
        c.setAutoCommit(false);
        return c;
    }

    /** Waits for a named lock that is held until the transaction ends. */
    public static void lock(Connection c, String name) throws SQLException {
        try (var s = c.prepareStatement("select pg_advisory_xact_lock(hashtextextended(?, 0))")) {
            s.setString(1, name);
            s.execute();
        }
    }

    /** @return whether the lock was free; if so it is held until the transaction ends */
    public static boolean tryLock(Connection c, String name) throws SQLException {
        try (var s = c.prepareStatement("select pg_try_advisory_xact_lock(hashtextextended(?, 0))")) {
            s.setString(1, name);
            try (ResultSet r = s.executeQuery()) {
                return r.next() && r.getBoolean(1);
            }
        }
    }

    // --- servers ---

    /** @return the token, which is not stored and cannot be shown again */
    public String addServer(String name) throws SQLException {
        byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        String token = "bte_" + HexFormat.of().formatHex(secret);
        try (Connection c = transaction();
                var s = c.prepareStatement(
                        "insert into servers (name, token_hash) values (?, ?) on conflict (name) do update set token_hash = excluded.token_hash, revoked = false")) {
            s.setString(1, name);
            s.setBytes(2, sha256(token));
            s.executeUpdate();
            c.commit();
        }
        return token;
    }

    public boolean revokeServer(String name) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement("update servers set revoked = true where name = ?")) {
            s.setString(1, name);
            boolean found = s.executeUpdate() > 0;
            c.commit();
            return found;
        }
    }

    /** Remembers what a plugin said about itself, as JSON. */
    public void setReport(int server, String report) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement("update servers set report = ? where id = ?")) {
            set(s, report, server);
            s.executeUpdate();
            c.commit();
        }
    }

    /** Remembers the warps of a server, as JSON. */
    public void setWarps(int server, String warps) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement("update servers set warps = ? where id = ?")) {
            set(s, warps, server);
            s.executeUpdate();
            c.commit();
        }
    }

    /** @return the warps of every server that is still allowed, by its id */
    public Map<Integer, String> warps() throws SQLException {
        Map<Integer, String> out = new TreeMap<>();
        try (Connection c = transaction();
                var s = c.createStatement();
                ResultSet r = s.executeQuery("select id, warps from servers where warps is not null and not revoked")) {
            while (r.next()) out.put(r.getInt(1), r.getString(2));
        }
        return out;
    }

    /** Shows that a service is running. @param problem what keeps it from working, or an empty text */
    public void beat(String service, String problem) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement(
                        "insert into services values (?, now(), ?) on conflict (name) do update set seen = now(), problem = excluded.problem")) {
            set(s, service, problem);
            s.executeUpdate();
            c.commit();
        }
    }

    /** Also remembers that the server was here. @return the server's id, or null for an unknown or revoked token */
    public Integer findServer(String token) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement(
                        "select id, last_seen is null or last_seen < now() - interval '20 seconds' from servers where token_hash = ? and not revoked")) {
            s.setBytes(1, sha256(token));
            try (ResultSet r = s.executeQuery()) {
                if (!r.next()) return null;
                int id = r.getInt(1);
                if (r.getBoolean(2))
                    try (var seen = c.prepareStatement("update servers set last_seen = now() where id = ?")) {
                        set(seen, id);
                        seen.executeUpdate();
                        c.commit();
                    }
                return id;
            }
        }
    }

    public String serverName(int server) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement("select name from servers where id = ?")) {
            set(s, server);
            try (ResultSet r = s.executeQuery()) {
                return r.next() ? r.getString(1) : "";
            }
        }
    }

    private static byte[] sha256(String text) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Links a server to a build team, which decides where its worlds come first. */
    public boolean setTeam(String server, String team) throws SQLException {
        try (Connection c = transaction();
                var s = c.prepareStatement("update servers set team = ? where name = ?")) {
            set(s, team, server);
            boolean found = s.executeUpdate() > 0;
            convertOverlaps(c, null);
            c.commit();
            return found;
        }
    }

    /** @return the number of areas */
    public int setAreas(java.nio.file.Path geojson) throws SQLException, IOException {
        try (Connection c = transaction()) {
            int n = Areas.replace(c, geojson);
            convertOverlaps(c, null);
            c.commit();
            return n;
        }
    }

    // --- worlds ---

    /** Adds a world or updates its place. Moving a world converts all of it again. */
    public void putWorld(int server, String name, int x, int y, int z) throws SQLException {
        try (Connection c = transaction()) {
            lock(c, "worlds:" + server);
            World before = findWorld(c, server, name);
            if (before == null) {
                try (var s = c.prepareStatement(
                        "insert into worlds (server_id, name, offset_x, offset_y, offset_z) values (?, ?, ?, ?, ?)")) {
                    set(s, server, name, x, y, z);
                    s.executeUpdate();
                }
            } else if (before.offsetX != x || before.offsetY != y || before.offsetZ != z) {
                convertOverlaps(c, before.id);
                try (var s =
                        c.prepareStatement("update worlds set offset_x = ?, offset_y = ?, offset_z = ? where id = ?")) {
                    set(s, x, y, z, before.id);
                    s.executeUpdate();
                }
                convertAgain(c, before.id);
                convertOverlaps(c, before.id);
            }
            c.commit();
        }
    }

    public World findWorld(int server, String name) throws SQLException {
        try (Connection c = transaction()) {
            return findWorld(c, server, name);
        }
    }

    private static World findWorld(Connection c, int server, String name) throws SQLException {
        try (var s = c.prepareStatement(SELECT_WORLD + " where w.server_id = ? and w.name = ?")) {
            set(s, server, name);
            return world(s);
        }
    }

    public static World findWorld(Connection c, int id) throws SQLException {
        try (var s = c.prepareStatement(SELECT_WORLD + " where w.id = ?")) {
            set(s, id);
            return world(s);
        }
    }

    private static World world(PreparedStatement s) throws SQLException {
        try (ResultSet r = s.executeQuery()) {
            return r.next() ? world(r) : null;
        }
    }

    private static World world(ResultSet r) throws SQLException {
        return new World(r.getInt(1), r.getString(2), r.getInt(3), r.getInt(4), r.getInt(5), r.getString(6));
    }

    public static List<World> worlds(Connection c) throws SQLException {
        try (var s = c.createStatement();
                ResultSet r = s.executeQuery(SELECT_WORLD + " order by w.id")) {
            List<World> out = new ArrayList<>();
            while (r.next()) out.add(world(r));
            return out;
        }
    }

    // --- job queue ---

    /** Queues every existing tile of a world, for example after an improvement to the renderer. */
    public static int convertAgain(Connection c, int world) throws SQLException {
        try (var s = c.prepareStatement(
                "insert into dirty_tiles (world_id, x, z, change, live, ready_at) "
                        + "select world_id, x, z, nextval('change_number'), false, now() from source_tiles where world_id = ? "
                        + "on conflict (world_id, x, z) do update set change = excluded.change, ready_at = excluded.ready_at, attempts = 0")) {
            set(s, world);
            return s.executeUpdate();
        }
    }

    /**
     * Queues all tiles where two worlds cover the same place.
     * @param world only places that this world covers, or null for all
     */
    private static void convertOverlaps(Connection c, Integer world) throws SQLException {
        // the area of every world on the common grid, to compare only worlds that are near each other
        record Box(int id, int x, int z, long west, long east, long north, long south) {
            boolean near(Box o) {
                return west <= o.east + MARGIN
                        && o.west <= east + MARGIN
                        && north <= o.south + MARGIN
                        && o.north <= south + MARGIN;
            }
        }
        List<Box> boxes = new ArrayList<>();
        try (var s = c.createStatement();
                ResultSet r = s.executeQuery(
                        "select w.id, w.offset_x, w.offset_z, t.x0, t.x1, t.z0, t.z1 from worlds w "
                                + "join (select world_id, min(x) x0, max(x) x1, min(z) z0, max(z) z1 from source_tiles group by world_id) t on t.world_id = w.id order by w.id")) {
            while (r.next()) {
                long x = r.getInt(2), z = r.getInt(3);
                boxes.add(new Box(
                        r.getInt(1),
                        r.getInt(2),
                        r.getInt(3),
                        r.getLong(4) * TILE + x,
                        (r.getLong(5) + 1) * TILE + x,
                        r.getLong(6) * TILE + z,
                        (r.getLong(7) + 1) * TILE + z));
            }
        }
        // the numbers are cast to int because the index on source_tiles is only used for those
        String near =
                "b.%1$s between floor((a.%1$s * 128 + o.d%1$s - 16) / 128.0)::int and floor((a.%1$s * 128 + 143 + o.d%1$s) / 128.0)::int";
        for (Box a : boxes) {
            List<Box> others = boxes.stream()
                    .filter(b -> b.id != a.id && (world == null || world == a.id || world == b.id) && a.near(b))
                    .toList();
            if (others.isEmpty()) continue;
            try (var s = c.prepareStatement(
                    "insert into dirty_tiles (world_id, x, z, change, live, ready_at) "
                            + "select a.world_id, a.x, a.z, nextval('change_number'), false, now() from source_tiles a where a.world_id = ? "
                            + "and exists (select 1 from unnest(?::int[], ?::int[], ?::int[]) o (id, dx, dz) join source_tiles b on b.world_id = o.id and "
                            + near.formatted("x") + " and " + near.formatted("z") + ") order by a.x, a.z "
                            + "on conflict (world_id, x, z) do update set change = excluded.change, ready_at = excluded.ready_at, attempts = 0")) {
                set(
                        s,
                        a.id,
                        c.createArrayOf("int", others.stream().map(Box::id).toArray()),
                        c.createArrayOf(
                                "int", others.stream().map(b -> a.x - b.x).toArray()),
                        c.createArrayOf(
                                "int", others.stream().map(b -> a.z - b.z).toArray()));
                s.executeUpdate();
            }
        }
    }

    /** Queues every tile of every world and retries the ones that failed. */
    public int convertAgain() throws SQLException {
        try (Connection c = transaction();
                var s = c.createStatement()) {
            s.executeUpdate("update dirty_tiles set attempts = 0, ready_at = now()");
            List<Integer> worlds = new ArrayList<>();
            try (ResultSet r = s.executeQuery("select id from worlds order by id")) {
                while (r.next()) worlds.add(r.getInt(1));
            }
            int tiles = 0;
            for (int w : worlds) tiles += convertAgain(c, w);
            c.commit();
            return tiles;
        }
    }

    /** Queues the tiles that the given chunks, as {x, z}, can be seen in. */
    public static void markDirty(Connection c, int world, Collection<int[]> chunks, boolean live) throws SQLException {
        SortedSet<Long> tiles = new TreeSet<>(); // a fixed order avoids deadlocks between uploads
        for (int[] chunk : chunks)
            for (int x = Math.floorDiv(chunk[0] * 16 - MARGIN, TILE);
                    x <= Math.floorDiv(chunk[0] * 16 + 15 + MARGIN, TILE);
                    x++)
                for (int z = Math.floorDiv(chunk[1] * 16 - MARGIN, TILE);
                        z <= Math.floorDiv(chunk[1] * 16 + 15 + MARGIN, TILE);
                        z++) tiles.add((long) x << 32 | z & 0xFFFFFFFFL);
        // During the first sync neighbouring regions arrive one after the other. Waiting a little avoids double work.
        try (var known = c.prepareStatement(
                        "insert into source_tiles (world_id, x, z) values (?, ?, ?) on conflict do nothing");
                var s = c.prepareStatement(
                        "insert into dirty_tiles (world_id, x, z, change, live, ready_at) "
                                + "values (?, ?, ?, nextval('change_number'), ?, now() + ? * interval '1 second') "
                                + "on conflict (world_id, x, z) do update set change = excluded.change, live = dirty_tiles.live or excluded.live, "
                                + "ready_at = case when dirty_tiles.live then least(dirty_tiles.ready_at, excluded.ready_at) else excluded.ready_at end, attempts = 0")) {
            for (long t : tiles) {
                Database.set(known, world, (int) (t >> 32), (int) t);
                known.addBatch();
                set(s, world, (int) (t >> 32), (int) t, live, live ? 0 : 30);
                s.addBatch();
            }
            known.executeBatch();
            s.executeBatch();
        }
    }

    public static void set(PreparedStatement s, Object... values) throws SQLException {
        for (int i = 0; i < values.length; i++) s.setObject(i + 1, values[i]);
    }
}
