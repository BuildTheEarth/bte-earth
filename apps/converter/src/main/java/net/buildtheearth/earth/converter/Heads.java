package net.buildtheearth.earth.converter;

import de.bluecolored.bluemap.core.world.BlockState;
import de.bluecolored.bluemap.core.world.Chunk;
import de.bluecolored.bluemap.core.world.mca.blockentity.SkullBlockEntity;
import java.awt.image.BufferedImage;
import java.util.*;
import net.buildtheearth.earth.sync.HeadSkin;

/**
 * Heads and skulls that look the same as a player's head but for their picture. The page draws them itself. It asks for their
 * pictures when one comes close, and shows the game's usual player until then.
 */
final class Heads {
    /** Size of the part of a skin that has the head: the head itself in the left half, and what is worn over it in the right. */
    static final int WIDTH = 64, HEIGHT = 16;

    private static final Map<String, String> FILES = Map.of(
            "player",
            "player/wide/steve",
            "zombie",
            "zombie/zombie",
            "skeleton",
            "skeleton/skeleton",
            "wither_skeleton",
            "skeleton/wither_skeleton",
            "creeper",
            "creeper/creeper");
    private static final List<String> FACINGS = List.of("north", "east", "south", "west");

    /** Name of the picture that stands in for others, which the page and the web server know as well. */
    private static final String USUAL = "player";
    /** Pictures from the game: name of the file by kind of head, and content by name. RGBA, row by row. */
    final Map<String, String> names = new HashMap<>();

    final Map<String, byte[]> pictures = new TreeMap<>();

    interface Images {
        /** @return the picture with this name in the game's folder of textures, or null */
        BufferedImage read(String name) throws java.io.IOException;
    }

    Heads(Images images) throws java.io.IOException {
        for (var e : FILES.entrySet()) {
            BufferedImage image = images.read("entity/" + e.getValue());
            if (image == null) continue;
            boolean hat = e.getKey().equals("player") || e.getKey().equals("zombie");
            byte[] out = new byte[WIDTH * HEIGHT * 4];
            for (int y = 0; y < HEIGHT; y++)
                for (int x = 0; x < WIDTH; x++) {
                    int c = image.getRGB(x * image.getWidth() / WIDTH, y * image.getWidth() / WIDTH),
                            i = (y * WIDTH + x) * 4;
                    out[i] = (byte) (c >> 16);
                    out[i + 1] = (byte) (c >> 8);
                    out[i + 2] = (byte) c;
                    out[i + 3] = (byte) (x < WIDTH / 2 ? 255 : hat ? c >>> 24 : 0);
                }
            String name = TileFiles.hash(out);
            names.put(e.getKey(), name);
            pictures.put(name, out);
            if (e.getKey().equals("player")) pictures.put(USUAL, out);
        }
    }

    /** What stands on a wall has a turn of 16 or more. */
    record Kind(String name, int turn) {}

    /** @return null for other blocks, and for heads of another shape */
    static Kind kind(BlockState state) {
        String id = state.getId().getValue();
        boolean wall = id.contains("_wall_");
        String name = id.replace("_wall_", "_").replaceAll("_(head|skull)$", "");
        if (name.length() == id.length()
                || !FILES.containsKey(name)
                || !id.endsWith(name.contains("skeleton") ? "_skull" : "_head")) return null;
        try {
            int turn = wall
                    ? 16 + FACINGS.indexOf(state.getProperties().getOrDefault("facing", "north"))
                    : Integer.parseInt(state.getProperties().getOrDefault("rotation", "0")) & 15;
            return turn == 15 && wall ? null : new Kind(name, turn);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** @return name of the picture on the head at a place, or null */
    String picture(Kind kind, Chunk chunk, int x, int y, int z) {
        if (kind.name.equals("player")
                && chunk.getBlockEntity(x, y, z) instanceof SkullBlockEntity e
                && e.getProfile() != null
                && e.getProfile().getProperties() != null)
            for (var p : e.getProfile().getProperties())
                if (p != null && "textures".equals(p.getName()) && HeadSkin.of(p.getValue()) instanceof String skin)
                    return skin;
        return names.get(kind.name);
    }
}
