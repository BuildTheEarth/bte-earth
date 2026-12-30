package net.buildtheearth.earth.testworld;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Random;
import javax.imageio.ImageIO;

/**
 * Generates a small resource pack with original, procedurally drawn textures.
 * It uses vanilla block names, so any other resource pack can replace it.
 */
public final class ResourcePackGenerator {
    private final Path assets;

    private ResourcePackGenerator(Path root) {
        this.assets = root.resolve("assets/minecraft");
    }

    private enum Pattern {
        NOISE,
        SPECKLE,
        BRICK,
        PLANK,
        TILE,
        LEAVES,
        GLASS,
        PLANT,
        SMOOTH,
        BARK
    }

    public static void generate(Path root) throws IOException {
        var g = new ResourcePackGenerator(root);
        Files.createDirectories(root);
        Files.writeString(
                root.resolve("pack.mcmeta"), "{\"pack\":{\"pack_format\":69,\"description\":\"BTE Earth test pack\"}}");
        g.json("atlases/blocks", "{\"sources\":[{\"type\":\"directory\",\"source\":\"block\",\"prefix\":\"block/\"}]}");
        g.models();
        g.blocks();
        g.colormap("grass", 0x79B352);
        g.colormap("foliage", 0x59A230);
    }

    private void blocks() throws IOException {
        cube("stone", 0x7E7E7E, Pattern.NOISE);
        cube("dirt", 0x866043, Pattern.SPECKLE);
        cube("sand", 0xDBCFA3, Pattern.NOISE);
        cube("cobblestone", 0x7A7A7A, Pattern.TILE);
        cube("bricks", 0x96614F, Pattern.BRICK);
        cube("stone_bricks", 0x7B7A7A, Pattern.BRICK);
        cube("polished_andesite", 0x888B89, Pattern.TILE);
        cube("quartz_block", 0xECE6DF, Pattern.SMOOTH);
        cube("smooth_sandstone", 0xDFD6AA, Pattern.SMOOTH);
        cube("white_concrete", 0xCFD5D6, Pattern.SMOOTH);
        cube("light_gray_concrete", 0x7D7D73, Pattern.SMOOTH);
        cube("gray_concrete", 0x36393D, Pattern.NOISE);
        cube("gray_concrete_powder", 0x4C5054, Pattern.SPECKLE);
        cube("brown_terracotta", 0x4D3323, Pattern.TILE);
        cube("red_terracotta", 0x8F3D2E, Pattern.TILE);
        cube("white_terracotta", 0xD1B1A1, Pattern.SMOOTH);
        cube("yellow_terracotta", 0xBA8523, Pattern.SMOOTH);
        cube("deepslate_tiles", 0x363637, Pattern.TILE);
        cube("oak_planks", 0xA28254, Pattern.PLANK);

        texture("grass_block_top", 0x9A9A9A, Pattern.SPECKLE);
        BufferedImage side = draw("grass_block_side", 0x866043, Pattern.SPECKLE);
        Random r = new Random(5);
        for (int x = 0; x < 16; x++)
            for (int y = 0, d = 2 + r.nextInt(3); y < d; y++)
                side.setRGB(x, y, shade(0x6E9E48, 0.9 + r.nextDouble() * 0.2));
        save("grass_block_side", side);
        json("models/block/grass_block", """
                {"parent":"block/block","textures":{"particle":"block/dirt","bottom":"block/dirt","top":"block/grass_block_top","side":"block/grass_block_side"},
                "elements":[{"from":[0,0,0],"to":[16,16,16],"faces":{
                "down":{"texture":"#bottom","cullface":"down"},"up":{"texture":"#top","cullface":"up","tintindex":0},
                "north":{"texture":"#side","cullface":"north"},"south":{"texture":"#side","cullface":"south"},
                "west":{"texture":"#side","cullface":"west"},"east":{"texture":"#side","cullface":"east"}}}]}""");
        json("blockstates/grass_block", "{\"variants\":{\"\":{\"model\":\"block/grass_block\"}}}");

        texture("oak_log", 0x6D5533, Pattern.BARK);
        texture("oak_log_top", 0xB1905A, Pattern.TILE);
        json(
                "models/block/oak_log",
                "{\"parent\":\"block/cube_column\",\"textures\":{\"end\":\"block/oak_log_top\",\"side\":\"block/oak_log\"}}");
        json("blockstates/oak_log", "{\"variants\":{\"axis=y\":{\"model\":\"block/oak_log\"}}}");

        texture("oak_leaves", 0x909090, Pattern.LEAVES);
        json("models/block/oak_leaves", "{\"parent\":\"block/leaves\",\"textures\":{\"all\":\"block/oak_leaves\"}}");
        json("blockstates/oak_leaves", "{\"variants\":{\"\":{\"model\":\"block/oak_leaves\"}}}");

        cube("glass", 0xBFE0EA, Pattern.GLASS);
        cube("light_blue_stained_glass", 0x6699D8, Pattern.SMOOTH, 110);

        texture("short_grass", 0x969696, Pattern.PLANT);
        json(
                "models/block/short_grass",
                "{\"parent\":\"block/tinted_cross\",\"textures\":{\"cross\":\"block/short_grass\"}}");
        json("blockstates/short_grass", "{\"variants\":{\"\":{\"model\":\"block/short_grass\"}}}");

        // BlueMap draws liquids itself but needs these textures
        texture("water_still", 0xB0B0B0, Pattern.NOISE, 180);
        texture("water_flow", 0xB0B0B0, Pattern.NOISE, 180);
        json(
                "models/block/water",
                "{\"textures\":{\"particle\":\"block/water_still\",\"still\":\"block/water_still\",\"flow\":\"block/water_flow\"}}");
        json("blockstates/water", "{\"variants\":{\"\":{\"model\":\"block/water\",\"renderer\":\"bluemap:liquid\"}}}");

        for (String base : new String[] {"stone_brick", "deepslate_tile"}) {
            String t = "block/" + base + "s";
            for (String kind : new String[] {"slab", "slab_top"})
                json(
                        "models/block/" + base + "_" + kind,
                        "{\"parent\":\"block/" + kind + "\",\"textures\":{\"all\":\"" + t + "\"}}");
            json(
                    "blockstates/" + base + "_slab",
                    ("{\"variants\":{\"type=bottom\":{\"model\":\"block/%1$s_slab\"},\"type=top\":{\"model\":\"block/%1$s_slab_top\"},"
                                    + "\"type=double\":{\"model\":\"block/%1$ss\"}}}")
                            .formatted(base));
        }
        json("models/block/brick_stairs", "{\"parent\":\"block/stairs\",\"textures\":{\"all\":\"block/bricks\"}}");
        json("blockstates/brick_stairs", """
                {"variants":{"facing=east":{"model":"block/brick_stairs"},"facing=south":{"model":"block/brick_stairs","y":90,"uvlock":true},
                "facing=west":{"model":"block/brick_stairs","y":180,"uvlock":true},"facing=north":{"model":"block/brick_stairs","y":270,"uvlock":true}}}""");
    }

