package net.buildtheearth.earth.sync;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;

/** Builds small region files, including the private data a real server stores. */
final class TestWorld {
    static final int X = 2, Z = 3;

    /** A chunk of stone from y 0 to 15 with one marked block at the given index. */
    static Map<String, Object> chunk(int x, int z, String block, int index) {
        long[] data = new long[256];
        data[index / 16] = 1L << index % 16 * 4;
        Map<String, Object> chest = new LinkedHashMap<>(Map.of("id", "minecraft:chest", "secret", "treasure"));
        Map<String, Object> c = new LinkedHashMap<>();
        c.put("DataVersion", 4556);
        c.put("xPos", x);
        c.put("yPos", 0);
        c.put("zPos", z);
        c.put("Status", "minecraft:full");
        c.put("LastUpdate", 123L);
        c.put("block_entities", List.of(chest));
        c.put(
                "sections",
                List.of(
                        section(0, List.of(Map.of("Name", "minecraft:stone"), Map.of("Name", block)), data),
                        section(1, List.of(Map.of("Name", "minecraft:air")), null)));
        return c;
    }

    static Map<String, Object> section(int y, List<?> palette, long[] data) {
        Map<String, Object> states = new LinkedHashMap<>();
        states.put("palette", palette);
        if (data != null) states.put("data", data);
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("Y", (byte) y);
        s.put("block_states", states);
        s.put("biomes", Map.of("palette", List.of("minecraft:plains")));
        s.put("SkyLight", new byte[2048]);
        return s;
    }

    final Path file;
    final byte[][] packed = new byte[1024][];
    final int[] timestamps = new int[1024];

    TestWorld(Path folder, int regionX, int regionZ) throws IOException {
        file = Files.createDirectories(folder).resolve("r." + regionX + "." + regionZ + ".mca");
    }

    void put(int index, Map<String, Object> chunk, int timestamp) {
        packed[index] = chunk == null ? null : RegionFile.pack(Nbt.write(chunk));
        timestamps[index] = timestamp;
    }

    void save() throws IOException {
        RegionFile.write(file, packed, timestamps);
        // file systems with coarse clocks would otherwise hide a quick second save
        Files.setLastModifiedTime(file, java.nio.file.attribute.FileTime.fromMillis(modified += 1000));
    }

    private long modified = 1_700_000_000_000L;
}
