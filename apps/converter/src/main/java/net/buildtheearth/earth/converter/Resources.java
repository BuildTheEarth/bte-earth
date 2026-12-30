package net.buildtheearth.earth.converter;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import de.bluecolored.bluemap.core.map.TextureGallery;
import de.bluecolored.bluemap.core.resources.pack.PackVersion;
import de.bluecolored.bluemap.core.resources.pack.datapack.DataPack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.ResourcePack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import de.bluecolored.bluemap.core.world.mca.MCAWorld;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.zip.ZipFile;
import javax.imageio.ImageIO;

/** Block models, textures and biomes, shared by all worlds. */
final class Resources {
    final ResourcePack pack;
    final DataPack data;
    final TextureGallery gallery = new TextureGallery();
    /** Textures by the material index BlueMap assigns to faces. */
    final List<Texture> textures;

    final TextureAtlas atlas;
    final Heads heads;
    /** Atlas index by texture name, plus the biome colour map, for the ground between the builds. */
    final byte[] names;

    /** @param packs resource packs, highest priority first; a Minecraft client .jar counts as one */
    Resources(List<Path> packs) throws IOException, InterruptedException {
        Path extensions = Files.createTempFile("bluemap-extensions", ".zip");
        try (var in = MCAWorld.class.getResourceAsStream("/de/bluecolored/bluemap/resourceExtensions.zip")) {
            Files.write(extensions, in.readAllBytes());
        }
        PackVersion resourceVersion = new PackVersion(69, 0), dataVersion = new PackVersion(88, 0);
        List<Path> roots = new ArrayList<>(packs);
        // fixes for the original files, so they go between those and any custom packs
        roots.add(extensions);
        for (Path p : packs) {
            JsonObject version = version(p);
            if (version == null) continue;
            resourceVersion = new PackVersion(
                    version.get("resource_major").getAsInt(),
                    version.get("resource_minor").getAsInt());
            dataVersion = new PackVersion(
                    version.get("data_major").getAsInt(),
                    version.get("data_minor").getAsInt());
            roots.remove(p);
            roots.add(p);
            break;
        }
        pack = new ResourcePack(resourceVersion);
        pack.loadResources(roots);
        data = new DataPack(dataVersion);
        data.loadResources(roots);

        gallery.put(pack.getTextures());
        SortedMap<Integer, Texture> byId = new TreeMap<>();
        pack.getTextures().entrySet().forEach(e -> byId.put(gallery.get(e.getKey()), e.getValue()));
        textures = new ArrayList<>(Collections.nCopies(byId.isEmpty() ? 1 : byId.lastKey() + 1, Texture.MISSING));
        byId.forEach(textures::set);
        atlas = new TextureAtlas(textures);
        heads = new Heads(name -> {
            for (Path root : roots) {
                byte[] png = read(root, "assets/minecraft/textures/" + name + ".png");
                if (png != null) return ImageIO.read(new ByteArrayInputStream(png));
            }
            return null;
        });

        JsonObject index = new JsonObject(), out = new JsonObject();
        pack.getTextures().entrySet().stream()
                .sorted(Comparator.comparing(e -> e.getKey().getFormatted()))
                .forEach(e -> index.addProperty(
                        e.getKey().getFormatted().replace("minecraft:block/", ""), gallery.get(e.getKey())));
        JsonArray solid = new JsonArray();
        for (int s : atlas.solid) solid.add(s);
        out.add("index", index);
        out.add("solid", solid);
        out.add("grass", colorMap(roots, "grass"));
        out.add("foliage", colorMap(roots, "foliage"));
        names = out.toString().getBytes(StandardCharsets.UTF_8);
        Files.delete(extensions);
    }

    /** @return the pack versions if this is a Minecraft client, otherwise null */
    private static JsonObject version(Path pack) throws IOException {
        byte[] json = read(pack, "version.json");
        if (json == null
                || !(JsonParser.parseString(new String(json, StandardCharsets.UTF_8))
                                .getAsJsonObject()
                                .get("pack_version")
                        instanceof JsonObject v)) return null;
        return v.has("resource_major") ? v : null;
    }

    /** Minecraft's biome colours as 32 rows of 32: column = heat, hot first; row = 1 - rain * heat. */
    private static JsonArray colorMap(List<Path> roots, String name) throws IOException {
        JsonArray out = new JsonArray();
        for (Path root : roots) {
            byte[] png = read(root, "assets/minecraft/textures/colormap/" + name + ".png");
            if (png == null) continue;
            var image = ImageIO.read(new ByteArrayInputStream(png));
            for (int i = 0; i < 1024; i++)
                out.add(image.getRGB((i % 32) * (image.getWidth() - 1) / 31, (i / 32) * (image.getHeight() - 1) / 31)
                        & 0xFFFFFF);
            break;
        }
        return out;
    }

    private static byte[] read(Path pack, String file) throws IOException {
        if (Files.isDirectory(pack))
            return Files.exists(pack.resolve(file)) ? Files.readAllBytes(pack.resolve(file)) : null;
        try (ZipFile zip = new ZipFile(pack.toFile())) {
            var entry = zip.getEntry(file);
            return entry == null ? null : zip.getInputStream(entry).readAllBytes();
        }
    }
}
