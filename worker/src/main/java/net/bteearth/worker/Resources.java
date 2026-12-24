package net.bteearth.worker;

import de.bluecolored.bluemap.core.map.TextureGallery;
import de.bluecolored.bluemap.core.resources.pack.PackVersion;
import de.bluecolored.bluemap.core.resources.pack.datapack.DataPack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.ResourcePack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import de.bluecolored.bluemap.core.world.mca.MCAWorld;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/** Block models, textures and biomes, shared by all worlds. */
final class Resources {
    private static final PackVersion PACK_VERSION = new PackVersion(69, 0);

    final ResourcePack pack;
    final DataPack data;
    final TextureGallery gallery = new TextureGallery();
    /** Textures by the material index BlueMap assigns to faces. */
    final List<Texture> textures;

    /** @param packs resource packs, highest priority first */
    Resources(List<Path> packs) throws IOException, InterruptedException {
        Path extensions = Files.createTempFile("bluemap-extensions", ".zip");
        try (var in = MCAWorld.class.getResourceAsStream("/de/bluecolored/bluemap/resourceExtensions.zip")) {
            Files.write(extensions, in.readAllBytes());
        }
        List<Path> roots = new ArrayList<>(packs);
        roots.add(extensions);
        pack = new ResourcePack(PACK_VERSION);
        pack.loadResources(roots);
        data = new DataPack(PACK_VERSION);
        data.loadResources(roots);
        Files.delete(extensions);

        gallery.put(pack.getTextures());
        SortedMap<Integer, Texture> byId = new TreeMap<>();
        pack.getTextures().entrySet().forEach(e -> byId.put(gallery.get(e.getKey()), e.getValue()));
        textures = new ArrayList<>(Collections.nCopies(byId.isEmpty() ? 1 : byId.lastKey() + 1, Texture.MISSING));
        byId.forEach(textures::set);
    }
}
