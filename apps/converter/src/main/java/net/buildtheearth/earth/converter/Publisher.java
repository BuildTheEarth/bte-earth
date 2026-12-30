package net.buildtheearth.earth.converter;

import static net.buildtheearth.earth.converter.ReplacedFiles.discard;

import java.io.IOException;
import java.sql.*;
import java.util.*;
import net.buildtheearth.earth.converter.TileFiles.*;
import net.buildtheearth.earth.store.Database;

/** Writes the lists by which open maps find the tiles: one per cell, one per group of cells, and the manifest. */
final class Publisher {
    private static final int TOP = TileFiles.LEVELS - 1;

    private final Database database;
    private final TileFiles files;

    Publisher(Database database, TileFiles files) {
        this.database = database;
        this.files = files;
    }

    /** Writes the list of a cell's tiles, and marks its group as changed. */
    void publishCell(Connection c, int world, int cx, int cz, TileFiles.Grids grids, Offset offset)
            throws SQLException, IOException {
        String id = world + "_" + cx + "_" + cz;
        Database.lock(c, "cell:" + id);
        Map<Key, Tile> tiles = new HashMap<>();
        for (int level = 0; level <= TOP; level++) {
            int n = TileFiles.CELL / (TileMesher.SIZE << level);
            try (var s = c.prepareStatement(
                    "select x, z, uri, lo, hi from tiles where world_id = ? and level = ? and x between ? and ? and z between ? and ?")) {
                Database.set(s, world, level, cx * n, cx * n + n - 1, cz * n, cz * n + n - 1);
                try (ResultSet r = s.executeQuery()) {
                    while (r.next())
                        tiles.put(
                                new Key(level, r.getInt(1), r.getInt(2)),
                                new Tile(r.getString(3), r.getDouble(4), r.getDouble(5)));
                }
            }
        }
        Cell cell = files.writeCell(id, cx, cz, tiles, grids, offset);
        SortedSet<List<Integer>> groups = new TreeSet<>(Comparator.<List<Integer>>comparingInt(List::getFirst)
                .thenComparingInt(List::getLast)); // a fixed order avoids deadlocks
        try (var s = c.prepareStatement("select uri, map, group_x, group_z from cells where id = ?")) {
            Database.set(s, id);
            try (ResultSet r = s.executeQuery()) {
                if (r.next()) {
                    if (cell == null || !r.getString(1).equals(cell.uri())) discard(c, r.getString(1));
                    if (cell == null || !r.getString(2).equals(cell.map())) discard(c, r.getString(2));
                    groups.add(List.of(r.getInt(3), r.getInt(4)));
                }
            }
        }
        if (cell == null) {
            try (var s = c.prepareStatement("delete from cells where id = ?")) {
                Database.set(s, id);
                s.executeUpdate();
            }
        } else {
            try (var s = c.prepareStatement(
                    "insert into cells (id, uri, map, lon, lat, origin_x, origin_z, group_x, group_z, view, footprint, top, lo, hi, frame) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do update set "
                            + "uri = excluded.uri, map = excluded.map, lon = excluded.lon, lat = excluded.lat, origin_x = excluded.origin_x, origin_z = excluded.origin_z, group_x = excluded.group_x, group_z = excluded.group_z, view = excluded.view, footprint = excluded.footprint, top = excluded.top, lo = excluded.lo, hi = excluded.hi, frame = excluded.frame")) {
                Database.set(
                        s,
                        id,
                        cell.uri(),
                        cell.map(),
                        cell.lon(),
                        cell.lat(),
                        cell.x(),
                        cell.z(),
                        cell.groupX(),
                        cell.groupZ(),
                        cell.view(),
                        cell.footprint(),
                        cell.root().tile(),
                        cell.root().lo(),
                        cell.root().hi(),
                        cell.root().frame());
                s.executeUpdate();
            }
            groups.add(List.of(cell.groupX(), cell.groupZ()));
        }
        try (var s = c.prepareStatement(
                "insert into groups (x, z, changed) values (?, ?, true) on conflict (x, z) do update set changed = true")) {
            for (List<Integer> g : groups) {
                Database.set(s, g.getFirst(), g.getLast());
                s.executeUpdate();
            }
        }
    }

