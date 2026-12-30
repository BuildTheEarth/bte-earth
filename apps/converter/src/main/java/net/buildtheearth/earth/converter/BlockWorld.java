package net.buildtheearth.earth.converter;

import com.flowpowered.math.vector.Vector2i;
import de.bluecolored.bluemap.core.map.TextureGallery;
import de.bluecolored.bluemap.core.map.hires.RenderSettings;
import de.bluecolored.bluemap.core.map.mask.Mask;
import de.bluecolored.bluemap.core.resources.pack.datapack.DataPack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.ResourcePack;
import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import de.bluecolored.bluemap.core.world.mca.MCAWorld;
import java.io.IOException;
import java.nio.file.Path;
import java.util.*;

/** A Minecraft world with the resources needed to draw it, loaded through BlueMap. */
final class BlockWorld {
    final MCAWorld world;
    final ResourcePack resources;
    final TextureGallery gallery;
    final List<Texture> textures;
    final TextureAtlas atlas;
    final Heads heads;
    /** Whether an unreadable chunk is an error rather than a hole. */
    final boolean strict;

    static final RenderSettings SETTINGS = new RenderSettings() {
        // Hidden spaces are removed by TileMesher, which does not need stored light data.
        @Override
        public int getRemoveCavesBelowY() {
            return Integer.MIN_VALUE;
        }

        @Override
        public int getCaveDetectionOceanFloor() {
            return 0;
        }

        @Override
        public boolean isCaveDetectionUsesBlockLight() {
            return false;
        }

        @Override
        public float getAmbientLight() {
            return 1;
        }

        @Override
        public Mask getRenderMask() {
            return Mask.ALL;
        }

        @Override
        public boolean isSaveHiresLayer() {
            return true;
        }

        @Override
        public boolean isRenderTopOnly() {
            return false;
        }
    };

    BlockWorld(Path worldFolder, Resources shared, boolean strict) throws IOException, InterruptedException {
        this.resources = shared.pack;
        this.gallery = shared.gallery;
        this.textures = shared.textures;
        this.atlas = shared.atlas;
        this.heads = shared.heads;
        this.strict = strict;
        world = MCAWorld.load(worldFolder, DataPack.DIMENSION_OVERWORLD, null, shared.data);
    }

    Collection<Vector2i> regions() {
        return world.listRegions();
    }
}
