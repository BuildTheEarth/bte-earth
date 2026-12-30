package net.buildtheearth.earth.sync;

import java.io.IOException;
import java.util.List;

public interface Uploader {
    /**
     * Returns only once the map has stored the chunks safely.
     * @param live a recent change rather than part of the first sync
     */
    void upload(String world, boolean live, List<ChunkBatch.Update> updates) throws IOException, InterruptedException;
}
