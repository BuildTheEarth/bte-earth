package net.buildtheearth.earth.converter;

import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;
import javax.imageio.ImageIO;

/**
 * All block textures in one image: 16-pixel squares, 32 per row, in material order.
 * After them come versions without holes of the see-through ones, whose colours distant solid cells have, and a white square for those cells.
 */
final class TextureAtlas {
    static final int TILE = 16, COLUMNS = 32;

    /** For each texture, the index of its version without holes. */
    final int[] solid;
    /** Index of the white square. */
    final int white;

    final int rows;
    final byte[] png;
    /** Average colour by atlas index. */
    final int[] average;

    TextureAtlas(List<Texture> textures) throws IOException {
        solid = new int[textures.size()];
        int count = textures.size();
        for (int i = 0; i < solid.length; i++)
            solid[i] = textures.get(i).getColorStraight().a > 0.999f
                            && !textures.get(i).isHalfTransparent()
                    ? i
                    : count++;
        white = count++;
        // power-of-two height, so the browser can build clean smaller versions of every square
        rows = Math.max(1, Integer.highestOneBit((count - 1) / COLUMNS) * 2);
        BufferedImage atlas = new BufferedImage(COLUMNS * TILE, rows * TILE, BufferedImage.TYPE_INT_ARGB);
        for (int i = 0; i < textures.size(); i++) {
            draw(atlas, i, textures.get(i));
            if (solid[i] != i) fill(atlas, i, solid[i]);
        }
        for (int i = 0; i < TILE * TILE; i++)
            atlas.setRGB(white % COLUMNS * TILE + i % TILE, white / COLUMNS * TILE + i / TILE, 0xFFFFFFFF);
        average = new int[count];
        for (int i = 0; i < count; i++) {
            int r = 0, g = 0, b = 0;
            for (int k = 0; k < TILE * TILE; k++) {
                int c = atlas.getRGB(i % COLUMNS * TILE + k % TILE, i / COLUMNS * TILE + k / TILE);
                r += c >> 16 & 255;
                g += c >> 8 & 255;
                b += c & 255;
            }
            average[i] = r / 256 << 16 | g / 256 << 8 | b / 256;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(atlas, "png", out);
        png = out.toByteArray();
    }

    /** Fills holes with a darker shade, as if looking into the leaves behind them. */
    private static void fill(BufferedImage atlas, int from, int to) {
        long r = 0, g = 0, b = 0, weight = 0;
        for (int i = 0; i < TILE * TILE; i++) {
            int c = atlas.getRGB(from % COLUMNS * TILE + i % TILE, from / COLUMNS * TILE + i / TILE), a = c >>> 24;
            r += (long) a * (c >> 16 & 255);
            g += (long) a * (c >> 8 & 255);
            b += (long) a * (c & 255);
            weight += a;
        }
        weight = Math.max(1, weight);
        int back = Shade.scale((int) (r / weight) << 16 | (int) (g / weight) << 8 | (int) (b / weight), 0.55f);
        for (int i = 0; i < TILE * TILE; i++) {
            int c = atlas.getRGB(from % COLUMNS * TILE + i % TILE, from / COLUMNS * TILE + i / TILE), a = c >>> 24;
            // translucent blocks such as water show their own colour, only real holes show the back
            int out = a > 8 ? c & 0xFFFFFF : back;
            atlas.setRGB(to % COLUMNS * TILE + i % TILE, to / COLUMNS * TILE + i / TILE, 0xFF000000 | out);
        }
    }

    private static void draw(BufferedImage atlas, int index, Texture texture) throws IOException {
        BufferedImage source = texture.getTextureImage();
        int side = source.getWidth(); // animated textures are vertical strips; use the first frame
        BufferedImage tile = new BufferedImage(TILE, TILE, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = tile.createGraphics();
        g.setRenderingHint(
                RenderingHints.KEY_INTERPOLATION,
                side > TILE
                        ? RenderingHints.VALUE_INTERPOLATION_BILINEAR
                        : RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR);
        g.drawImage(source, 0, 0, TILE, TILE, 0, 0, side, Math.min(side, source.getHeight()), null);
        g.dispose();
        var c = texture.getColorStraight();
        int fill = 1 << 24 | (int) (c.r * 255) << 16 | (int) (c.g * 255) << 8 | (int) (c.b * 255);
        for (int y = 0; y < TILE; y++)
            for (int x = 0; x < TILE; x++) {
                int argb = tile.getRGB(x, y);
                // give invisible pixels the average colour so they do not darken distant textures
                atlas.setRGB(index % COLUMNS * TILE + x, index / COLUMNS * TILE + y, argb >>> 24 == 0 ? fill : argb);
            }
    }
}
