package net.buildtheearth.earth.sync;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;

/** What the map already has of one region file. Saved only after the upload was confirmed. */
final class RegionState {
    /** Goes up when chunks are stripped differently. 2: with player heads. */
    private static final int VERSION = 2;

    /** Of the region file when it was last fully handled, 0 if something still has to be retried. */
    long modified, size;

    final int[] saved = new int[RegionFile.CHUNKS];
    /** Hash of the uploaded chunk, 0 = not on the map. */
    final long[] hashes = new long[RegionFile.CHUNKS];

    static RegionState load(Path file) {
        RegionState s = new RegionState();
        try (var in = new DataInputStream(new BufferedInputStream(Files.newInputStream(file), 1 << 14))) {
            int version = in.readInt();
            if (version < 1 || version > VERSION) return s;
            long modified = in.readLong(), size = in.readLong();
            for (int i = 0; i < RegionFile.CHUNKS; i++) {
                s.saved[i] = in.readInt();
                s.hashes[i] = in.readLong();
            }
            if (version < VERSION) {
                Arrays.fill(s.saved, 0); // read every chunk again, but only send those that turn out different
                return s;
            }
            s.modified = modified;
            s.size = size;
            return s;
        } catch (IOException e) {
            return new RegionState(); // missing or damaged: compare everything again
        }
    }

    /** Reads only the first two values. They are negative if all chunks have to be read again after an update of the plugin. */
    static long[] fileInfo(Path file) {
        try (var in = new DataInputStream(Files.newInputStream(file))) {
            int version = in.readInt();
            return version == VERSION
                    ? new long[] {in.readLong(), in.readLong()}
                    : version >= 1 && version < VERSION ? new long[] {-1, -1} : new long[2];
        } catch (IOException e) {
            return new long[2];
        }
    }

    void save(Path file) throws IOException {
        Path temporary = file.resolveSibling(file.getFileName() + ".tmp");
        try (var out = new DataOutputStream(new BufferedOutputStream(Files.newOutputStream(temporary), 1 << 14))) {
            out.writeInt(VERSION);
            out.writeLong(modified);
            out.writeLong(size);
            for (int i = 0; i < RegionFile.CHUNKS; i++) {
                out.writeInt(saved[i]);
                out.writeLong(hashes[i]);
            }
        }
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    static long hash(byte[] data) {
        try {
            long h = ByteBuffer.wrap(MessageDigest.getInstance("SHA-256").digest(data))
                    .getLong();
            return h == 0 ? 1 : h;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
