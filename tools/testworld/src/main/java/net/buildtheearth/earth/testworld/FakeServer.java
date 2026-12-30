package net.buildtheearth.earth.testworld;

import java.io.IOException;
import java.nio.file.Path;
import java.util.*;
import java.util.regex.Pattern;
import net.buildtheearth.earth.sync.*;

/** Stands in for a Minecraft server with the plugin, to try the whole system without one. */
final class FakeServer {
    private static final Pattern SEE_THROUGH = Pattern.compile(
            "air|water|lava|glass|leaves|slab|stairs|fence|wall|door|grass$|fern|flower|poppy|dandelion|torch|rail|carpet|sign|pane|bush|sapling|vine|snow$|path|farmland");

    private FakeServer() {}

    static boolean solid(String block) {
        return !SEE_THROUGH.matcher(block).find();
    }

    static void sync(Path world, Path state, String url, String token) throws Exception {
        try (HttpUploader uploader = new HttpUploader(url, token, new RateLimiter(0))) {
            uploader.register("world", 0, 0, 0);
            var stripper = new ChunkStripper(FakeServer::solid);
            var sync = new WorldSync(
                    "world",
                    world.resolve("region"),
                    state,
                    stripper,
                    uploader,
                    new RateLimiter(0),
                    System.err::println);
            while (true) {
                var p = sync.pass(5000);
                if (p.uploaded() > 0)
                    System.out.println(p.uploaded() + " chunks sent, " + p.waiting() + " region files waiting");
                if (p.waiting() == 0) Thread.sleep(5000);
            }
        }
    }

    /** Fills a whole chunk with bricks up to 176 blocks high, or empties it above 64. */
    static void tower(Path world, int x, int z, boolean build) throws IOException {
        Path file = world.resolve("region/r." + (x >> 9) + "." + (z >> 9) + ".mca");
        byte[][] packed = new byte[RegionFile.CHUNKS][];
        int[] timestamps = new int[RegionFile.CHUNKS];
        int chunk = (x >> 4 & 31) + 32 * (z >> 4 & 31);
        try (RegionFile region = new RegionFile(file)) {
            for (int c = 0; c < RegionFile.CHUNKS; c++)
                if (region.has(c)) {
                    packed[c] = region.packed(c);
                    timestamps[c] = region.timestamp(c);
                }
            Map<String, Object> nbt = Nbt.read(region.chunk(chunk));
            for (Object o : (List<?>) nbt.get("sections")) {
                @SuppressWarnings("unchecked")
                var section = (Map<String, Object>) o;
                int y = (Byte) section.get("Y");
                if (y >= 4 && y < 11)
                    section.put(
                            "block_states",
                            Map.of("palette", List.of(Map.of("Name", build ? "minecraft:bricks" : "minecraft:air"))));
            }
            packed[chunk] = RegionFile.pack(Nbt.write(nbt));
            timestamps[chunk] = (int) (System.currentTimeMillis() / 1000);
        }
        RegionFile.write(file, packed, timestamps);
    }
}
