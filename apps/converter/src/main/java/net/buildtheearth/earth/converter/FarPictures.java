package net.buildtheearth.earth.converter;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import net.buildtheearth.earth.converter.TileFiles.Cell;

/**
 * Pictures from above of many cells at once, for the view from far away. They are made from the pictures of the cells, so nothing has to be converted for them.
 * A pixel has the average colour of what is there, and its opacity tells how much of it is covered.
 */
final class FarPictures {
    /** Blocks per side of a part of a group, and per pixel of its picture. */
    static final int PART = TileFiles.CELL * 8, PART_BLOCKS = 64;
    /** Blocks per pixel of the picture of a whole group. */
    static final int GROUP_BLOCKS = 1024;
    /** Small versions of cells and names of parts to remember: about 50 MB. */
    private static final int REMEMBERED = 3000;

    interface Writer {
        /** @return the name of the file */
        String write(byte[] png) throws IOException;

        /** Called for a file from before that is used again, so that a cleanup does not delete it. */
        void keep(String uri) throws IOException;
    }

    /** Colours that add up in the pixels they touch. */
    private static final class Canvas {
        final int size;
        /** Red, green, blue and how many were added. */
        final float[] sums;

        /** Cells may be shifted by any distance, so some reach over the far edges. */
        Canvas(int blocks, int perPixel) {
            size = (blocks + TileFiles.CELL) / perPixel;
            sums = new float[size * size * 4];
        }

        void add(int x, int z, int rgb, float share) {
            int i = (z * size + x) * 4;
            for (int c = 0; c < 3; c++) sums[i + c] += (rgb >> 16 - 8 * c & 255) * share;
            sums[i + 3] += share;
        }

        byte[] png() throws IOException {
            BufferedImage image = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
            for (int i = 0; i < size * size; i++) {
                float share = sums[i * 4 + 3];
                if (share <= 0) continue;
                int color = Math.max(1, Math.min(255, Math.round(share * 255)));
                for (int c = 0; c < 3; c++) color = color << 8 | Math.min(255, Math.round(sums[i * 4 + c] / share));
                image.setRGB(i % size, i / size, color);
            }
            ByteArrayOutputStream png = new ByteArrayOutputStream();
            ImageIO.write(image, "png", png);
            return png.toByteArray();
        }
    }

    private static final class Recent<V> extends LinkedHashMap<String, V> {
        Recent() {
            super(100, 0.75f, true);
        }

        @Override
        protected boolean removeEldestEntry(Map.Entry<String, V> eldest) {
            return size() > REMEMBERED;
        }
    }

    private final Path folder;
    private final Writer writer;
    private final Map<String, int[]> small = new Recent<>();
    private final Map<String, String> parts = new Recent<>();

    FarPictures(Path folder, Writer writer) {
        this.folder = folder;
        this.writer = writer;
    }

    /** @return the pictures of the parts of a group that have something, by the block position of their corner (x,z) */
    synchronized Map<String, String> parts(List<Cell> cells) throws IOException {
        SortedMap<String, List<Cell>> byPart = new TreeMap<>();
        for (Cell c : cells)
            byPart.computeIfAbsent(
                            Math.floorDiv(c.x(), PART) * PART + "," + Math.floorDiv(c.z(), PART) * PART,
                            k -> new ArrayList<>())
                    .add(c);
        Map<String, String> out = new TreeMap<>();
        for (var e : byPart.entrySet()) {
            StringJoiner content = new StringJoiner(" ", e.getKey() + ":", "");
            for (Cell c : e.getValue()) content.add(c.x() + "," + c.z() + "," + c.map());
            String known = parts.get(content.toString());
            if (known != null) writer.keep(known);
            if (known == null || !Files.exists(folder.resolve(known)))
                parts.put(content.toString(), known = writer.write(part(e.getKey(), e.getValue())));
            out.put(e.getKey(), known);
        }
        return out;
    }

    private byte[] part(String corner, List<Cell> cells) throws IOException {
        int left = Integer.parseInt(corner.split(",")[0]),
                top = Integer.parseInt(corner.split(",")[1]),
                n = TileFiles.CELL / PART_BLOCKS;
        Canvas canvas = new Canvas(PART, PART_BLOCKS);
        for (Cell c : cells) {
            int[] pixels = small(c.map(), n);
            int dx = (c.x() - left) / PART_BLOCKS, dz = (c.z() - top) / PART_BLOCKS;
            for (int i = 0; i < n * n; i++)
                if (pixels[i] != 0) canvas.add(dx + i % n, dz + i / n, pixels[i], (pixels[i] >>> 24) / 255f);
        }
        return canvas.png();
    }

    /** A cell's picture with n x n pixels. */
    private int[] small(String map, int n) throws IOException {
        int[] out = small.get(map);
        if (out != null) return out;
        BufferedImage image;
        try (var in = Files.newInputStream(folder.resolve(map))) {
            image = ImageIO.read(in);
        } catch (NoSuchFileException e) {
            return new int[n * n]; // the cell is made again soon
        }
        out = new int[n * n];
        int size = image.getWidth(), each = size / n;
        int[] all = image.getRGB(0, 0, size, size, null, 0, size);
        for (int i = 0; i < out.length; i++) {
            int r = 0, g = 0, b = 0, count = 0;
            for (int k = 0; k < each * each; k++) {
                int color = all[(i / n * each + k / each) * size + i % n * each + k % each];
                if (color >>> 24 == 0) continue;
                count++;
                r += color >> 16 & 255;
                g += color >> 8 & 255;
                b += color & 255;
            }
            if (count > 0)
                out[i] = Math.max(1, 255 * count / (each * each)) << 24 | r / count << 16 | g / count << 8 | b / count;
        }
        small.put(map, out);
        return out;
    }

    /** The picture of a whole group, from the small pictures in its list of cells. */
    String group(List<Cell> cells) throws IOException {
        int left = cells.getFirst().groupX() * TileFiles.GROUP,
                top = cells.getFirst().groupZ() * TileFiles.GROUP;
        Canvas canvas = new Canvas(TileFiles.GROUP, GROUP_BLOCKS);
        for (Cell c : cells) {
            int n = (int) Math.sqrt(c.view().length / 3.0), blocks = TileFiles.CELL / n, each = GROUP_BLOCKS / blocks;
            byte[] v = c.view();
            for (int i = 0; i < n * n; i++)
                if (v[i * 3] != 0)
                    canvas.add(
                            (c.x() - left + i % n * blocks) / GROUP_BLOCKS,
                            (c.z() - top + i / n * blocks) / GROUP_BLOCKS,
                            (v[i * 3] & 255) << 16 | (v[i * 3 + 1] & 255) << 8 | v[i * 3 + 2] & 255,
                            1f / (each * each));
        }
        return writer.write(canvas.png());
    }
}
