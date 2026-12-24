package net.bteearth.testworld;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.zip.DeflaterOutputStream;

/** Block storage for one 512x512 region, written as an Anvil file in the 1.18+ chunk format. */
public final class RegionWriter {
    private static final int DATA_VERSION = 4556; // 1.21.10
    private static final int SECTOR = 4096;

    private final int regionX, regionZ, minY, sections;
    private final List<String> palette = new ArrayList<>(List.of("minecraft:air"));
    private final Map<String, Integer> paletteIds = new HashMap<>(Map.of("minecraft:air", 0));
    private final short[][] blocks; // [chunk * sections + section][4096]

    /** @param minY lowest block, a multiple of 16 */
    public RegionWriter(int regionX, int regionZ, int minY, int height) {
        this.regionX = regionX;
        this.regionZ = regionZ;
        this.minY = minY;
        this.sections = height >> 4;
        this.blocks = new short[1024 * sections][];
    }

    /** Sets a block by position relative to the region; positions outside it are ignored. */
    public void set(int x, int y, int z, String state) {
        int sy = (y - minY) >> 4;
        if (x < 0 || z < 0 || x >= 512 || z >= 512 || sy < 0 || sy >= sections || y < minY) return;
        int s = ((z >> 4) * 32 + (x >> 4)) * sections + sy;
        if (blocks[s] == null) blocks[s] = new short[4096];
        blocks[s][(y & 15) << 8 | (z & 15) << 4 | (x & 15)] = (short) (int) paletteIds.computeIfAbsent(state, k -> {
            palette.add(k);
            return palette.size() - 1;
        });
    }

    public String get(int x, int y, int z) {
        int sy = (y - minY) >> 4;
        if (x < 0 || z < 0 || x >= 512 || z >= 512 || sy < 0 || sy >= sections || y < minY) return "minecraft:air";
        short[] s = blocks[((z >> 4) * 32 + (x >> 4)) * sections + sy];
        return s == null ? "minecraft:air" : palette.get(s[(y & 15) << 8 | (z & 15) << 4 | (x & 15)]);
    }

    public Path write(Path regionFolder) throws IOException {
        Files.createDirectories(regionFolder);
        ByteBuffer header = ByteBuffer.allocate(2 * SECTOR);
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        int now = (int) (System.currentTimeMillis() / 1000);
        for (int c = 0; c < 1024; c++) {
            ByteArrayOutputStream compressed = new ByteArrayOutputStream();
            try (var out = new DeflaterOutputStream(compressed)) {
                Nbt.write(out, chunk(c));
            }
            int length = compressed.size() + 5, count = (length + SECTOR - 1) / SECTOR;
            header.putInt(c * 4, (2 + body.size() / SECTOR) << 8 | count);
            header.putInt(SECTOR + c * 4, now);
            body.write(ByteBuffer.allocate(5).putInt(compressed.size() + 1).put((byte) 2).array());
            compressed.writeTo(body);
            body.write(new byte[count * SECTOR - length]);
        }
        Path file = regionFolder.resolve("r." + regionX + "." + regionZ + ".mca");
        try (var out = Files.newOutputStream(file)) {
            out.write(header.array());
            body.writeTo(out);
        }
        return file;
    }

    private Map<String, Object> chunk(int c) {
        List<Object> list = new ArrayList<>();
        for (int s = 0; s < sections; s++) {
            Map<String, Object> section = new LinkedHashMap<>();
            section.put("Y", (byte) ((minY >> 4) + s));
            section.put("block_states", blockStates(blocks[c * sections + s]));
            section.put("biomes", Map.of("palette", List.of("minecraft:plains")));
            list.add(section);
        }
        Map<String, Object> chunk = new LinkedHashMap<>();
        chunk.put("DataVersion", DATA_VERSION);
        chunk.put("xPos", regionX * 32 + (c & 31));
        chunk.put("yPos", minY >> 4);
        chunk.put("zPos", regionZ * 32 + (c >> 5));
        chunk.put("Status", "minecraft:full");
        chunk.put("LastUpdate", 0L);
        chunk.put("InhabitedTime", 0L);
        chunk.put("sections", list);
        chunk.put("block_entities", List.of());
        return chunk;
    }

    private Map<String, Object> blockStates(short[] ids) {
        if (ids == null) return Map.of("palette", List.of(state("minecraft:air")));
        Map<Short, Integer> local = new LinkedHashMap<>();
        for (short id : ids) local.putIfAbsent(id, local.size());
        List<Object> states = new ArrayList<>();
        for (short id : local.keySet()) states.add(state(palette.get(id)));
        if (states.size() == 1) return Map.of("palette", states);

        int bits = Math.max(4, 32 - Integer.numberOfLeadingZeros(states.size() - 1)), perLong = 64 / bits;
        long[] data = new long[(4096 + perLong - 1) / perLong];
        for (int i = 0; i < 4096; i++) data[i / perLong] |= (long) local.get(ids[i]) << (i % perLong * bits);
        return Map.of("palette", states, "data", data);
    }

    /** Parses "minecraft:oak_stairs[facing=north,half=bottom]". */
    private static Map<String, Object> state(String s) {
        int b = s.indexOf('[');
        if (b < 0) return Map.of("Name", s);
        Map<String, Object> props = new LinkedHashMap<>();
        for (String p : s.substring(b + 1, s.length() - 1).split(",")) {
            String[] kv = p.split("=");
            props.put(kv[0], kv[1]);
        }
        return Map.of("Name", s.substring(0, b), "Properties", props);
    }
}
