package net.bteearth.sync;

import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

class ChunkStripperTest {
    private static final int BURIED = 8 << 8 | 8 << 4 | 8, SURFACE = 15 << 8 | 8 << 4 | 8, SIDE = 8 << 8 | 8 << 4;
    private final ChunkStripper stripper = new ChunkStripper(name -> !name.endsWith("air") && !name.endsWith("glass"));

    private byte[] strip(String block, int index) throws IOException {
        return stripper.strip(Nbt.write(TestWorld.chunk(2, 3, block, index)), 2, 3);
    }

    private static boolean mentions(byte[] data, String text) {
        return new String(data, StandardCharsets.ISO_8859_1).contains(text);
    }

    @Test
    void removesPrivateAndUnneededData() throws IOException {
        byte[] out = strip("minecraft:gold_block", SURFACE);
        for (String s : List.of("treasure", "chest", "SkyLight", "LastUpdate")) assertFalse(mentions(out, s), s);
        assertTrue(mentions(out, "gold_block"));
        assertTrue(mentions(out, "plains"));
    }

    @Test
    void hidesOnlyBuriedBlocks() throws IOException {
        assertFalse(mentions(strip("minecraft:diamond_ore", BURIED), "diamond"));
        assertTrue(mentions(strip("minecraft:diamond_ore", SURFACE), "diamond"));
        assertTrue(mentions(strip("minecraft:diamond_ore", SIDE), "diamond"), "the next chunk may leave it open");
        // glass inside stone stays, because its neighbours can be seen through it
        assertTrue(mentions(strip("minecraft:glass", BURIED), "glass"));
    }

    @Test
    void sameVisibleBlocksGiveSameBytes() throws IOException {
        assertArrayEquals(strip("minecraft:diamond_ore", BURIED), strip("minecraft:gold_ore", BURIED));
        assertFalse(Arrays.equals(strip("minecraft:gold_ore", SURFACE), strip("minecraft:gold_ore", SURFACE - 1)));
        byte[] once = strip("minecraft:gold_ore", SURFACE);
        assertArrayEquals(once, stripper.strip(once, 2, 3));
    }

    @Test
    void keepsBlocksInPlaceForLargePalettes() throws IOException {
        var random = new Random(1);
        List<Object> palette = new ArrayList<>();
        for (int i = 0; i < 40; i++) palette.add(Map.of("Name", "test:glass_" + i, "Properties", Map.of("b", "1", "a", "" + i)));
        int[] ids = random.ints(4096, 0, 40).toArray();
        long[] data = new long[410]; // 6 bits, 10 per long
        for (int i = 0; i < 4096; i++) data[i / 10] |= (long) ids[i] << i % 10 * 6;
        var chunk = TestWorld.chunk(2, 3, "minecraft:stone", 0);
        chunk.put("sections", List.of(TestWorld.section(-4, palette, data)));
        var out = (Map<?, ?>) ((List<?>) Nbt.read(new ChunkStripper(n -> false).strip(Nbt.write(chunk), 2, 3)).get("sections")).getFirst();
        var states = (Map<?, ?>) out.get("block_states");
        long[] packed = (long[]) states.get("data");
        for (int i = 0; i < 4096; i++) {
            var state = (Map<?, ?>) ((List<?>) states.get("palette")).get((int) (packed[i / 10] >>> i % 10 * 6 & 63));
            assertEquals("" + ids[i], ((Map<?, ?>) state.get("Properties")).get("a"));
        }
    }

    @Test
    void readsBothWaysOfStoringBlockNames() throws IOException {
        long[] data = new long[256];
        for (int i = 0; i < 4096; i++) data[i / 16] |= (long) (i % 3) << i % 16 * 4;
        Map<String, Object> lit = Map.of("lit", "true"), before = TestWorld.chunk(2, 3, "minecraft:stone", 0), after = TestWorld.chunk(2, 3, "minecraft:stone", 0);
        before.put("sections", List.of(TestWorld.section(0, List.of(Map.of("Name", "minecraft:air"), Map.of("Name", "minecraft:furnace", "Properties", lit), Map.of("Name", "minecraft:stone")), data),
                TestWorld.section(1, List.of(Map.of("Name", "minecraft:stone")), null)));
        // as written by Minecraft 26.3
        after.put("sections", List.of(TestWorld.section(0, List.of(Map.of("", "minecraft:air"), Map.of("id", "minecraft:furnace", "properties", lit), Map.of("", "minecraft:stone")), data),
                TestWorld.section(1, List.of("minecraft:stone"), null)));
        assertArrayEquals(stripper.strip(Nbt.write(before), 2, 3), stripper.strip(Nbt.write(after), 2, 3));
        assertTrue(mentions(stripper.strip(Nbt.write(after), 2, 3), "furnace"));
    }

    @Test
    void skipsUnfinishedAndRejectsBrokenChunks() throws IOException {
        var chunk = TestWorld.chunk(2, 3, "minecraft:stone", 0);
        chunk.put("Status", "minecraft:noise");
        assertNull(stripper.strip(Nbt.write(chunk), 2, 3));
        byte[] good = Nbt.write(TestWorld.chunk(2, 3, "minecraft:stone", 0));
        assertThrows(IOException.class, () -> stripper.strip(good, 9, 9));
        assertThrows(IOException.class, () -> stripper.strip(Arrays.copyOf(good, good.length / 2), 2, 3));
        var random = new Random(2);
        for (int i = 0; i < 2000; i++) {
            byte[] bad = good.clone();
            for (int k = 0; k < 4; k++) bad[random.nextInt(bad.length)] = (byte) random.nextInt();
            try {
                stripper.strip(bad, 2, 3);
            } catch (IOException expected) {
                // anything but an IOException fails the test
            }
        }
    }

    @Test
    void readsLz4() throws IOException {
        byte[] data = Nbt.write(TestWorld.chunk(2, 3, "minecraft:stone", 0));
        byte[] noise = new byte[200_000];
        new Random(3).nextBytes(noise);
        for (byte[] input : List.of(data, noise, new byte[300_000])) {
            var packed = new ByteArrayOutputStream();
            try (var out = new net.jpountz.lz4.LZ4BlockOutputStream(packed)) {
                out.write(input);
            }
            assertArrayEquals(input, Lz4.decompress(packed.toByteArray()));
        }
    }
}
