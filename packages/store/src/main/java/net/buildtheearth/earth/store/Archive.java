package net.buildtheearth.earth.store;

import java.io.IOException;
import java.nio.file.*;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.*;
import net.buildtheearth.earth.sync.ChunkBatch;
import net.buildtheearth.earth.sync.RegionFile;

/**
 * All uploaded chunks, kept as ordinary Minecraft worlds in FOLDER/WORLD_ID/region.
 * The converter reads them like any other world, and a better renderer can start over from them.
 */
public final class Archive {
    private final Path folder;

    public Archive(Path folder) {
        this.folder = folder;
    }

    public Path world(int id) {
        return folder.resolve(Integer.toString(id));
    }

    private Path region(int world, RegionFile.Position p) {
        return world(world).resolve("region").resolve(p.fileName());
    }

    /** Answers whether chunks exist, reading each region file once. Thread-safe; use it for one job only, because it remembers. */
    public final class Presence {
        private static final BitSet NONE = new BitSet();
        private final Map<String, BitSet> known = new java.util.concurrent.ConcurrentHashMap<>();

        public boolean has(int world, int chunkX, int chunkZ) throws IOException {
            var p = new RegionFile.Position(chunkX >> 5, chunkZ >> 5);
            String key = world + "/" + p.fileName();
            BitSet chunks = known.get(key);
            if (chunks == null) {
                chunks = NONE;
                try (RegionFile f = new RegionFile(region(world, p))) {
                    chunks = new BitSet();
                    for (int i = 0; i < RegionFile.CHUNKS; i++) chunks.set(i, f.has(i));
                } catch (NoSuchFileException ignored) {
                    // no chunks here
                }
                known.put(key, chunks);
            }
            return chunks.get((chunkX & 31) + 32 * (chunkZ & 31));
        }
    }

    /**
     * Stores chunks and queues the affected tiles. The files are written before the caller commits,
     * so after a crash the plugin sends the same chunks again and nothing is lost.
     */
    public void store(Connection c, int world, List<ChunkBatch.Update> updates, boolean live)
            throws IOException, SQLException {
        Map<RegionFile.Position, List<ChunkBatch.Update>> byRegion =
                new TreeMap<>(Comparator.comparingInt(RegionFile.Position::x).thenComparingInt(RegionFile.Position::z));
        for (var u : updates)
            byRegion.computeIfAbsent(new RegionFile.Position(u.x() >> 5, u.z() >> 5), k -> new ArrayList<>())
                    .add(u);

        Path regions = Files.createDirectories(world(world).resolve("region"));
        List<int[]> appeared = new ArrayList<>();
        int now = (int) (System.currentTimeMillis() / 1000);
        for (var e : byRegion.entrySet()) {
            Database.lock(c, "region:" + world + ":" + e.getKey().fileName());
            Path file = regions.resolve(e.getKey().fileName());
            byte[][] packed = new byte[RegionFile.CHUNKS][];
            int[] timestamps = new int[RegionFile.CHUNKS];
            if (Files.exists(file))
                try (RegionFile old = new RegionFile(file)) {
                    for (int i = 0; i < RegionFile.CHUNKS; i++)
                        if (old.has(i)) {
                            packed[i] = old.packed(i);
                            timestamps[i] = old.timestamp(i);
                        }
                }
            for (var u : e.getValue()) {
                int i = (u.x() & 31) + 32 * (u.z() & 31);
                if (packed[i] == null != (u.nbt() == null)) appeared.add(new int[] {u.x(), u.z()});
                packed[i] = u.nbt() == null ? null : RegionFile.pack(u.nbt());
                timestamps[i] = now;
            }
            RegionFile.write(file, packed, timestamps);
        }
        Database.markDirty(
                c, world, updates.stream().map(u -> new int[] {u.x(), u.z()}).toList(), live);
        if (!appeared.isEmpty()) markOthers(c, world, appeared, live);
    }

    /** A new or deleted chunk can hide or uncover chunks of other worlds at the same place. */
    private void markOthers(Connection c, int world, List<int[]> chunks, boolean live)
            throws IOException, SQLException {
        Database.World self = Database.findWorld(c, world);
        Presence presence = new Presence();
        for (Database.World other : Database.worlds(c))
            if (other.id() != world) {
                Map<Long, int[]> affected = new HashMap<>();
                int dx = self.offsetX() - other.offsetX(), dz = self.offsetZ() - other.offsetZ();
                for (int[] k : chunks) // worlds can be shifted by part of a chunk, so one chunk can touch four
                for (int x = Math.floorDiv(k[0] * 16 + dx, 16); x <= Math.floorDiv(k[0] * 16 + 15 + dx, 16); x++)
                        for (int z = Math.floorDiv(k[1] * 16 + dz, 16);
                                z <= Math.floorDiv(k[1] * 16 + 15 + dz, 16);
                                z++)
                            if (presence.has(other.id(), x, z))
                                affected.put((long) x << 32 | z & 0xFFFFFFFFL, new int[] {x, z});
                if (!affected.isEmpty()) Database.markDirty(c, other.id(), affected.values(), live);
            }
    }
}
