package net.buildtheearth.earth.projection;

/**
 * Converts between Minecraft block coordinates of a BTE world and the real world.
 * Thread-safe.
 */
public final class BteProjection {
    /** Scale used by the official BTE generator settings. */
    private static final double SCALE = 7318261.522857145;
    private static final double WGS84_A = 6378137.0;
    private static final double WGS84_E2 = 0.0066943799901413165;

    private static final BTEDymaxionProjection DYMAXION = new BTEDymaxionProjection();

    private BteProjection() {}

    /** @return {longitude, latitude} in degrees */
    public static double[] toGeo(double blockX, double blockZ) {
        return DYMAXION.toGeo(blockX / SCALE, -blockZ / SCALE);
    }

    /** @return {blockX, blockZ} */
    public static double[] fromGeo(double lon, double lat) {
        double[] p = DYMAXION.fromGeo(lon, lat);
        return new double[]{p[0] * SCALE, -p[1] * SCALE};
    }

    /** Earth-centred position (metres) of a block coordinate; heights use sea level as the ellipsoid. */
    public static double[] toEcef(double blockX, double height, double blockZ) {
        double[] g = toGeo(blockX, blockZ);
        return geoToEcef(g[0], g[1], height);
    }

    public static double[] geoToEcef(double lonDeg, double latDeg, double height) {
        double lon = Math.toRadians(lonDeg), lat = Math.toRadians(latDeg);
        double n = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(lat) * Math.sin(lat));
        return new double[]{
                (n + height) * Math.cos(lat) * Math.cos(lon),
                (n + height) * Math.cos(lat) * Math.sin(lon),
                (n * (1 - WGS84_E2) + height) * Math.sin(lat)};
    }
}
