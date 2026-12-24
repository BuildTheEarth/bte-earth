package net.bteearth.testworld;

import java.io.DataOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.List;
import java.util.Map;

/** Writes maps, lists and primitives as NBT. */
final class Nbt {
    private Nbt() {}

    static void write(OutputStream out, Map<String, ?> root) throws IOException {
        DataOutputStream data = new DataOutputStream(out);
        data.writeByte(10);
        data.writeUTF("");
        payload(data, root);
        data.flush();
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
            case byte[] b -> { out.writeInt(b.length); out.write(b); }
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
            case int[] a -> { out.writeInt(a.length); for (int i : a) out.writeInt(i); }
            case long[] a -> { out.writeInt(a.length); for (long l : a) out.writeLong(l); }
            default -> throw new IllegalArgumentException();
        }
    }
}
