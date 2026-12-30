package net.buildtheearth.earth.sync;

import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.*;
import java.util.function.Consumer;

/** Finds chunks of one world that changed since they were last uploaded, and uploads them. Used by one thread at a time. */
public final class WorldSync {
    private static final int BATCH_BYTES = 16 << 20;
    /** A chunk can be saved twice within the second its timestamp shows, so very recent saves are looked at again. */
    private static final int SETTLE_SECONDS = 2;

    /** @param uploaded chunks sent, including removed ones
     *  @param waiting region files not uploaded for the first time yet
     *  @param unreadable chunks that stay missing from the map because they are damaged or in an unknown format */
    public record Progress(int uploaded, int waiting, int unreadable) {}

    private final String name;
    private final Path regions, states;
    private final ChunkStripper stripper;
    private final Uploader uploader;
    private final RateLimiter disk;
    private final Consumer<String> log;
    /** Modified time and size of every region file already handled. */
    private final Map<RegionFile.Position, long[]> known = new HashMap<>();

    private final Map<RegionFile.Position, Integer> unreadable = new HashMap<>();
    private final Set<String> reported = new HashSet<>();

    /**
     * @param regions the world's folder of .mca files; it is only ever read
     * @param states  folder for this world's upload state
     */
    public WorldSync(
            String name,
            Path regions,
            Path states,
            ChunkStripper stripper,
            Uploader uploader,
            RateLimiter disk,
            Consumer<String> log)
            throws IOException {
        this.name = name;
        this.regions = regions;
        this.states = Files.createDirectories(states);
        this.stripper = stripper;
        this.uploader = uploader;
        this.disk = disk;
        this.log = log;
        try (DirectoryStream<Path> files = Files.newDirectoryStream(states, "*.state")) {
            for (Path f : files) {
                var p = RegionFile.Position.of(
                        Path.of(f.getFileName().toString().replace(".state", ".mca")));
                if (p != null) known.put(p, RegionState.fileInfo(f));
            }
        }
    }

    /**
     * Uploads all recent changes, then continues the first sync until the time is up.
     * Safe to stop or fail at any point: only confirmed uploads are remembered.
     */
    public Progress pass(long maxMillis) throws IOException, InterruptedException {
        long end = System.currentTimeMillis() + maxMillis;
        record Found(Path file, RegionFile.Position position, long modified, long size) {}
        List<Found> changed = new ArrayList<>(), fresh = new ArrayList<>();
        Set<RegionFile.Position> present = new HashSet<>();
        try (DirectoryStream<Path> files = Files.newDirectoryStream(regions, "r.*.mca")) {
            for (Path f : files) {
                var p = RegionFile.Position.of(f);
                if (p == null) continue;
                BasicFileAttributes a;
                try {
                    a = Files.readAttributes(f, BasicFileAttributes.class);
                } catch (NoSuchFileException e) {
                    continue;
                }
                present.add(p);
                if (a.size() == 0) continue; // just created
                Found found = new Found(f, p, a.lastModifiedTime().toMillis(), a.size());
                long[] before = known.get(p);
                if (before == null || before[0] < 0) fresh.add(found);
                else if (before[0] != found.modified || before[1] != found.size) changed.add(found);
            }
        }

        int uploaded = 0;
        for (Found f : changed) uploaded += handle(f.file, f.position, f.modified, f.size, true);
        uploaded += removeMissing(present);
        fresh.sort(Comparator.comparingLong(Found::modified).reversed()); // latest work first
        int done = 0;
        for (Found f : fresh) {
            if (System.currentTimeMillis() >= end) break;
            uploaded += handle(f.file, f.position, f.modified, f.size, false);
            done++;
        }
        return new Progress(
                uploaded,
                fresh.size() - done,
                unreadable.values().stream().mapToInt(Integer::intValue).sum());
    }

    private Path stateFile(RegionFile.Position p) {
        return states.resolve(p.fileName().replace(".mca", ".state"));
    }

