package net.buildtheearth.earth.sync;

import java.io.IOException;
import java.util.*;
import java.util.function.Predicate;

/**
 * Reduces a chunk to what the map needs: visible blocks, biomes and the pictures on player heads.
 * Containers, names of heads, signs, command blocks, entities and light are dropped, so none of it ever leaves the server.
 */
public final class ChunkStripper {
    private static final String FILLER = "minecraft:stone";
    private static final Set<String> AIR = Set.of("minecraft:air", "minecraft:cave_air", "minecraft:void_air");
    private static final Set<String> FINISHED = Set.of("full", "fullchunk", "postprocessed");

    private final Predicate<String> opaque;

    /** @param opaque whether a block, such as "minecraft:stone", fully hides what is behind it */
    public ChunkStripper(Predicate<String> opaque) {
        this.opaque = opaque;
    }

    /**
     * Equal blocks always give equal bytes, so the result can be hashed to detect real changes.
     * @return the stripped chunk, or null if it is not fully generated or older than Minecraft 1.13
     */
    public byte[] strip(byte[] nbt, int chunkX, int chunkZ) throws IOException {
        Map<String, Object> root = Nbt.read(nbt);
        try {
            boolean old = root.get("Level") instanceof Map; // before 1.18
            Map<String, Object> chunk = old ? map(root.get("Level")) : root;
            if (!(root.get("DataVersion") instanceof Integer version)
                    || !(chunk.get("Status") instanceof String status)
                    || !FINISHED.contains(status.replace("minecraft:", ""))) return null;
            if (!chunk.get("xPos").equals(chunkX) || !chunk.get("zPos").equals(chunkZ))
                throw new IOException("Chunk is stored in the wrong place");

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("DataVersion", version);
            if (old) {
                Map<String, Object> level = new LinkedHashMap<>();
                copy(chunk, level, "xPos", "zPos", "Status", "Biomes");
                List<Object> sections = new ArrayList<>();
                for (Object s : list(chunk.get("Sections"))) {
                    Map<String, Object> section = new LinkedHashMap<>();
                    copy(map(s), section, "Y", "Palette", "BlockStates");
                    if (section.containsKey("Palette")) sections.add(section);
                }
                level.put("Sections", sections);
                out.put("Level", level);
            } else {
                copy(chunk, out, "xPos", "zPos", "yPos", "Status");
                out.put("sections", sections(list(chunk.get("sections"))));
                List<Object> heads = heads(chunk.get("block_entities"));
                // left out if there are none, so that chunks without heads are the same as before this was added
                if (!heads.isEmpty()) out.put("block_entities", heads);
            }
            return Nbt.write(out);
        } catch (ClassCastException | NullPointerException | IndexOutOfBoundsException e) {
            throw new IOException("Unexpected chunk layout", e);
        }
    }

    /** Player heads with a picture, in a fixed order, and nothing else about them. */
    private static List<Object> heads(Object entities) {
        SortedMap<List<Integer>, Object> out = new TreeMap<>(Comparator.<List<Integer>>comparingInt(p -> p.get(1))
                .thenComparingInt(p -> p.get(2))
                .thenComparingInt(p -> p.get(0)));
        if (entities instanceof List<?> all)
            for (Object o : all) {
                if (!(o instanceof Map<?, ?> e)
                        || !"minecraft:skull".equals(e.get("id"))
                        || !(e.get("x") instanceof Integer x)
                        || !(e.get("y") instanceof Integer y)
                        || !(e.get("z") instanceof Integer z)) continue;
                String skin = HeadSkin.of(e);
                if (skin == null) continue;
                Map<String, Object> head = new LinkedHashMap<>();
                head.put("id", "minecraft:skull");
                head.put("x", x);
                head.put("y", y);
                head.put("z", z);
                Map<String, Object> property = new LinkedHashMap<>();
                property.put("name", "textures");
                property.put("value", HeadSkin.property(skin));
                head.put("profile", Map.of("properties", List.of(property)));
                out.put(List.of(x, y, z), head);
            }
        return new ArrayList<>(out.values());
    }

    private static final class Section {
        byte y;
        Object biomes;
        List<Object> palette;
        /** Palette index per block, or null when the whole section is one block. */
        short[] blocks;

        boolean[] opaque;

        boolean isOpaque(int i) {
            return opaque[blocks == null ? 0 : blocks[i]];
        }
    }

