package net.buildtheearth.earth.converter;

import static org.junit.jupiter.api.Assertions.*;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import net.buildtheearth.earth.converter.TileFiles.Cell;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class FarPicturesTest {
    @TempDir
    Path folder;

    private final Map<String, byte[]> written = new HashMap<>();
    private final FarPictures far = new FarPictures(Path.of("/"), new FarPictures.Writer() {
        @Override
        public String write(byte[] png) throws java.io.IOException {
            Path file = folder.resolve(written.size() + ".png");
            written.put(file.toString(), png);
            Files.write(file, png);
            return file.toString();
        }

        @Override
        public void keep(String uri) {}
    });

    private Cell cell(String name, int x, int z, BufferedImage map, byte[] view) throws Exception {
        Path file = folder.resolve(name);
        ImageIO.write(map, "png", file.toFile());
        return new Cell(name, "", file.toString(), 0, 0, x, z, view, new byte[0], null);
    }

    private BufferedImage read(String uri) throws Exception {
        return ImageIO.read(new ByteArrayInputStream(written.get(uri)));
    }

    @Test
    void averagesColoursAndKeepsHowMuchIsThere() throws Exception {
        BufferedImage map = new BufferedImage(512, 512, BufferedImage.TYPE_INT_ARGB);
        // the first 64 blocks: a quarter is there, half red and half blue
        for (int z = 0; z < 4; z++) for (int x = 0; x < 4; x++) map.setRGB(x, z, x < 2 ? 0xFFFF0000 : 0xFF0000FF);
        byte[] view = new byte[16 * 16 * 3];
        view[0] = (byte) 200;
        view[1] = 100;
        view[2] = 50;
        // in the last cell of the part before 0, shifted by 128 blocks, so that it reaches over the edge
        Cell a = cell("a", -TileFiles.CELL + 128, 0, map, view);
        var parts = far.parts(List.of(a));
        assertEquals(Set.of(-FarPictures.PART + ",0"), parts.keySet());
        BufferedImage part = read(parts.values().iterator().next());
        assertEquals(576, part.getWidth());
        assertEquals(0x3F_7F_00_7F, part.getRGB(512 - 64 + 2, 0));
        assertEquals(0, part.getRGB(512 - 64 + 3, 0));

        BufferedImage group = read(far.group(List.of(a)));
        int color = group.getRGB(128 - 4, 0);
        assertEquals(16, color >>> 24);
        assertEquals(0xC86432, color & 0xFFFFFF);
    }

    @Test
    void drawsAPartOnlyWhenItsCellsChanged() throws Exception {
        BufferedImage map = new BufferedImage(512, 512, BufferedImage.TYPE_INT_ARGB);
        Cell a = cell("a", 0, 0, map, new byte[768]), b = cell("b", FarPictures.PART, 0, map, new byte[768]);
        var first = far.parts(List.of(a, b));
        assertEquals(2, written.size());
        assertEquals(first, far.parts(List.of(a, b)));
        assertEquals(2, written.size());
        map.setRGB(0, 0, 0xFF00FF00);
        var second = far.parts(List.of(a, cell("c", FarPictures.PART, 0, map, new byte[768])));
        assertEquals(3, written.size());
        assertEquals(first.get("0,0"), second.get("0,0"));
        assertNotEquals(first, second);
    }
}
