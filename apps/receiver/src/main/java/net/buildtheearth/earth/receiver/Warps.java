package net.buildtheearth.earth.receiver;

import com.google.gson.*;
import java.io.IOException;
import java.sql.SQLException;
import java.util.*;
import net.buildtheearth.earth.projection.BteProjection;
import net.buildtheearth.earth.projection.OutOfBoundsException;
import net.buildtheearth.earth.store.Database;

/** Named places that players can teleport to. Unlike players they are stored, because they stay when a server is offline. */
final class Warps {
    private static final int MOST = 5000;

    private Warps() {}

    /**
     * Checks a list from a plugin.
     * @return what to store: block positions, because a world can still move or be announced later
     * @throws IOException if the list is malformed
     */
    static String parse(String json) throws IOException {
        JsonArray out = new JsonArray();
        try {
            JsonArray list = JsonParser.parseString(json).getAsJsonArray();
            if (list.size() > MOST) throw new IOException("More than " + MOST + " warps");
            for (JsonElement e : list) {
                JsonObject w = e.getAsJsonObject(), o = new JsonObject();
                o.addProperty("name", text(w, "name", 100));
                o.addProperty("source", text(w, "source", 40));
                o.addProperty("command", text(w, "command", 200));
                o.addProperty("world", text(w, "world", 100));
                for (String axis : List.of("x", "y", "z")) {
                    double v = w.get(axis).getAsDouble();
                    if (!(Math.abs(v) <= 60_000_000)) throw new IOException("Bad warp position");
                    o.addProperty(axis, v);
                }
                out.add(o);
            }
        } catch (JsonParseException
                | IllegalStateException
                | NullPointerException
                | UnsupportedOperationException
                | NumberFormatException e) {
            throw new IOException("Bad warp list");
        }
        return out.toString();
    }

    private static String text(JsonObject o, String key, int most) throws IOException {
        String s = o.get(key).getAsString();
        if (s.isBlank() || s.length() > most || s.chars().anyMatch(Character::isISOControl))
            throw new IOException("Bad warp " + key);
        return s;
    }

    /** The warps of all servers at their real place, as JSON. */
    static String list(Database database) throws SQLException {
        JsonArray warps = new JsonArray();
        for (var server : database.warps().entrySet()) {
            Map<String, Database.World> known = new HashMap<>();
            for (JsonElement e : JsonParser.parseString(server.getValue()).getAsJsonArray()) {
                JsonObject w = e.getAsJsonObject();
                String world = w.get("world").getAsString();
                if (!known.containsKey(world)) known.put(world, database.findWorld(server.getKey(), world));
                Database.World at = known.get(world);
                if (at == null) continue; // not announced yet
                double[] geo;
                try {
                    geo = BteProjection.toGeo(
                            w.get("x").getAsDouble() + at.offsetX(), w.get("z").getAsDouble() + at.offsetZ());
                } catch (OutOfBoundsException outside) {
                    continue;
                }
                JsonObject o = new JsonObject();
                for (String key : List.of("name", "source", "command")) o.add(key, w.get(key));
                o.addProperty("lon", Math.round(geo[0] * 1e7) / 1e7);
                o.addProperty("lat", Math.round(geo[1] * 1e7) / 1e7);
                o.addProperty("height", w.get("y").getAsDouble() + at.offsetY());
                warps.add(o);
            }
        }
        JsonObject out = new JsonObject();
        out.add("warps", warps);
        return out.toString();
    }
}
