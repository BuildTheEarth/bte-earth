package net.buildtheearth.earth.receiver;

import com.google.gson.*;
import java.io.IOException;
import java.util.*;

/** What a plugin says about itself every minute. */
record ServerReport(String plugin, String game, String problem, List<World> worlds) {
    record World(String name, int waiting, int unreadable) {}

    /** Keeps only known fields of limited length. @throws IOException if it is malformed */
    static ServerReport parse(String json) throws IOException {
        try {
            JsonObject o = JsonParser.parseString(json).getAsJsonObject();
            List<World> worlds = new ArrayList<>();
            for (JsonElement e : o.getAsJsonArray("worlds")) {
                JsonObject w = e.getAsJsonObject();
                worlds.add(new World(
                        text(w, "name", 100),
                        Math.max(0, w.get("waiting").getAsInt()),
                        Math.max(0, w.get("unreadable").getAsInt())));
            }
            return new ServerReport(text(o, "plugin", 30), text(o, "game", 30), text(o, "problem", 200), worlds);
        } catch (JsonParseException
                | IllegalStateException
                | NullPointerException
                | UnsupportedOperationException
                | NumberFormatException e) {
            throw new IOException("Bad status");
        }
    }

    private static String text(JsonObject o, String key, int length) {
        String s = o.get(key).getAsString().replaceAll("\\p{Cntrl}", " ").strip();
        return s.length() <= length ? s : s.substring(0, length);
    }

    String toJson() {
        return new Gson().toJson(this);
    }
}