    private void models() throws IOException {
        json("models/block/block", "{}");
        json("models/block/cube", """
                {"parent":"block/block","elements":[{"from":[0,0,0],"to":[16,16,16],"faces":{
                "down":{"texture":"#down","cullface":"down"},"up":{"texture":"#up","cullface":"up"},
                "north":{"texture":"#north","cullface":"north"},"south":{"texture":"#south","cullface":"south"},
                "west":{"texture":"#west","cullface":"west"},"east":{"texture":"#east","cullface":"east"}}}]}""");
        json(
                "models/block/cube_all",
                "{\"parent\":\"block/cube\",\"textures\":{\"down\":\"#all\",\"up\":\"#all\",\"north\":\"#all\",\"south\":\"#all\",\"west\":\"#all\",\"east\":\"#all\"}}");
        json(
                "models/block/cube_column",
                "{\"parent\":\"block/cube\",\"textures\":{\"down\":\"#end\",\"up\":\"#end\",\"north\":\"#side\",\"south\":\"#side\",\"west\":\"#side\",\"east\":\"#side\"}}");
        json(
                "models/block/leaves",
                "{\"parent\":\"block/block\",\"elements\":[{\"from\":[0,0,0],\"to\":[16,16,16],\"faces\":{"
                        + faces("all", 0, 0, 0, 16, 16, 16, true) + "}}]}");
        json(
                "models/block/slab",
                "{\"parent\":\"block/block\",\"elements\":[{\"from\":[0,0,0],\"to\":[16,8,16],\"faces\":{"
                        + faces("all", 0, 0, 0, 16, 8, 16, false) + "}}]}");
        json(
                "models/block/slab_top",
                "{\"parent\":\"block/block\",\"elements\":[{\"from\":[0,8,0],\"to\":[16,16,16],\"faces\":{"
                        + faces("all", 0, 8, 0, 16, 16, 16, false) + "}}]}");
        json(
                "models/block/stairs",
                "{\"parent\":\"block/block\",\"elements\":[{\"from\":[0,0,0],\"to\":[16,8,16],\"faces\":{"
                        + faces("all", 0, 0, 0, 16, 8, 16, false) + "}},{\"from\":[8,8,0],\"to\":[16,16,16],\"faces\":{"
                        + faces("all", 8, 8, 0, 16, 16, 16, false) + "}}]}");
        json("models/block/tinted_cross", """
                {"parent":"block/block","ambientocclusion":false,"elements":[
                {"from":[0.8,0,8],"to":[15.2,16,8],"rotation":{"origin":[8,8,8],"axis":"y","angle":45,"rescale":true},"faces":{
                "north":{"uv":[0,0,16,16],"texture":"#cross","tintindex":0},"south":{"uv":[0,0,16,16],"texture":"#cross","tintindex":0}}},
                {"from":[8,0,0.8],"to":[8,16,15.2],"rotation":{"origin":[8,8,8],"axis":"y","angle":45,"rescale":true},"faces":{
                "west":{"uv":[0,0,16,16],"texture":"#cross","tintindex":0},"east":{"uv":[0,0,16,16],"texture":"#cross","tintindex":0}}}]}""");
    }

