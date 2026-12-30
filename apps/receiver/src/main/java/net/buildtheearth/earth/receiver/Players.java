package net.buildtheearth.earth.receiver;

import com.google.gson.*;
import java.io.IOException;
import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import net.buildtheearth.earth.projection.BteProjection;
import net.buildtheearth.earth.projection.OutOfBoundsException;
import net.buildtheearth.earth.store.Database;

/** Who is where right now. Only kept in memory: positions are never stored. */
final class Players {
    /** Plugins repeat their list every few seconds, so a server that is silent for this long has stopped. */
    private static final long KEEP = 20_000;

    private static final int MAX_PLAYERS = 1000;

    interface Worlds {
        Database.World find(String name) throws SQLException;
    }

    private record Report(long time, List<JsonObject> players) {}

    private final Map<Integer, Report> reports = new ConcurrentHashMap<>();

    /**
     * @param json a list; plugin 0.5 sends {@code {"players": [...]}}
     * @throws IOException if the list is malformed
     */
    void replace(int server, String json, Worlds worlds, long now) throws IOException, SQLException {
        Map<String, Database.World> known = new HashMap<>();
        List<JsonObject> players = new ArrayList<>();
        try {
            JsonElement message = JsonParser.parseString(json);
            JsonArray list = message.isJsonArray()
                    ? message.getAsJsonArray()
                    : message.getAsJsonObject().getAsJsonArray("players");
            if (list.size() > MAX_PLAYERS) throw new IOException("Too many players");
            for (JsonElement e : list) {
                JsonObject p = e.getAsJsonObject();
                String name = p.get("name").getAsString(),
                        skin = p.get("skin").getAsString(),
                        world = p.get("world").getAsString();
                double x = p.get("x").getAsDouble(),
                        y = p.get("y").getAsDouble(),
                        z = p.get("z").getAsDouble();
                if (name.isBlank() || name.length() > 40 || name.chars().anyMatch(Character::isISOControl))
                    throw new IOException("Bad player name");
                if (!Double.isFinite(x + y + z) || Math.abs(y) > 100_000) throw new IOException("Bad player position");
                if (!known.containsKey(world)) known.put(world, worlds.find(world));
                Database.World w = known.get(world);
                if (w == null) continue; // not announced yet
                double[] geo;
                try {
                    geo = BteProjection.toGeo(x + w.offsetX(), z + w.offsetZ());
                } catch (OutOfBoundsException outside) {
                    continue;
                }
                JsonObject o = new JsonObject();
                o.addProperty("name", name);
                o.addProperty("skin", skin.matches("[0-9a-f]{1,64}") ? skin : "");
                o.addProperty("lon", Math.round(geo[0] * 1e7) / 1e7);
                o.addProperty("lat", Math.round(geo[1] * 1e7) / 1e7);
                o.addProperty("height", y + w.offsetY());
                players.add(o);
            }
        } catch (JsonParseException
                | IllegalStateException
                | NullPointerException
                | UnsupportedOperationException
                | NumberFormatException e) {
            throw new IOException("Bad player list");
        }
        reports.put(server, new Report(now, players));
    }

    /** @return the number of players per server, by its id */
    Map<Integer, Integer> count(long now) {
        Map<Integer, Integer> out = new TreeMap<>();
        reports.forEach((server, r) -> {
            if (now - r.time <= KEEP) out.put(server, r.players.size());
        });
        return out;
    }

    /** Everyone as JSON. A player who just switched servers is listed once, where they were seen last. */
    String list(long now) {
        reports.values().removeIf(r -> now - r.time > KEEP);
        Map<String, JsonObject> byName = new TreeMap<>();
        reports.values().stream()
                .sorted(Comparator.comparingLong(Report::time))
                .forEach(r -> r.players.forEach(p -> byName.put(p.get("name").getAsString(), p)));
        JsonArray players = new JsonArray();
        byName.values().forEach(players::add);
        JsonObject out = new JsonObject();
        out.add("players", players);
        return out.toString();
    }
}
