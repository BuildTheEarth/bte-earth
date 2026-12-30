package net.buildtheearth.earth.converter;

/** Minecraft's fixed brightness per face direction. */
final class Shade {
    private Shade() {}

    static int apply(int rgb, int axis, boolean positive) {
        return scale(rgb, factor(axis, positive));
    }

    static float factor(int axis, boolean positive) {
        return switch (axis) {
            case 0 -> 0.6f;
            case 1 -> positive ? 1 : 0.5f;
            default -> 0.8f;
        };
    }

    static int multiply(int a, int b) {
        return (a >> 16 & 255) * (b >> 16 & 255) / 255 << 16
                | (a >> 8 & 255) * (b >> 8 & 255) / 255 << 8
                | (a & 255) * (b & 255) / 255;
    }

    static int scale(int rgb, float f) {
        return (int) ((rgb >> 16 & 255) * f) << 16 | (int) ((rgb >> 8 & 255) * f) << 8 | (int) ((rgb & 255) * f);
    }
}