    /** Faces of a box, culled only where they touch the block's border. */
    private static String faces(String texture, int x0, int y0, int z0, int x1, int y1, int z1, boolean tint) {
        Object[][] sides = {
            {"down", y0 == 0},
            {"up", y1 == 16},
            {"north", z0 == 0},
            {"south", z1 == 16},
            {"west", x0 == 0},
            {"east", x1 == 16}
        };
        StringBuilder sb = new StringBuilder();
        for (Object[] s : sides) {
            if (!sb.isEmpty()) sb.append(',');
            sb.append("\"%s\":{\"texture\":\"#%s\"%s%s}"
                    .formatted(
                            s[0],
                            texture,
                            (boolean) s[1] ? ",\"cullface\":\"" + s[0] + "\"" : "",
                            tint ? ",\"tintindex\":0" : ""));
        }
        return sb.toString();
    }

    private void cube(String name, int color, Pattern pattern) throws IOException {
        cube(name, color, pattern, 255);
    }

    private void cube(String name, int color, Pattern pattern, int alpha) throws IOException {
        texture(name, color, pattern, alpha);
        json("models/block/" + name, "{\"parent\":\"block/cube_all\",\"textures\":{\"all\":\"block/" + name + "\"}}");
        json("blockstates/" + name, "{\"variants\":{\"\":{\"model\":\"block/" + name + "\"}}}");
    }

    private void json(String path, String content) throws IOException {
        Path file = assets.resolve(path + ".json");
        Files.createDirectories(file.getParent());
        Files.writeString(file, content);
    }

    private void texture(String name, int color, Pattern pattern) throws IOException {
        texture(name, color, pattern, 255);
    }

    private void texture(String name, int color, Pattern pattern, int alpha) throws IOException {
        BufferedImage img = draw(name, color, pattern);
        if (alpha < 255)
            for (int i = 0; i < 256; i++)
                img.setRGB(i & 15, i >> 4, img.getRGB(i & 15, i >> 4) & 0xFFFFFF | alpha << 24);
        save(name, img);
    }

    private void save(String name, BufferedImage img) throws IOException {
        Path file = assets.resolve("textures/block/" + name + ".png");
        Files.createDirectories(file.getParent());
        ImageIO.write(img, "png", file.toFile());
    }

    private void colormap(String name, int color) throws IOException {
        BufferedImage img = new BufferedImage(256, 256, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < 256; y++) for (int x = 0; x < 256; x++) img.setRGB(x, y, 0xFF000000 | color);
        Path file = assets.resolve("textures/colormap/" + name + ".png");
        Files.createDirectories(file.getParent());
        ImageIO.write(img, "png", file.toFile());
    }

    private static BufferedImage draw(String name, int color, Pattern pattern) {
        Random r = new Random(name.hashCode());
        BufferedImage img = new BufferedImage(16, 16, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < 16; y++)
            for (int x = 0; x < 16; x++) {
                double f = switch (pattern) {
                    case NOISE -> 0.92 + r.nextDouble() * 0.16;
                    case SPECKLE -> 0.82 + r.nextInt(4) * 0.12;
                    case SMOOTH -> 0.98 + r.nextDouble() * 0.04;
                    case BRICK -> y % 4 == 3 || (x + (y / 4 % 2) * 4) % 8 == 7 ? 1.28 : 0.93 + r.nextDouble() * 0.1;
                    case PLANK -> y % 4 == 3 ? 0.72 : 0.95 + r.nextDouble() * 0.1;
                    case TILE -> y % 8 == 7 || x % 8 == 7 ? 0.76 : 0.96 + r.nextDouble() * 0.1;
                    case BARK -> x % 4 == 0 ? 0.72 : 0.92 + r.nextDouble() * 0.16;
                    case LEAVES -> r.nextInt(5) == 0 ? 0 : 0.7 + r.nextDouble() * 0.5;
                    case GLASS -> x == 0 || y == 0 || x == 15 || y == 15 || (x + y == 10 && x > 3 && x < 8) ? 1 : 0;
                    case PLANT -> y > 4 + (x * 7 % 5) && x % 3 != 1 ? 0.8 + r.nextDouble() * 0.3 : 0;
                };
                img.setRGB(x, y, f == 0 ? 0 : shade(color, f));
            }
        return img;
    }

    private static int shade(int rgb, double f) {
        int out = 0xFF;
        for (int s = 16; s >= 0; s -= 8) out = out << 8 | (int) Math.clamp((rgb >> s & 255) * f, 0, 255);
        return out;
    }
}
