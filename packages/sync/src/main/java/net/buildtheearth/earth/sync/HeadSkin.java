package net.buildtheearth.earth.sync;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Pattern;

/** Finds which picture a player head shows. Only the name of that picture on Mojang's server is used, never whose head it is. */
public final class HeadSkin {
    private static final Pattern START = Pattern.compile("\"SKIN\"\\s*:"),
            OTHERS = Pattern.compile("\"(CAPE|ELYTRA)\"\\s*:");
    private static final Pattern ADDRESS =
            Pattern.compile("textures\\.minecraft\\.net/texture/([0-9a-f]{1,64})(?![0-9a-zA-Z])");

    private HeadSkin() {}

    /** @param value the "textures" property of a player profile
     *  @return the picture's name, or null */
    public static String of(String value) {
        if (value == null) return null;
        try {
            String text = new String(Base64.getMimeDecoder().decode(value), StandardCharsets.UTF_8);
            var start = START.matcher(text);
            if (!start.find()) return null;
            var other = OTHERS.matcher(text);
            var m = ADDRESS.matcher(text).region(start.end(), other.find(start.end()) ? other.start() : text.length());
            return m.find() ? m.group(1) : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** The smallest property that stands for a picture. */
    static String property(String skin) {
        return Base64.getEncoder()
                .encodeToString(
                        ("{\"textures\":{\"SKIN\":{\"url\":\"http://textures.minecraft.net/texture/" + skin + "\"}}}")
                                .getBytes(StandardCharsets.UTF_8));
    }

    /** @param head a stored head, as written by any version since 1.13
     *  @return the picture's name, or null if it has none, or only the name of a player */
    static String of(Map<?, ?> head) {
        Object properties = head.get("profile") instanceof Map<?, ?> p
                ? p.get("properties")
                : head.get("SkullOwner") instanceof Map<?, ?> o ? o.get("Properties") : null;
        List<?> list = properties instanceof List<?> l
                ? l
                : properties instanceof Map<?, ?> m && m.get("textures") instanceof List<?> l ? l : List.of();
        for (Object o : list) {
            Object value = o;
            if (o instanceof Map<?, ?> m) {
                if (m.containsKey("name") && !"textures".equals(m.get("name"))) continue;
                value = m.containsKey("value") ? m.get("value") : m.get("Value");
            }
            if (value instanceof String s && of(s) instanceof String skin) return skin;
        }
        return null;
    }
}
