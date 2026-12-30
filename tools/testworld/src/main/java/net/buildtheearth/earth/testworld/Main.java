package net.buildtheearth.earth.testworld;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * Usage: testworld FIXTURES_FOLDER OUTPUT_FOLDER
 *    or: testworld sync WORLD_FOLDER STATE_FOLDER MAP_URL TOKEN
 *    or: testworld load WORLD_FOLDER MAP_URL SECONDS FILE_WITH_ONE_TOKEN_PER_LINE
 *    or: testworld tower|clear WORLD_FOLDER BLOCK_X BLOCK_Z
 */
public final class Main {
    public static void main(String[] args) throws Exception {
        if (args.length == 5 && args[0].equals("sync")) {
            FakeServer.sync(Path.of(args[1]), Path.of(args[2]), args[3], args[4]);
            return;
        }
        if (args.length == 5 && args[0].equals("load")) {
            LoadTest.run(Path.of(args[1]), args[2], Integer.parseInt(args[3]), Files.readAllLines(Path.of(args[4])));
            return;
        }
        if (args.length == 4) {
            FakeServer.tower(
                    Path.of(args[1]), Integer.parseInt(args[2]), Integer.parseInt(args[3]), args[0].equals("tower"));
            return;
        }
        Path fixtures = Path.of(args[0]), out = Path.of(args[1]);
        ResourcePackGenerator.generate(out.resolve("resourcepack"));
        Elevation elevation = new Elevation(fixtures.resolve("elevation"));
        List<Path> areas;
        try (var files = Files.list(fixtures)) {
            areas = files.filter(f -> f.toString().endsWith(".geojson"))
                    .sorted()
                    .toList();
        }
        for (Path file : areas) {
            long start = System.nanoTime();
            JsonObject area = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            new AreaBuilder(area, elevation).build(out.resolve("world/region"));
            System.out.printf(
                    "%s built in %.1f s%n", area.get("name").getAsString(), (System.nanoTime() - start) / 1e9);
        }
    }
}
