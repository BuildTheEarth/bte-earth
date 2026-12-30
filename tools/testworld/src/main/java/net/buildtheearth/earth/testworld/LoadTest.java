package net.buildtheearth.earth.testworld;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import net.buildtheearth.earth.sync.*;

/**
 * Many servers at once. Each uploads copies of a world as fast as the map accepts them, as in a first sync,
 * and meanwhile saves a small edit every five seconds.
 */
final class LoadTest {
    /** Blocks between the worlds, so that they do not overlap. */
    private static final int APART = 16384;

    private static final int BATCH = 200;

    private LoadTest() {}

    static void run(Path world, String url, int seconds, List<String> tokens) throws Exception {
        List<List<ChunkBatch.Update>> batches = new ArrayList<>();
        var stripper = new ChunkStripper(FakeServer::solid);
        try (var files = Files.list(world.resolve("region"))) {
            for (Path f : files.filter(f -> f.toString().endsWith(".mca"))
                    .sorted()
                    .limit(4)
                    .toList()) {
                var p = RegionFile.Position.of(f);
                List<ChunkBatch.Update> batch = new ArrayList<>();
                try (RegionFile r = new RegionFile(f)) {
                    for (int c = 0; c < RegionFile.CHUNKS; c++)
                        if (r.has(c)) {
                            int x = p.x() * 32 + (c & 31), z = p.z() * 32 + (c >> 5);
                            batch.add(new ChunkBatch.Update(x, z, stripper.strip(r.chunk(c), x, z)));
                            if (batch.size() == BATCH || c == RegionFile.CHUNKS - 1) {
                                batches.add(batch);
                                batch = new ArrayList<>();
                            }
                        }
                }
            }
        }
        long end = System.nanoTime() + seconds * 1_000_000_000L;
        LongAdder chunks = new LongAdder(), bytes = new LongAdder();
        AtomicInteger failed = new AtomicInteger();
        List<Double> first = Collections.synchronizedList(new ArrayList<>()),
                live = Collections.synchronizedList(new ArrayList<>());
        try (ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < tokens.size(); i++) {
                int n = i;
                HttpUploader uploader = new HttpUploader(url, tokens.get(i), new RateLimiter(0));
                uploader.register("world", n % 10 * APART, 0, n / 10 * APART);
                pool.submit(() -> {
                    for (int k = n; System.nanoTime() < end; k++) {
                        List<ChunkBatch.Update> batch =
                                shifted(batches.get(k % batches.size()), k / batches.size() % 20);
                        if (send(uploader, false, batch, first, failed)) {
                            chunks.add(batch.size());
                            bytes.add(ChunkBatch.encode(batch).length);
                        }
                    }
                });
                pool.submit(() -> {
                    Thread.sleep(n * 5000L / tokens.size());
                    for (int k = 0; System.nanoTime() < end; k++) {
                        send(uploader, true, batches.get(k % batches.size()).subList(0, 4), live, failed);
                        Thread.sleep(5000);
                    }
                    return null;
                });
            }
        }
        System.out.printf(
                Locale.ROOT,
                "%d servers for %d s: %.0f chunks/s, %.1f MB/s, %d failed%n",
                tokens.size(),
                seconds,
                chunks.sum() / (double) seconds,
                bytes.sum() / 1e6 / seconds,
                failed.get());
        System.out.println("first sync, 200 chunks: " + times(first));
        System.out.println("edits, 4 chunks:        " + times(live));
    }

    private static List<ChunkBatch.Update> shifted(List<ChunkBatch.Update> batch, int regions) {
        return batch.stream()
                .map(u -> {
                    byte[] nbt = u.nbt().clone();
                    byte[] name = "\0\4xPos"
                            .getBytes(StandardCharsets.ISO_8859_1); // the map checks the position inside the chunk too
                    for (int i = 0; ; i++)
                        if (Arrays.equals(nbt, i, i + name.length, name, 0, name.length)) {
                            ByteBuffer.wrap(nbt).putInt(i + name.length, u.x() + regions * 32);
                            return new ChunkBatch.Update(u.x() + regions * 32, u.z(), nbt);
                        }
                })
                .toList();
    }

    private static boolean send(
            HttpUploader uploader,
            boolean live,
            List<ChunkBatch.Update> batch,
            List<Double> times,
            AtomicInteger failed) {
        long start = System.nanoTime();
        try {
            uploader.upload("world", live, batch);
            times.add((System.nanoTime() - start) / 1e9);
            return true;
        } catch (IOException | InterruptedException e) {
            if (failed.incrementAndGet() <= 3) System.out.println("Failed: " + e);
            return false;
        }
    }

    private static String times(List<Double> seconds) {
        if (seconds.isEmpty()) return "none";
        double[] s = seconds.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        return String.format(
                Locale.ROOT,
                "%d uploads, %.2f s middle, %.2f s slowest 5%%, %.2f s slowest",
                s.length,
                s[s.length / 2],
                s[(int) (s.length * 0.95)],
                s[s.length - 1]);
    }
}