    /** Writes the groups that changed and the list of groups. The colours for the whole planet follow every ten minutes. */
    void publishManifest(boolean overviewToo) throws SQLException, IOException {
        try (Connection c = database.transaction()) {
            Database.lock(c, "manifest");
            record Old(int x, int z, String uri, List<String> pictures) {}
            List<Old> changed = new ArrayList<>();
            try (var s = c.createStatement();
                    ResultSet r = s.executeQuery(
                            "update groups set changed = false where changed returning x, z, uri, pictures")) {
                while (r.next()) changed.add(new Old(r.getInt(1), r.getInt(2), r.getString(3), texts(r, 4)));
            }
            for (Old old : changed) {
                List<Cell> cells = cells(c, "where group_x = ? and group_z = ?", old.x, old.z);
                Group g = cells.isEmpty() ? null : files.writeGroup(cells);
                if (old.uri != null && (g == null || !old.uri.equals(g.uri()))) discard(c, old.uri);
                for (String picture : old.pictures)
                    if (g == null || !g.pictures().contains(picture)) discard(c, picture);
                try (var s = c.prepareStatement(
                        g == null
                                ? "delete from groups where x = ? and z = ?"
                                : "update groups set uri = ?, lon = ?, lat = ?, radius = ?, pictures = ? where x = ? and z = ?")) {
                    if (g == null) Database.set(s, old.x, old.z);
                    else
                        Database.set(
                                s,
                                g.uri(),
                                g.lon(),
                                g.lat(),
                                g.radius(),
                                g.pictures().toArray(String[]::new),
                                old.x,
                                old.z);
                    s.executeUpdate();
                }
            }
            String overview = null;
            boolean recent = false;
            try (var s = c.createStatement();
                    ResultSet r = s.executeQuery("select uri, made > now() - interval '10 minutes' from overview")) {
                if (r.next()) {
                    overview = r.getString(1);
                    recent = r.getBoolean(2);
                }
            }
            if (overviewToo || !recent) {
                String made = files.writeOverview(cells(c, ""));
                if (overview != null && !overview.equals(made)) discard(c, overview);
                try (var s = c.createStatement()) {
                    s.executeUpdate("delete from overview");
                }
                try (var s = c.prepareStatement("insert into overview values (?, now())")) {
                    Database.set(s, overview = made);
                    s.executeUpdate();
                }
            }
            List<Group> groups = new ArrayList<>();
            try (var s = c.createStatement();
                    ResultSet r = s.executeQuery(
                            "select x, z, uri, lon, lat, radius, pictures from groups where uri is not null order by x, z")) {
                while (r.next())
                    groups.add(new Group(
                            r.getInt(1),
                            r.getInt(2),
                            r.getString(3),
                            r.getDouble(4),
                            r.getDouble(5),
                            r.getDouble(6),
                            texts(r, 7)));
            }
            files.writeManifest(groups, overview);
            c.commit();
        }
    }

    private static List<Cell> cells(Connection c, String where, Object... values) throws SQLException {
        List<Cell> cells = new ArrayList<>();
        try (var s = c.prepareStatement(
                "select id, uri, map, lon, lat, origin_x, origin_z, view, footprint, top, lo, hi, frame from cells "
                        + where + " order by id")) {
            Database.set(s, values);
            try (ResultSet r = s.executeQuery()) {
                while (r.next())
                    cells.add(new Cell(
                            r.getString(1),
                            r.getString(2),
                            r.getString(3),
                            r.getDouble(4),
                            r.getDouble(5),
                            r.getInt(6),
                            r.getInt(7),
                            r.getBytes(8),
                            r.getBytes(9),
                            new Root(r.getString(10), r.getInt(11), r.getInt(12), numbers(r, 13))));
            }
        }
        return cells;
    }

    private static List<String> texts(ResultSet r, int column) throws SQLException {
        Array values = r.getArray(column);
        return values == null ? List.of() : List.of((String[]) values.getArray());
    }

    private static double[] numbers(ResultSet r, int column) throws SQLException {
        Double[] values = (Double[]) r.getArray(column).getArray();
        return Arrays.stream(values).mapToDouble(Double::doubleValue).toArray();
    }
}
