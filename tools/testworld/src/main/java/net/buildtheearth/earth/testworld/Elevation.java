package net.buildtheearth.earth.testworld;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import javax.imageio.ImageIO;

/** Bilinear elevation lookup in downloaded Terrarium tiles. */
final class Elevation {
    private static final int ZOOM = 14;
    private final Path folder;
    private final Map<Long, BufferedImage> tiles = new HashMap<>();

    Elevation(Path folder) {
        this.folder = folder;
    }

    double at(double lon, double lat) {
        double scale = 256 * (1 << ZOOM), rad = Math.toRadians(lat);
        double px = (lon + 180) / 360 * scale - 0.5;
        double py = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * scale - 0.5;
        long x = (long) Math.floor(px), y = (long) Math.floor(py);
        double fx = px - x, fy = py - y;
        return (pixel(x, y) * (1 - fx) + pixel(x + 1, y) * fx) * (1 - fy)
                + (pixel(x, y + 1) * (1 - fx) + pixel(x + 1, y + 1) * fx) * fy;
    }

    private double pixel(long x, long y) {
        BufferedImage tile = tiles.computeIfAbsent((x >> 8) << 32 | (y >> 8), k -> {
            try {
                return ImageIO.read(folder.resolve(ZOOM + "_" + (k >> 32) + "_" + (k & 0xFFFFFFFFL) + ".png")
                        .toFile());
            } catch (IOException e) {
                throw new UncheckedIOException("Missing elevation tile; run tools/dev/fetch-fixtures.mjs", e);
            }
        });
        int rgb = tile.getRGB((int) (x & 255), (int) (y & 255));
        return (rgb >> 16 & 255) * 256 + (rgb >> 8 & 255) + (rgb & 255) / 256.0 - 32768;
    }
}
