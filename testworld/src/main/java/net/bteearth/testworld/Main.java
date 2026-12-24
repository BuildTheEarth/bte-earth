package net.bteearth.testworld;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/** Usage: testworld FIXTURES_FOLDER OUTPUT_FOLDER */
public final class Main {
    public static void main(String[] args) throws Exception {
        Path fixtures = Path.of(args[0]), out = Path.of(args[1]);
        ResourcePackGenerator.generate(out.resolve("resourcepack"));
        Elevation elevation = new Elevation(fixtures.resolve("elevation"));
        List<Path> areas;
        try (var files = Files.list(fixtures)) {
            areas = files.filter(f -> f.toString().endsWith(".geojson")).sorted().toList();
        }
        for (Path file : areas) {
            long start = System.nanoTime();
            JsonObject area = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            new AreaBuilder(area, elevation).build(out.resolve("world/region"));
            System.out.printf("%s built in %.1f s%n", area.get("name").getAsString(), (System.nanoTime() - start) / 1e9);
        }
    }
}
