package net.bteearth.worker;

import java.io.ByteArrayOutputStream;

/**
 * Encoder for the EXT_meshopt_compression glTF extension: ATTRIBUTES (version 0) and INDICES modes.
 * Output is meant to be gzip-compressed afterwards.
 */
final class MeshoptEncoder {
    private static final int GROUP = 16, TAIL = 32;

    private MeshoptEncoder() {}

    static byte[] vertices(byte[] data, int stride) {
        int count = data.length / stride;
        ByteArrayOutputStream out = new ByteArrayOutputStream(data.length / 4);
        out.write(0xA0);
        int blockSize = Math.min(256, 8192 / stride & -GROUP);
        byte[] last = new byte[stride];
        if (count > 0) System.arraycopy(data, 0, last, 0, stride);
        byte[] first = last.clone(), deltas = new byte[blockSize];

        for (int start = 0; start < count; start += blockSize) {
            int n = Math.min(blockSize, count - start), padded = n + GROUP - 1 & -GROUP;
            for (int k = 0; k < stride; k++) {
                byte previous = last[k];
                for (int i = 0; i < padded; i++) {
                    if (i >= n) {
                        deltas[i] = 0;
                        continue;
                    }
                    byte v = data[(start + i) * stride + k];
                    byte d = (byte) (v - previous);
                    deltas[i] = (byte) (d << 1 ^ d >> 7); // zigzag
                    previous = v;
                }
                last[k] = previous;
                groups(out, deltas, padded);
            }
        }
        for (int i = stride; i < TAIL; i++) out.write(0);
        out.write(first, 0, stride);
        return out.toByteArray();
    }

    /** Each group of 16 bytes is stored with 0, 2, 4 or 8 bits per byte, whichever is smallest. */
    private static void groups(ByteArrayOutputStream out, byte[] v, int n) {
        int groups = n / GROUP;
        byte[] modes = new byte[(groups + 3) / 4];
        ByteArrayOutputStream body = new ByteArrayOutputStream(n);
        for (int g = 0; g < groups; g++) {
            int over2 = 0, over4 = 0;
            boolean zero = true;
            for (int i = 0; i < GROUP; i++) {
                int b = v[g * GROUP + i] & 255;
                zero &= b == 0;
                if (b >= 3) over2++;
                if (b >= 15) over4++;
            }
            int size2 = 4 + over2, size4 = 8 + over4;
            int mode = zero ? 0 : size2 <= size4 && size2 < GROUP ? 1 : size4 < GROUP ? 2 : 3;
            modes[g / 4] |= (byte) (mode << g % 4 * 2);
            if (mode == 1 || mode == 2) packed(body, v, g * GROUP, mode * 2);
            else if (mode == 3) body.write(v, g * GROUP, GROUP);
        }
        out.writeBytes(modes);
        out.writeBytes(body.toByteArray());
    }

    private static void packed(ByteArrayOutputStream out, byte[] v, int at, int bits) {
        int escape = (1 << bits) - 1, perByte = 8 / bits;
        for (int i = 0; i < GROUP; i += perByte) {
            int b = 0;
            for (int j = 0; j < perByte; j++) b = b << bits | Math.min(v[at + i + j] & 255, escape);
            out.write(b);
        }
        for (int i = 0; i < GROUP; i++) if ((v[at + i] & 255) >= escape) out.write(v[at + i]);
    }

    /** Indices of consecutive quads: 0 1 2, 0 2 3, 4 5 6, ... */
    static byte[] quadIndices(int quads) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(quads * 6 + 5);
        out.write(0xD1);
        int[] last = new int[2];
        int current = 0;
        for (int q = 0; q < quads; q++) for (int i : new int[]{0, 1, 2, 0, 2, 3}) {
            int index = q * 4 + i;
            int other = Math.abs(index - last[1 - current]), same = Math.abs(index - last[current]);
            if (same >= 30 && other < same) current ^= 1;
            int d = index - last[current];
            int v = (d << 1 ^ d >> 31) << 1 | current;
            while (v > 127 || v < 0) {
                out.write(v & 127 | 128);
                v >>>= 7;
            }
            out.write(v);
            last[current] = index;
        }
        out.writeBytes(new byte[4]);
        return out.toByteArray();
    }
}
