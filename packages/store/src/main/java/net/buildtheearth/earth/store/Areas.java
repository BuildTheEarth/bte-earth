package net.buildtheearth.earth.store;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.Reader;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.*;
import java.util.*;

/**
 * Which land belongs to which team. Where areas overlap, areas drawn by staff come first and then the smallest one,
 * so a city beats its state and a state beats its country. Thread-safe.
 */
public final class Areas {
    /** Team rank of land that is not the team's own. */
    public static final int NOT_OWNED = Integer.MAX_VALUE;

    private static final double UNITS = 1e7; // stored numbers per degree
    private static final int BANDS = 1024;

    public final long version;
    private final List<Area> areas = new ArrayList<>();

    /** The edges of a shape, sorted into bands of latitude, so that a lookup only sees the few edges beside it. */
    private static final class Area {
        final String team;
        final int west, south, east, north;
        final int[][] bands = new int[BANDS][];

        Area(String team, byte[] shape) {
            this.team = team;
            List<int[]> rings = new ArrayList<>();
            ByteBuffer b = ByteBuffer.wrap(shape);
            int w = Integer.MAX_VALUE, s = Integer.MAX_VALUE, e = Integer.MIN_VALUE, n = Integer.MIN_VALUE;
            while (b.hasRemaining()) {
                int[] ring = new int[b.getInt() * 2];
                for (int i = 0; i < ring.length; i += 2) {
                    w = Math.min(w, ring[i] = b.getInt());
                    s = Math.min(s, ring[i + 1] = b.getInt());
                    e = Math.max(e, ring[i]);
                    n = Math.max(n, ring[i + 1]);
                }
                rings.add(ring);
            }
            west = w;
            south = s;
            east = e;
            north = n;
            int[] used = new int[BANDS];
            for (int pass = 0; pass < 2; pass++) {
                if (pass == 1)
                    for (int i = 0; i < BANDS; i++) {
                        bands[i] = new int[used[i]];
                        used[i] = 0;
                    }
                for (int[] r : rings)
                    for (int i = 0; i < r.length; i += 2) {
                        int j = (i + 2) % r.length;
                        if (r[i + 1] == r[j + 1]) continue;
                        for (int k = band(Math.min(r[i + 1], r[j + 1])); k <= band(Math.max(r[i + 1], r[j + 1])); k++) {
                            if (pass == 1) {
                                bands[k][used[k]] = r[i];
                                bands[k][used[k] + 1] = r[i + 1];
                                bands[k][used[k] + 2] = r[j];
                                bands[k][used[k] + 3] = r[j + 1];
                            }
                            used[k] += 4;
                        }
                    }
            }
        }

        private int band(int lat) {
            return (int) (((long) lat - south) * BANDS / ((long) north - south + 1));
        }

        boolean contains(int lon, int lat) {
            if (lon < west || lon > east || lat < south || lat > north) return false;
            boolean inside = false;
            int[] e = bands[band(lat)];
            for (int i = 0; i < e.length; i += 4)
                if (e[i + 1] > lat != e[i + 3] > lat
                        && lon
                                < e[i]
                                        + ((double) e[i + 2] - e[i])
                                                * ((double) lat - e[i + 1])
                                                / ((double) e[i + 3] - e[i + 1])) inside = !inside;
            return inside;
        }
    }

    private Areas(long version) {
        this.version = version;
    }

    public static long currentVersion(Connection c) throws SQLException {
        try (var s = c.createStatement();
                ResultSet r = s.executeQuery("select coalesce(max(version), 0) from areas")) {
            r.next();
            return r.getLong(1);
        }
    }

    public static Areas load(Connection c) throws SQLException {
        Areas out = new Areas(currentVersion(c));
        try (var s = c.createStatement();
                ResultSet r = s.executeQuery("select team, shape from areas order by manual desc, km2, id")) {
            while (r.next()) out.areas.add(new Area(r.getString(1), r.getBytes(2)));
        }
        return out;
    }

    /** @return 0 for the owner of this place, higher for teams that come after it, NOT_OWNED for all others */
    public int rank(String team, double lon, double lat) {
        int x = (int) Math.round(lon * UNITS), y = (int) Math.round(lat * UNITS), rank = 0;
        if (team != null)
            for (Area a : areas)
                if (a.contains(x, y)) {
                    if (a.team.equals(team)) return rank;
                    rank++;
                }
        return NOT_OWNED;
    }

    /** Replaces all areas with those of a GeoJSON file made by tools/setup/build-areas.mjs. */
    public static int replace(Connection c, Path geojson) throws IOException, SQLException {
        JsonArray features;
        try (Reader in = Files.newBufferedReader(geojson)) {
            features = JsonParser.parseReader(in).getAsJsonObject().getAsJsonArray("features");
        }
        if (features.isEmpty()) throw new IOException("The file has no areas");
        Database.lock(c, "areas");
        try (var s = c.createStatement()) {
            s.executeUpdate("delete from areas");
        }
        try (var s = c.prepareStatement(
                        "insert into areas (id, team, name, manual, km2, shape, version) values (?, ?, ?, ?, ?, ?, currval('change_number'))");
                var next = c.createStatement()) {
            next.execute("select nextval('change_number')");
            int id = 0;
            for (JsonElement f : features) {
                JsonObject p = f.getAsJsonObject().getAsJsonObject("properties"),
                        g = f.getAsJsonObject().getAsJsonObject("geometry");
                JsonArray polygons = g.getAsJsonArray("coordinates");
                if (g.get("type").getAsString().equals("Polygon")) {
                    JsonArray one = new JsonArray();
                    one.add(polygons);
                    polygons = one;
                }
                Database.set(
                        s,
                        id++,
                        p.get("team").getAsString(),
                        p.get("name").getAsString(),
                        p.get("manual").getAsBoolean(),
                        p.get("km2").getAsDouble(),
                        pack(polygons));
                s.executeUpdate();
            }
        }
        return features.size();
    }

    private static byte[] pack(JsonArray polygons) {
        int bytes = 0;
        for (JsonElement p : polygons)
            for (JsonElement ring : p.getAsJsonArray())
                bytes += 4 + 8 * ring.getAsJsonArray().size();
        ByteBuffer out = ByteBuffer.allocate(bytes);
        for (JsonElement p : polygons)
            for (JsonElement ring : p.getAsJsonArray()) {
                out.putInt(ring.getAsJsonArray().size());
                for (JsonElement point : ring.getAsJsonArray()) {
                    JsonArray lonLat = point.getAsJsonArray();
                    out.putInt((int) Math.round(lonLat.get(0).getAsDouble() * UNITS))
                            .putInt((int) Math.round(lonLat.get(1).getAsDouble() * UNITS));
                }
            }
        return out.array();
    }
}