    private List<Object> sections(List<Object> input) throws IOException {
        TreeMap<Byte, Section> all = new TreeMap<>();
        for (Object o : input) {
            Map<String, Object> source = map(o);
            if (!(source.get("block_states") instanceof Map)) continue; // light only
            Map<String, Object> states = map(source.get("block_states"));
            Section s = new Section();
            s.y = (Byte) source.get("Y");
            s.biomes = source.get("biomes");
            s.palette = new ArrayList<>();
            for (Object state : list(states.get("palette"))) s.palette.add(canonical(state));
            if (s.palette.isEmpty()) throw new IOException("Empty block palette");
            if (s.palette.size() > 1) s.blocks = unpack((long[]) states.get("data"), s.palette.size());
            s.opaque = new boolean[s.palette.size()];
            for (int i = 0; i < s.opaque.length; i++)
                s.opaque[i] = opaque.test((String) map(s.palette.get(i)).get("Name"));
            all.put(s.y, s);
        }

        List<Object> out = new ArrayList<>();
        for (Section s : all.values()) {
            // sections of air say nothing, but one is kept so that empty chunks still count as generated
            boolean air = s.palette.size() == 1
                    && AIR.contains(map(s.palette.getFirst()).get("Name"));
            if (air && all.size() > 1 && !(out.isEmpty() && s == all.lastEntry().getValue())) continue;
            boolean[] buried = buried(
                    s,
                    all.get((byte) (s.y - 1)),
                    all.get((byte) (s.y + 1)),
                    s == all.firstEntry().getValue());
            Map<String, Object> section = new LinkedHashMap<>();
            section.put("Y", s.y);
            section.put("block_states", pack(s, buried));
            if (s.biomes != null) section.put("biomes", s.biomes);
            out.add(section);
        }
        return out;
    }

    /** Blocks on the chunk's sides always count as visible, because the neighbouring chunk is not known here. */
    private static boolean[] buried(Section s, Section below, Section above, boolean lowest) {
        boolean[] out = new boolean[4096];
        for (int y = 0; y < 16; y++)
            for (int z = 1; z < 15; z++)
                for (int x = 1; x < 15; x++) {
                    int i = y << 8 | z << 4 | x;
                    out[i] = s.isOpaque(i)
                            && s.isOpaque(i - 1)
                            && s.isOpaque(i + 1)
                            && s.isOpaque(i - 16)
                            && s.isOpaque(i + 16)
                            && (y > 0 ? s.isOpaque(i - 256) : below != null ? below.isOpaque(i + 15 * 256) : lowest)
                            && (y < 15 ? s.isOpaque(i + 256) : above != null && above.isOpaque(i - 15 * 256));
                }
        return out;
    }

    private static Map<String, Object> pack(Section s, boolean[] buried) {
        Map<Object, Integer> ids = new HashMap<>();
        List<Object> palette = new ArrayList<>();
        int[] byOld = new int[s.palette.size()];
        Arrays.fill(byOld, -1);
        int filler = -1;
        short[] blocks = new short[4096];
        for (int i = 0; i < 4096; i++) {
            int old = s.blocks == null ? 0 : s.blocks[i], id = buried[i] ? filler : byOld[old];
            if (id < 0) {
                Object state = buried[i] ? Map.of("Name", FILLER) : s.palette.get(old);
                id = ids.computeIfAbsent(state, k -> {
                    palette.add(k);
                    return palette.size() - 1;
                });
                if (buried[i]) filler = id;
                else byOld[old] = id;
            }
            blocks[i] = (short) id;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("palette", palette);
        if (palette.size() > 1) {
            int bits = bits(palette.size()), perLong = 64 / bits;
            long[] data = new long[(4096 + perLong - 1) / perLong];
            for (int i = 0; i < 4096; i++) data[i / perLong] |= (long) blocks[i] << i % perLong * bits;
            out.put("data", data);
        }
        return out;
    }

    /**
     * Gives a block state one fixed form: {Name, Properties}. Newer Minecraft versions, seen in 26.3, write
     * {id, properties} instead, or only the name if there are no properties. In a list that also has other states,
     * such a name is wrapped as {"": name}.
     */
    private static Map<String, Object> canonical(Object stored) throws IOException {
        Map<String, Object> state = stored instanceof String ? Map.of("", stored) : map(stored), out = new TreeMap<>();
        Object name = state.containsKey("Name")
                ? state.get("Name")
                : state.containsKey("id") ? state.get("id") : state.get("");
        if (!(name instanceof String)) throw new IOException("Block without a name");
        out.put("Name", name);
        if (state.get(state.containsKey("Name") ? "Properties" : "properties") instanceof Map<?, ?> p && !p.isEmpty())
            out.put("Properties", new TreeMap<>(map(p)));
        return out;
    }

    private static short[] unpack(long[] data, int paletteSize) throws IOException {
        int bits = bits(paletteSize), perLong = 64 / bits;
        if (data.length != (4096 + perLong - 1) / perLong) throw new IOException("Block data has the wrong size");
        short[] out = new short[4096];
        for (int i = 0; i < 4096; i++) {
            out[i] = (short) (data[i / perLong] >>> i % perLong * bits & (1L << bits) - 1);
            if (out[i] >= paletteSize) throw new IOException("Block outside the palette");
        }
        return out;
    }

    private static int bits(int paletteSize) {
        return Math.max(4, 32 - Integer.numberOfLeadingZeros(paletteSize - 1));
    }

    private static void copy(Map<String, Object> from, Map<String, Object> to, String... keys) {
        for (String k : keys) if (from.get(k) != null) to.put(k, from.get(k));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Object o) {
        return (Map<String, Object>) o;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> list(Object o) {
        return (List<Object>) o;
    }
}
