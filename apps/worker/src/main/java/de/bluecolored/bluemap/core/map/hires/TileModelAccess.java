package de.bluecolored.bluemap.core.map.hires;

/**
 * Read access to BlueMap's rendered faces, whose fields are package-private.
 * This is the only class that depends on BlueMap internals.
 */
public final class TileModelAccess {
    private TileModelAccess() {}

    /** Nine floats per triangle. */
    public static float[] positions(ArrayTileModel m) {
        return m.position;
    }

    /** Six floats per triangle. */
    public static float[] uvs(ArrayTileModel m) {
        return m.uv;
    }

    /** Three floats per triangle. */
    public static float[] colors(ArrayTileModel m) {
        return m.color;
    }

    public static int[] materials(ArrayTileModel m) {
        return m.materialIndex;
    }
}
