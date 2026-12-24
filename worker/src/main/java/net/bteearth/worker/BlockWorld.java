package net.bteearth.worker;

import com.flowpowered.math.vector.Vector2i;
import de.bluecolored.bluemap.core.map.TextureGallery;
import de.bluecolored.bluemap.core.map.hires.RenderSettings;
import de.bluecolored.bluemap.core.map.mask.Mask;
import de.bluecolored.bluemap.core.resources.pack.PackVersion;
import de.bluecolored.bluemap.core.resources.pack.datapack.DataPack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.ResourcePack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import de.bluecolored.bluemap.core.world.mca.MCAWorld;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/** A Minecraft world with the resources needed to draw it, loaded through BlueMap. */
final class BlockWorld {
    private static final PackVersion PACK_VERSION = new PackVersion(69, 0);

    final MCAWorld world;
    final ResourcePack resources;
    final TextureGallery gallery = new TextureGallery();
    /** Textures by the material index BlueMap assigns to faces. */
    final List<Texture> textures;

    final RenderSettings settings = new RenderSettings() {
        // Hidden spaces are removed by TileMesher, which does not need stored light data.
        @Override public int getRemoveCavesBelowY() { return Integer.MIN_VALUE; }
        @Override public int getCaveDetectionOceanFloor() { return 0; }
        @Override public boolean isCaveDetectionUsesBlockLight() { return false; }
        @Override public float getAmbientLight() { return 1; }
        @Override public Mask getRenderMask() { return Mask.ALL; }
        @Override public boolean isSaveHiresLayer() { return true; }
        @Override public boolean isRenderTopOnly() { return false; }
    };

    /** @param packs resource packs, highest priority first */
    BlockWorld(Path worldFolder, List<Path> packs) throws IOException, InterruptedException {
        Path extensions = Files.createTempFile("bluemap-extensions", ".zip");
        try (var in = MCAWorld.class.getResourceAsStream("/de/bluecolored/bluemap/resourceExtensions.zip")) {
            Files.write(extensions, in.readAllBytes());
        }
        List<Path> roots = new ArrayList<>(packs);
        roots.add(extensions);
        resources = new ResourcePack(PACK_VERSION);
        resources.loadResources(roots);
        DataPack data = new DataPack(PACK_VERSION);
        data.loadResources(roots);
        Files.delete(extensions);

        gallery.put(resources.getTextures());
        SortedMap<Integer, Texture> byId = new TreeMap<>();
        resources.getTextures().entrySet().forEach(e -> byId.put(gallery.get(e.getKey()), e.getValue()));
        textures = new ArrayList<>(Collections.nCopies(byId.isEmpty() ? 1 : byId.lastKey() + 1, Texture.MISSING));
        byId.forEach(textures::set);

        world = MCAWorld.load(worldFolder, DataPack.DIMENSION_OVERWORLD, null, data);
    }

    Collection<Vector2i> regions() {
        return world.listRegions();
    }
}
