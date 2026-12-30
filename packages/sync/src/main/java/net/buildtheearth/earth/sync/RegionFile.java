package net.buildtheearth.earth.sync;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.DeflaterOutputStream;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/**
 * Reads a region file that a running server may be writing to at the same time.
 * Chunks are numbered 0..1023 as x + 32 * z.
 */
public final class RegionFile implements Closeable {
    public static final int CHUNKS = 1024;
    private static final int SECTOR = 4096, MAX_CHUNK = 1 << 26;
    private static final Pattern NAME = Pattern.compile("r\\.(-?\\d{1,7})\\.(-?\\d{1,7})\\.mca");

    /** Region coordinates taken from a file name. */
    public record Position(int x, int z) {
        /** @return null if this is not a region file name */
        public static Position of(Path file) {
            Matcher m = NAME.matcher(file.getFileName().toString());
            return m.matches() ? new Position(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2))) : null;
        }

        public String fileName() {
            return "r." + x + "." + z + ".mca";
        }
    }

    private final Path path;
    private final Position position;
    private final FileChannel channel;
    private final ByteBuffer header;

    public RegionFile(Path path) throws IOException {
        this.path = path;
        this.position = Position.of(path);
        this.channel = FileChannel.open(path, StandardOpenOption.READ);
        try {
            this.header = read(0, 2 * SECTOR);
        } catch (IOException e) {
            channel.close();
            throw e;
        }
    }

    public boolean has(int chunk) {
        return header.getInt(chunk * 4) != 0;
    }

    /** When the chunk was last saved, in seconds since 1970. */
    public int timestamp(int chunk) {
        return header.getInt(SECTOR + chunk * 4);
    }

    /**
     * Reads a chunk and checks that the server did not move or rewrite it meanwhile.
     * @return decompressed NBT
     */
    public byte[] chunk(int chunk) throws IOException {
        int location = header.getInt(chunk * 4);
        long offset = (long) (location >>> 8) * SECTOR;
        ByteBuffer start = read(offset, 5);
        int length = start.getInt() - 1, compression = start.get() & 255;
        byte[] packed;
        if ((compression & 128) != 0) {
            packed = Files.readAllBytes(path.resolveSibling(
                    "c." + (position.x * 32 + (chunk & 31)) + "." + (position.z * 32 + (chunk >> 5)) + ".mcc"));
        } else {
            if (length < 0 || length + 5 > (location & 255) * SECTOR) throw new IOException("Damaged chunk entry");
            packed = read(offset + 5, length).array();
        }
        byte[] data = unpack(packed, compression & 127);
        if (read(chunk * 4L, 4).getInt() != location
                || read(SECTOR + chunk * 4L, 4).getInt() != timestamp(chunk))
            throw new IOException("Chunk was saved while reading it");
        return data;
    }

    /** Reads a chunk as stored: one byte for the compression, then the compressed data. */
    public byte[] packed(int chunk) throws IOException {
        int location = header.getInt(chunk * 4);
        long offset = (long) (location >>> 8) * SECTOR;
        int length = read(offset, 4).getInt();
        if (length < 1 || length + 4 > (location & 255) * SECTOR) throw new IOException("Damaged chunk entry");
        return read(offset + 4, length).array();
    }

    /** Compresses NBT into the form that {@link #packed} returns. */
    public static byte[] pack(byte[] nbt) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(nbt.length / 4);
        bytes.write(2);
        try (var out = new DeflaterOutputStream(bytes)) {
            out.write(nbt);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return bytes.toByteArray();
    }

    /**
     * Writes a whole region file. Readers see either the old or the new file, never a mix.
     * @param packed 1024 chunks from {@link #pack} or {@link #packed}, null where there is none
     */
    public static void write(Path file, byte[][] packed, int[] timestamps) throws IOException {
        ByteBuffer header = ByteBuffer.allocate(2 * SECTOR);
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        for (int c = 0; c < CHUNKS; c++) {
            if (packed[c] == null) continue;
            int length = packed[c].length + 4, sectors = (length + SECTOR - 1) / SECTOR;
            if (sectors > 255) throw new IOException("Chunk is too large for a region file");
            header.putInt(c * 4, 2 + body.size() / SECTOR << 8 | sectors);
            header.putInt(SECTOR + c * 4, timestamps[c]);
            body.write(ByteBuffer.allocate(4).putInt(packed[c].length).array());
            body.write(packed[c]);
            body.write(new byte[sectors * SECTOR - length]);
        }
        Path temporary = file.resolveSibling(file.getFileName() + ".tmp");
        try (FileChannel out = FileChannel.open(
                temporary, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE)) {
            for (ByteBuffer b : new ByteBuffer[] {header, ByteBuffer.wrap(body.toByteArray())})
                while (b.hasRemaining()) out.write(b);
            out.force(true);
        }
        Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    private static byte[] unpack(byte[] data, int compression) throws IOException {
        InputStream raw = new ByteArrayInputStream(data);
        try (InputStream in = switch (compression) {
            case 1 -> new GZIPInputStream(raw);
            case 2 -> new InflaterInputStream(raw);
            case 3 -> raw;
            case 4 -> new ByteArrayInputStream(Lz4.decompress(data));
            default -> throw new IOException("Unknown chunk compression " + compression);
        }) {
            byte[] out = in.readNBytes(MAX_CHUNK);
            if (out.length == MAX_CHUNK) throw new IOException("Chunk is too large");
            return out;
        }
    }

    private ByteBuffer read(long at, int length) throws IOException {
        ByteBuffer buffer = ByteBuffer.allocate(length);
        while (buffer.hasRemaining()) {
            int n = channel.read(buffer, at + buffer.position());
            if (n < 0) throw new EOFException("Region file ends early");
        }
        return buffer.flip();
    }

    @Override
    public void close() throws IOException {
        channel.close();
    }
}
