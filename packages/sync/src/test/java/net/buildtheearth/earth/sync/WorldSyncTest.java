package net.buildtheearth.earth.sync;

import static org.junit.jupiter.api.Assertions.*;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

class WorldSyncTest {
    @TempDir
    Path folder;

    private final Map<List<Integer>, byte[]> map = new HashMap<>();
    private final List<Boolean> live = new ArrayList<>();
    private boolean offline;
    private TestWorld world;

    @BeforeEach
    void setUp() throws IOException {
        world = new TestWorld(folder.resolve("region"), 0, 0);
        for (int i = 0; i < 4; i++) world.put(i, TestWorld.chunk(i, 0, "minecraft:gold_block", 15 << 8), 1000);
        world.save();
    }

    /** Every call acts like a restarted server: nothing but the state files is kept. */
    private WorldSync.Progress pass() throws Exception {
        return new WorldSync(
                        "world",
                        folder.resolve("region"),
                        folder.resolve("state"),
                        new ChunkStripper(n -> n.endsWith("stone")),
                        (w, l, updates) -> {
                            if (offline) throw new IOException("offline");
                            live.add(l);
                            for (var u : ChunkBatch.decode(new ByteArrayInputStream(ChunkBatch.encode(updates)))) {
                                if (u.nbt() == null) map.remove(List.of(u.x(), u.z()));
                                else map.put(List.of(u.x(), u.z()), u.nbt());
                            }
                        },
                        new RateLimiter(0),
                        m -> {})
                .pass(60_000);
    }

    @Test
    void uploadsOnceThenOnlyRealChanges() throws Exception {
        assertEquals(new WorldSync.Progress(4, 0, 0), pass());
        assertEquals(0, pass().uploaded());

        world.put(1, TestWorld.chunk(1, 0, "minecraft:gold_block", 15 << 8), 2000); // saved again, nothing changed
        world.put(2, TestWorld.chunk(2, 0, "minecraft:iron_block", 15 << 8), 2000);
        world.save();
        assertEquals(1, pass().uploaded());
        assertEquals(List.of(false, true), live);
        assertTrue(new String(map.get(List.of(2, 0))).contains("iron"));
        assertEquals(0, pass().uploaded());
    }

    @Test
    void anUpdateOfThePluginSendsOnlyWhatTurnsOutDifferent() throws Exception {
        world.save();
        pass();
        // as if an older version had uploaded everything, but one chunk differently
        Path file = folder.resolve("state/r.0.0.state");
        var state = java.nio.ByteBuffer.wrap(java.nio.file.Files.readAllBytes(file));
        state.putInt(0, 1).putLong(20 + 2 * 12 + 4, 12345);
        java.nio.file.Files.write(file, state.array());
        live.clear();
        assertEquals(1, pass().uploaded());
        assertEquals(List.of(false), live, "in the background");
        assertEquals(0, pass().uploaded());
    }

    @Test
    void sendsAgainAfterAFailedUpload() throws Exception {
        offline = true;
        assertThrows(IOException.class, this::pass);
        offline = false;
        assertEquals(4, pass().uploaded());
        world.put(0, TestWorld.chunk(0, 0, "minecraft:iron_block", 15 << 8), 2000);
        world.save();
        offline = true;
        assertThrows(IOException.class, this::pass);
        offline = false;
        assertEquals(1, pass().uploaded());
    }

    @Test
    void looksAgainAtChunksSavedThisSecond() throws Exception {
        int now = (int) (System.currentTimeMillis() / 1000) + 5;
        world.put(0, TestWorld.chunk(0, 0, "minecraft:iron_block", 15 << 8), now);
        world.save();
        assertEquals(4, pass().uploaded());
        world.put(0, TestWorld.chunk(0, 0, "minecraft:coal_block", 15 << 8), now); // same second
        world.save();
        assertEquals(1, pass().uploaded());
    }

    @Test
    void removesDeletedChunksAndFiles() throws Exception {
        pass();
        world.put(3, null, 0);
        world.save();
        assertEquals(1, pass().uploaded());
        assertEquals(3, map.size());
        Files.delete(world.file);
        assertEquals(3, pass().uploaded());
        assertTrue(map.isEmpty());
        assertEquals(0, pass().uploaded());
    }

    @Test
    void keepsTheMapWhenTheDiskIsGone() throws Exception {
        List<Path> files = new ArrayList<>(List.of(world.file));
        for (int r = 1; r < 6; r++) {
            var w = new TestWorld(folder.resolve("region"), r, 0);
            w.put(0, TestWorld.chunk(r * 32, 0, "minecraft:gold_block", 15 << 8), 1000);
            w.save();
            files.add(w.file);
        }
        assertEquals(9, pass().uploaded());
        for (Path f : files) Files.delete(f);
        assertEquals(0, pass().uploaded());
        assertEquals(9, map.size());
    }

    @Test
    void skipsDamagedChunksButSendsTheRest() throws Exception {
        world.packed[1] = new byte[] {2, 1, 2, 3};
        world.save();
        assertEquals(3, pass().uploaded());
        world.put(1, TestWorld.chunk(1, 0, "minecraft:gold_block", 15 << 8), 1000);
        world.save();
        assertEquals(1, pass().uploaded());
    }
}
