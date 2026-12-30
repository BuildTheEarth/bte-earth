package net.buildtheearth.earth.sync;

import java.io.*;
import java.util.*;

/** Reads and writes NBT as maps, lists, strings, primitive arrays and boxed numbers. */
public final class Nbt {
    private static final int MAX_DEPTH = 64;

    private Nbt() {}

    /** @throws IOException also for malformed data */
    public static Map<String, Object> read(byte[] data) throws IOException {
        DataInputStream in = new DataInputStream(new ByteArrayInputStream(data));
        if (in.readByte() != 10) throw new IOException("NBT does not start with a compound");
        in.readUTF();
        return compound(in, 0);
    }

    private static Map<String, Object> compound(DataInputStream in, int depth) throws IOException {
        if (depth > MAX_DEPTH) throw new IOException("NBT is nested too deeply");
        Map<String, Object> map = new LinkedHashMap<>();
        for (int type; (type = in.readUnsignedByte()) != 0; ) {
            String name = in.readUTF();
            map.put(name, value(in, type, depth));
        }
        return map;
    }

    private static Object value(DataInputStream in, int type, int depth) throws IOException {
        return switch (type) {
            case 1 -> in.readByte();
            case 2 -> in.readShort();
            case 3 -> in.readInt();
            case 4 -> in.readLong();
            case 5 -> in.readFloat();
            case 6 -> in.readDouble();
            case 7 -> {
                byte[] a = new byte[length(in, 1)];
                in.readFully(a);
                yield a;
            }
            case 8 -> in.readUTF();
            case 9 -> {
                if (depth > MAX_DEPTH) throw new IOException("NBT is nested too deeply");
                int elementType = in.readUnsignedByte(), n = length(in, elementType == 0 ? 0 : 1);
                if (elementType == 0 && n > 0) throw new IOException("NBT list without a type");
                List<Object> list = new ArrayList<>(Math.min(n, 1024));
                for (int i = 0; i < n; i++) list.add(value(in, elementType, depth + 1));
                yield list;
            }
            case 10 -> compound(in, depth + 1);
            case 11 -> {
                int[] a = new int[length(in, 4)];
                for (int i = 0; i < a.length; i++) a[i] = in.readInt();
                yield a;
            }
            case 12 -> {
                long[] a = new long[length(in, 8)];
                for (int i = 0; i < a.length; i++) a[i] = in.readLong();
                yield a;
            }
            default -> throw new IOException("Unknown NBT type " + type);
        };
    }

    /** Refuses lengths that the remaining data cannot hold, before allocating anything. */
    private static int length(DataInputStream in, int elementSize) throws IOException {
        int n = in.readInt();
        if (n < 0 || (long) n * elementSize > in.available()) throw new IOException("Bad NBT length " + n);
        return n;
    }

    public static byte[] write(Map<String, ?> root) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(1 << 14);
        try {
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeByte(10);
            out.writeUTF("");
            payload(out, root);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return bytes.toByteArray();
    }

    private static int type(Object v) {
        return switch (v) {
            case Byte b -> 1;
            case Short s -> 2;
            case Integer i -> 3;
            case Long l -> 4;
            case Float f -> 5;
            case Double d -> 6;
            case byte[] b -> 7;
            case String s -> 8;
            case List<?> l -> 9;
            case Map<?, ?> m -> 10;
            case int[] i -> 11;
            case long[] l -> 12;
            default -> throw new IllegalArgumentException("Unsupported NBT value: " + v.getClass());
        };
    }

    private static void payload(DataOutputStream out, Object v) throws IOException {
        switch (v) {
            case Byte b -> out.writeByte(b);
            case Short s -> out.writeShort(s);
            case Integer i -> out.writeInt(i);
            case Long l -> out.writeLong(l);
            case Float f -> out.writeFloat(f);
            case Double d -> out.writeDouble(d);
            case byte[] b -> {
                out.writeInt(b.length);
                out.write(b);
            }
            case String s -> out.writeUTF(s);
            case List<?> l -> {
                out.writeByte(l.isEmpty() ? 0 : type(l.getFirst()));
                out.writeInt(l.size());
                for (Object o : l) payload(out, o);
            }
            case Map<?, ?> m -> {
                for (var e : m.entrySet()) {
                    out.writeByte(type(e.getValue()));
                    out.writeUTF((String) e.getKey());
                    payload(out, e.getValue());
                }
                out.writeByte(0);
            }
            case int[] a -> {
                out.writeInt(a.length);
                for (int i : a) out.writeInt(i);
            }
            case long[] a -> {
                out.writeInt(a.length);
                for (long l : a) out.writeLong(l);
            }
            default -> throw new IllegalArgumentException();
        }
    }
}
