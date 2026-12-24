package net.bteearth.projection;

/** Thrown when a point has no counterpart on the other side of the projection. */
public class OutOfBoundsException extends RuntimeException {
    public OutOfBoundsException() {
        super("Point is outside the BTE projection");
    }
}
