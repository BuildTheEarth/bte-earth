package net.buildtheearth.earth.sync;

import java.io.*;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** The upload format shared by the plugin and the receiver service. */
public final class ChunkBatch {
    private static final int MAGIC = 0x42544531; // "BTE1"
    /** Largest unpacked batch. The plugin starts a new batch well before this. */
    static final int MAX_BYTES = 1 << 27;

    private static final int MAX_CHUNKS = 4096;

    /** @param nbt stripped chunk, or null if the chunk no longer exists */
    public record Update(int x, int z, byte[] nbt) {}

    private ChunkBatch() {}

    public static byte[] encode(List<Update> updates) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (var out = new DataOutputStream(new BufferedOutputStream(new GZIPOutputStream(bytes), 1 << 14))) {
            out.writeInt(MAGIC);
            out.writeInt(updates.size());
            for (Update u : updates) {
                out.writeInt(u.x);
                out.writeInt(u.z);
                out.writeInt(u.nbt == null ? 0 : u.nbt.length);
                if (u.nbt != null) out.write(u.nbt);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return bytes.toByteArray();
    }

    public static List<Update> decode(InputStream stream) throws IOException {
        DataInputStream in = new DataInputStream(new BufferedInputStream(new GZIPInputStream(stream)));
        if (in.readInt() != MAGIC) throw new IOException("Not a chunk batch");
        int count = in.readInt(), total = 0;
        if (count < 0 || count > MAX_CHUNKS) throw new IOException("Too many chunks");
        List<Update> out = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            int x = in.readInt(), z = in.readInt(), length = in.readInt();
            if (length < 0 || length > MAX_BYTES - total) throw new IOException("Batch is too large");
            total += length;
            byte[] data = in.readNBytes(length);
            if (data.length != length) throw new EOFException("Batch ends early");
            out.add(new Update(x, z, length == 0 ? null : data));
        }
        return out;
    }
}
