package net.bteearth.worker;

import de.bluecolored.bluemap.core.resources.pack.resourcepack.texture.Texture;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;

/** All block textures in one image: 16-pixel squares, 32 per row, in material order. */
final class TextureAtlas {
    static final int TILE = 16, COLUMNS = 32;

    /** Index of the plain white texture used by coloured cells. */
    final int plain;
    final int rows;
    final byte[] png;

    TextureAtlas(List<Texture> textures) throws IOException {
        plain = textures.size();
        // power-of-two height, so the browser can build clean smaller versions of every square
        rows = Math.max(1, Integer.highestOneBit(plain / COLUMNS) * 2);
        BufferedImage atlas = new BufferedImage(COLUMNS * TILE, rows * TILE, BufferedImage.TYPE_INT_ARGB);
        for (int i = 0; i < textures.size(); i++) draw(atlas, i, textures.get(i));
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) atlas.setRGB(plain % COLUMNS * TILE + x, plain / COLUMNS * TILE + y, -1);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(atlas, "png", out);
        png = out.toByteArray();
    }

    private static void draw(BufferedImage atlas, int index, Texture texture) throws IOException {
        BufferedImage source = texture.getTextureImage();
        int side = source.getWidth(); // animated textures are vertical strips; use the first frame
        BufferedImage tile = new BufferedImage(TILE, TILE, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = tile.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, side > TILE ? RenderingHints.VALUE_INTERPOLATION_BILINEAR : RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR);
        g.drawImage(source, 0, 0, TILE, TILE, 0, 0, side, Math.min(side, source.getHeight()), null);
        g.dispose();
        var c = texture.getColorStraight();
        int fill = 1 << 24 | (int) (c.r * 255) << 16 | (int) (c.g * 255) << 8 | (int) (c.b * 255);
        for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++) {
            int argb = tile.getRGB(x, y);
            // give invisible pixels the average colour so they do not darken distant textures
            atlas.setRGB(index % COLUMNS * TILE + x, index / COLUMNS * TILE + y, argb >>> 24 == 0 ? fill : argb);
        }
    }
}
