package net.buildtheearth.earth.sync;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Reads the LZ4 block streams that servers can be configured to store chunks in. */
final class Lz4 {
    private static final byte[] MAGIC = {'L', 'Z', '4', 'B', 'l', 'o', 'c', 'k'};
    private static final int MAX_BLOCK = 1 << 25;

    private Lz4() {}

    static byte[] decompress(byte[] data) throws IOException {
        ByteBuffer in = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        ByteArrayOutputStream out = new ByteArrayOutputStream(data.length * 4);
        while (in.remaining() >= 21) {
            for (byte b : MAGIC) if (in.get() != b) throw new IOException("Not an LZ4 block stream");
            int method = in.get() & 0xF0, packed = in.getInt(), size = in.getInt();
            in.getInt(); // checksum; damaged data is caught when the NBT is read
            if (size == 0) return out.toByteArray();
            if (packed < 0 || packed > in.remaining() || size < 0 || size > MAX_BLOCK)
                throw new IOException("Damaged LZ4 block");
            byte[] block = new byte[packed];
            in.get(block);
            if (method == 0x10) out.write(block);
            else if (method == 0x20) out.write(block(block, size));
            else throw new IOException("Unknown LZ4 method " + method);
        }
        return out.toByteArray();
    }

    private static byte[] block(byte[] in, int size) throws IOException {
        byte[] out = new byte[size];
        int i = 0, o = 0;
        try {
            while (true) {
                int token = in[i++] & 255, literals = token >> 4;
                if (literals == 15) for (int b = 255; b == 255; literals += b) b = in[i++] & 255;
                System.arraycopy(in, i, out, o, literals);
                i += literals;
                o += literals;
                if (i == in.length) break;
                int from = o - (in[i++] & 255 | (in[i++] & 255) << 8), length = token & 15;
                if (length == 15) for (int b = 255; b == 255; length += b) b = in[i++] & 255;
                for (int end = o + length + 4; o < end; ) out[o++] = out[from++]; // may overlap itself
            }
        } catch (IndexOutOfBoundsException e) {
            throw new IOException("Damaged LZ4 block");
        }
        if (o != size) throw new IOException("Damaged LZ4 block");
        return out;
    }
}
