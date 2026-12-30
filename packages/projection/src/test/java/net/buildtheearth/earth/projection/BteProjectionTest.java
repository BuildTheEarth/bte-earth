package net.buildtheearth.earth.projection;

import org.junit.jupiter.api.Test;

import java.io.BufferedReader;
import java.io.InputStreamReader;

import static org.junit.jupiter.api.Assertions.*;

class BteProjectionTest {
    /** reference.csv was generated with the independent npm package bte-projection 1.3.2. */
    @Test
    void matchesIndependentImplementation() throws Exception {
        try (var in = new BufferedReader(new InputStreamReader(getClass().getResourceAsStream("/reference.csv")))) {
            int n = 0;
            for (String line; (line = in.readLine()) != null; n++) {
                String[] p = line.split(",");
                double lon = Double.parseDouble(p[0]), lat = Double.parseDouble(p[1]);
                double[] b = BteProjection.fromGeo(lon, lat);
                assertEquals(Double.parseDouble(p[2]), b[0], 0.01, line);
                assertEquals(Double.parseDouble(p[3]), b[1], 0.01, line);
            }
            assertEquals(400, n);
        }
    }

    @Test
    void roundTripsCities() {
        double[][] cities = {{4.3525, 50.8467}, {-73.9857, 40.7484}, {139.76, 35.68}, {151.2, -33.86}, {37.62, 55.75}};
        for (double[] c : cities) {
            double[] b = BteProjection.fromGeo(c[0], c[1]);
            double[] g = BteProjection.toGeo(b[0], b[1]);
            assertEquals(c[0], g[0], 1e-7);
            assertEquals(c[1], g[1], 1e-7);
        }
    }
}
