package net.buildtheearth.earth.sync;

/** Spreads bytes over time. Used by one thread at a time. */
public final class RateLimiter {
    private final double bytesPerSecond;
    private long freeAt = System.nanoTime();

    /** @param bytesPerSecond 0 or less for no limit */
    public RateLimiter(double bytesPerSecond) {
        this.bytesPerSecond = bytesPerSecond;
    }

    /** Waits until earlier use is paid off, then books these bytes. */
    public void use(long bytes) throws InterruptedException {
        if (bytesPerSecond <= 0) return;
        long now = System.nanoTime();
        if (freeAt > now) Thread.sleep((freeAt - now) / 1_000_000, (int) ((freeAt - now) % 1_000_000));
        freeAt = Math.max(freeAt, System.nanoTime()) + (long) (bytes / bytesPerSecond * 1e9);
    }
}
