package net.buildtheearth.earth.converter;

import static org.junit.jupiter.api.Assertions.assertEquals;

import de.bluecolored.bluemap.core.world.BlockEntity;
import de.bluecolored.bluemap.core.world.BlockState;
import de.bluecolored.bluemap.core.world.DimensionType;
import de.bluecolored.bluemap.core.world.LightData;
import de.bluecolored.bluemap.core.world.biome.Biome;
import de.bluecolored.bluemap.core.world.block.BlockAccess;
import de.bluecolored.bluemap.core.world.block.BlockNeighborhood;
import java.nio.file.Path;
import java.util.List;
import net.buildtheearth.earth.testworld.ResourcePackGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class TileMesherTest {
    /** Lava at 100, 50, 100 and water everywhere else. */
    private static final class Liquids implements BlockAccess {
        private int x, y, z;

        @Override
        public void set(int x, int y, int z) {
            this.x = x;
            this.y = y;
            this.z = z;
        }

        @Override
        public BlockAccess copy() {
            Liquids c = new Liquids();
            c.set(x, y, z);
            return c;
        }

        @Override
        public int getX() {
            return x;
        }

        @Override
        public int getY() {
            return y;
        }

        @Override
        public int getZ() {
            return z;
        }

        @Override
        public BlockState getBlockState() {
            return BlockState.fromString(x == 100 && y == 50 && z == 100 ? "minecraft:lava" : "minecraft:water");
        }

        @Override
        public LightData getLightData() {
            return new LightData(15, 0);
        }

        @Override
        public Biome getBiome() {
            return Biome.DEFAULT;
        }

        @Override
        public BlockEntity getBlockEntity() {
            return null;
        }

        @Override
        public boolean hasOceanFloorY() {
            return false;
        }

        @Override
        public int getOceanFloorY() {
            return 0;
        }
    }

    @Test
    void liquidsEightBlocksApartAreNotMixedUp(@TempDir Path pack) throws Exception {
        ResourcePackGenerator.generate(pack);
        var block = new BlockNeighborhood(
                new Liquids(), new Resources(List.of(pack)).pack, BlockWorld.SETTINGS, DimensionType.OVERWORLD);
        int[][] places = {
            {100, 50, 100},
            {108, 50, 100},
            {100, 50, 100},
            {100, 66, 100},
            {100, 50, 92},
            {100, 50, 100},
            {124, 42, 108},
            {124, 41, 108},
            {124, 42, 108}
        };
        for (int[] p : places) {
            TileMesher.moveTo(block, p[0], p[1], p[2]);
            assertEquals(List.of(p[0], p[1], p[2]), List.of(block.getX(), block.getY(), block.getZ()));
            assertEquals(
                    p[0] == 100 && p[1] == 50 && p[2] == 100 ? "lava" : "water",
                    block.getBlockState().getId().getValue());
        }
    }
}
