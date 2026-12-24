package net.bteearth.store;

import net.bteearth.sync.ChunkBatch;
import net.bteearth.sync.RegionFile;

import java.io.IOException;
import java.nio.file.*;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.*;

/**
 * All uploaded chunks, kept as ordinary Minecraft worlds in FOLDER/WORLD_ID/region.
 * The worker reads them like any other world, and a better renderer can start over from them.
 */
public final class Archive {
    private final Path folder;

    public Archive(Path folder) {
        this.folder = folder;
    }

    public Path world(int id) {
        return folder.resolve(Integer.toString(id));
    }

    /**
     * Stores chunks and queues the affected tiles. The files are written before the caller commits,
     * so after a crash the plugin sends the same chunks again and nothing is lost.
     */
    public void store(Connection c, int world, List<ChunkBatch.Update> updates, boolean live) throws IOException, SQLException {
        Map<RegionFile.Position, List<ChunkBatch.Update>> byRegion = new TreeMap<>(Comparator.comparingInt(RegionFile.Position::x).thenComparingInt(RegionFile.Position::z));
        for (var u : updates) byRegion.computeIfAbsent(new RegionFile.Position(u.x() >> 5, u.z() >> 5), k -> new ArrayList<>()).add(u);

        Path regions = Files.createDirectories(world(world).resolve("region"));
        int now = (int) (System.currentTimeMillis() / 1000);
        for (var e : byRegion.entrySet()) {
            Database.lock(c, "region:" + world + ":" + e.getKey().fileName());
            Path file = regions.resolve(e.getKey().fileName());
            byte[][] packed = new byte[RegionFile.CHUNKS][];
            int[] timestamps = new int[RegionFile.CHUNKS];
            if (Files.exists(file)) try (RegionFile old = new RegionFile(file)) {
                for (int i = 0; i < RegionFile.CHUNKS; i++) if (old.has(i)) {
                    packed[i] = old.packed(i);
                    timestamps[i] = old.timestamp(i);
                }
            }
            for (var u : e.getValue()) {
                int i = (u.x() & 31) + 32 * (u.z() & 31);
                packed[i] = u.nbt() == null ? null : RegionFile.pack(u.nbt());
                timestamps[i] = now;
            }
            RegionFile.write(file, packed, timestamps);
        }
        Database.markDirty(c, world, updates.stream().map(u -> new int[]{u.x(), u.z()}).toList(), live);
    }
}