    private int handle(Path file, RegionFile.Position p, long modified, long size, boolean live)
            throws IOException, InterruptedException {
        RegionState state = RegionState.load(stateFile(p));
        state.modified = state.size = 0;
        Batch batch = new Batch(state, stateFile(p), live);
        boolean complete = true;
        int bad = 0;
        try (RegionFile region = new RegionFile(file)) {
            long now = System.currentTimeMillis() / 1000;
            for (int c = 0; c < RegionFile.CHUNKS; c++) {
                int x = p.x() * 32 + (c & 31), z = p.z() * 32 + (c >> 5);
                if (!region.has(c)) {
                    if (state.hashes[c] != 0) batch.add(c, 0, 0, new ChunkBatch.Update(x, z, null));
                    continue;
                }
                int saved = region.timestamp(c);
                if (saved == state.saved[c] && saved != 0) continue;
                byte[] stripped;
                try {
                    byte[] nbt = region.chunk(c);
                    disk.use(nbt.length / 4); // roughly its size on disk
                    stripped = stripper.strip(nbt, x, z);
                } catch (IOException e) {
                    complete = false; // usually a save in progress; the next pass tries again
                    if (now - saved > 120) {
                        bad++;
                        if (reported.add("unreadable"))
                            log.accept("Some chunks of " + name
                                    + " cannot be read and will be missing from the map. The first is chunk " + x + ", "
                                    + z + ": " + e.getMessage());
                    }
                    continue;
                }
                boolean settled = now - saved >= SETTLE_SECONDS;
                complete &= settled;
                int remember = settled ? saved : 0;
                long hash = stripped == null ? 0 : RegionState.hash(stripped);
                if (hash == state.hashes[c]) state.saved[c] = remember;
                else batch.add(c, remember, hash, new ChunkBatch.Update(x, z, stripped));
            }
        } catch (NoSuchFileException e) {
            return 0;
        }
        if (bad > 0) unreadable.put(p, bad);
        else unreadable.remove(p);
        batch.send();
        if (complete) {
            state.modified = modified;
            state.size = size;
        }
        state.save(stateFile(p));
        known.put(p, new long[] {state.modified, state.size});
        return batch.uploaded;
    }

    /** Region files that were deleted, for example to regenerate an area. */
    private int removeMissing(Set<RegionFile.Position> present) throws IOException, InterruptedException {
        List<RegionFile.Position> missing =
                known.keySet().stream().filter(p -> !present.contains(p)).toList();
        if (missing.isEmpty()) return 0;
        // A disk that is not mounted must not wipe the map.
        if (missing.size() > 4 && missing.size() * 2 > known.size()) {
            if (reported.add("missing"))
                log.accept(missing.size() + " of " + known.size() + " region files of " + name
                        + " are gone. Nothing is removed from the map until most are back.");
            return 0;
        }
        int removed = 0;
        for (var p : missing) {
            RegionState state = RegionState.load(stateFile(p));
            Batch batch = new Batch(state, stateFile(p), true);
            for (int c = 0; c < RegionFile.CHUNKS; c++)
                if (state.hashes[c] != 0)
                    batch.add(c, 0, 0, new ChunkBatch.Update(p.x() * 32 + (c & 31), p.z() * 32 + (c >> 5), null));
            batch.send();
            Files.deleteIfExists(stateFile(p));
            known.remove(p);
            unreadable.remove(p);
            removed += batch.uploaded;
        }
        return removed;
    }

    /** Collects chunks and updates the region's state once they are confirmed. */
    private final class Batch {
        private final RegionState state;
        private final Path stateFile;
        private final boolean live;
        private final List<ChunkBatch.Update> updates = new ArrayList<>();
        private final List<long[]> after = new ArrayList<>();
        private int bytes, uploaded;

        Batch(RegionState state, Path stateFile, boolean live) {
            this.state = state;
            this.stateFile = stateFile;
            this.live = live;
        }

        void add(int chunk, int saved, long hash, ChunkBatch.Update update) throws IOException, InterruptedException {
            updates.add(update);
            after.add(new long[] {chunk, saved, hash});
            bytes += update.nbt() == null ? 0 : update.nbt().length;
            if (bytes >= BATCH_BYTES) {
                send();
                state.save(stateFile);
            }
        }

        void send() throws IOException, InterruptedException {
            if (updates.isEmpty()) return;
            uploader.upload(name, live, updates);
            for (long[] a : after) {
                state.saved[(int) a[0]] = (int) a[1];
                state.hashes[(int) a[0]] = a[2];
            }
            uploaded += updates.size();
            updates.clear();
            after.clear();
            bytes = 0;
        }
    }
}
