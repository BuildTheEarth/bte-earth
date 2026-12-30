package net.buildtheearth.earth.converter;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.*;
import java.util.ArrayList;
import java.util.List;
import net.buildtheearth.earth.store.Database;

/** Files of the map that were replaced. They stay for a while, because open maps may still ask for them. */
final class ReplacedFiles implements AutoCloseable {
    private final Database database;
    private final Path tilesFolder;
    /** One connection for {@link #keep}, which runs for every file: opening one each time takes longer than the question. */
    private Connection keeper;

    ReplacedFiles(Database database, Path tilesFolder) {
        this.database = database;
        this.tilesFolder = tilesFolder;
    }

    /** The file of this address is not used any more, at least not here. */
    static void discard(Connection c, String uri) throws SQLException {
        try (var s = c.prepareStatement(
                "insert into garbage (uri) values (?) on conflict (uri) do update set since = now()")) {
            Database.set(s, uri);
            s.executeUpdate();
        }
    }

    /** A replaced tile can come back, for example when a change is undone. */
    synchronized void keep(String uri) throws IOException {
        try {
            try {
                keep(keeper(), uri);
            } catch (SQLException e) {
                closeKeeper(); // it may have been closed since the last time, for example when the database restarted
                keep(keeper(), uri);
            }
        } catch (SQLException e) {
            closeKeeper();
            throw new IOException(e);
        }
    }

    private static void keep(Connection c, String uri) throws SQLException {
        try (var s = c.prepareStatement("delete from garbage where uri = ?")) {
            Database.set(s, uri);
            s.executeUpdate();
        }
        c.commit();
    }

    private Connection keeper() throws SQLException {
        if (keeper == null) keeper = database.transaction();
        return keeper;
    }

    private synchronized void closeKeeper() {
        try (Connection c = keeper) {
            keeper = null;
        } catch (SQLException e) {
            // it was broken already
        }
    }

    /** Deletes the files that were replaced this long ago or longer. */
    void delete(int minutes) throws SQLException, IOException {
        try (Connection c = database.transaction()) {
            List<String> old = new ArrayList<>();
            // Identical tiles share a file, so it goes only when nothing uses it any more.
            try (var s = c.prepareStatement(
                    "delete from garbage where since <= now() - ? * interval '1 minute' returning uri, "
                            + "exists (select 1 from tiles t where t.uri = garbage.uri) or exists (select 1 from cells x where garbage.uri in (x.uri, x.map)) or exists (select 1 from groups g where g.uri = garbage.uri or garbage.uri = any(g.pictures)) or exists (select 1 from overview o where o.uri = garbage.uri)")) {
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
        closeKeeper();
    }
}
