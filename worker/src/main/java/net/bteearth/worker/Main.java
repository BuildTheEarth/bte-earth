package net.bteearth.worker;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Usage: worker WORLD_FOLDER OUTPUT_FOLDER RESOURCE_PACK... [--region X,Z] */
public final class Main {
    public static void main(String[] args) throws Exception {
        List<Path> paths = new ArrayList<>();
        String region = null;
        for (int i = 0; i < args.length; i++) {
            if (args[i].equals("--region")) region = args[++i];
            else paths.add(Path.of(args[i]));
        }
        if (paths.size() < 3) {
            System.err.println("Usage: worker WORLD_FOLDER OUTPUT_FOLDER RESOURCE_PACK... [--region X,Z]");
            System.exit(2);
        }
        BlockWorld world = new BlockWorld(paths.get(0), paths.subList(2, paths.size()));
        String only = region;
        var regions = world.regions().stream().filter(r -> only == null || only.equals(r.getX() + "," + r.getY())).toList();
        int threads = Runtime.getRuntime().availableProcessors();
        long start = System.nanoTime();
        TilesetBuilder builder = new TilesetBuilder(world, paths.get(1));
        builder.build(regions, threads);
        double seconds = (System.nanoTime() - start) / 1e9, km2 = regions.size() * 0.512 * 0.512;

        System.out.printf("%d regions (%.2f million blocks of ground) in %.1f s on %d threads%n", regions.size(), km2, seconds, threads);
        System.out.println("level  tiles      quads      MB  MB/km2  ms/tile");
        long bytes = 0;
        for (int i = 0; i < TilesetBuilder.LEVELS; i++) {
            var s = builder.stats[i];
            long tiles = Math.max(1, s.tiles.sum());
            bytes += s.bytes.sum();
            System.out.printf("%5d %6d %10d %7.2f %7.2f %8.0f%n", i, s.tiles.sum(), s.quads.sum(), s.bytes.sum() / 1e6, s.bytes.sum() / 1e6 / km2, s.nanos.sum() / 1e6 / tiles);
        }
        System.out.printf("total %.2f MB, %.2f MB/km2, %.1f core-seconds/km2%n", bytes / 1e6, bytes / 1e6 / km2, seconds * threads / km2);
        System.exit(0); // BlueMap keeps background threads alive
    }
}
