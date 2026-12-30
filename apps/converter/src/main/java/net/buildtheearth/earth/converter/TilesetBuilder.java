package net.buildtheearth.earth.converter;

import com.flowpowered.math.vector.Vector2i;
import java.io.IOException;
import java.util.*;
import java.util.concurrent.*;
import net.buildtheearth.earth.converter.TileFiles.*;

/** Converts a whole world, or some of its regions, in one go. */
final class TilesetBuilder {
    private final BlockWorld world;
    private final TileFiles files;
    private final Map<Key, Tile> tiles = new ConcurrentHashMap<>();
    private final Map<Key, CellGrid> grids = new ConcurrentHashMap<>();

    private final Offset offset;

    TilesetBuilder(BlockWorld world, TileFiles files) {
        this(world, files, Offset.NONE);
    }

    TilesetBuilder(BlockWorld world, TileFiles files, Offset offset) {
        this.offset = offset;
        this.world = world;
        this.files = files;
    }

    void build(Collection<Vector2i> regions, int threads) throws Exception {
        List<Key> keys = new ArrayList<>();
        int perRegion = 512 / TileMesher.SIZE;
        for (Vector2i r : regions)
            for (int i = 0; i < perRegion * perRegion; i++)
                keys.add(new Key(0, r.getX() * perRegion + i % perRegion, r.getY() * perRegion + i / perRegion));

        try (ExecutorService pool = Executors.newFixedThreadPool(threads)) {
            ThreadLocal<TileMesher> meshers = ThreadLocal.withInitial(() -> new TileMesher(world, (x, z) -> false));
            run(pool, keys, k -> keep(k, files.detailed(meshers.get(), k, offset)));
            for (int level = 1; level < TileFiles.LEVELS; level++) {
                Set<Key> parents = new HashSet<>();
                for (Key k : grids.keySet()) if (k.level() == level - 1) parents.add(k.parent());
                run(pool, parents, k -> {
                    CellGrid[] parts = new CellGrid[4];
                    for (int i = 0; i < 4; i++)
                        parts[i] =
                                k.level() - 1 == TileFiles.MAP_LEVEL ? grids.get(k.child(i)) : grids.remove(k.child(i));
                    keep(k, files.coarse(k, parts, offset));
                });
            }
        }

        SortedMap<String, Map<Key, Tile>> cells = new TreeMap<>();
        tiles.forEach((k, t) -> {
            int tilesPerCell = TileFiles.CELL / (TileMesher.SIZE << k.level());
            cells.computeIfAbsent(
                            Math.floorDiv(k.x(), tilesPerCell) + "_" + Math.floorDiv(k.z(), tilesPerCell),
                            x -> new HashMap<>())
                    .put(k, t);
        });
        List<Cell> index = new ArrayList<>();
        for (var e : cells.entrySet()) {
            String[] position = e.getKey().split("_");
            Cell cell = files.writeCell(
                    e.getKey(),
                    Integer.parseInt(position[0]),
                    Integer.parseInt(position[1]),
                    e.getValue(),
                    grids::get,
                    offset);
            if (cell != null) index.add(cell);
        }
        SortedMap<String, List<Cell>> groups = new TreeMap<>();
        for (Cell c : index)
            groups.computeIfAbsent(c.groupX() + "_" + c.groupZ(), k -> new ArrayList<>())
                    .add(c);
        List<Group> written = new ArrayList<>();
        for (List<Cell> cellsOfGroup : groups.values()) written.add(files.writeGroup(cellsOfGroup));
        files.writeManifest(written, files.writeOverview(index));
    }

    private void keep(Key k, Made made) {
        if (made == null) return;
        if (made.tile() != null) tiles.put(k, made.tile());
        if (made.half() != null) grids.put(k, made.half());
    }

    interface Job {
        void accept(Key key) throws IOException;
    }

    static void run(ExecutorService pool, Collection<Key> keys, Job job) throws Exception {
        List<Future<?>> futures = new ArrayList<>();
        for (Key k : keys)
            futures.add(pool.submit(() -> {
                job.accept(k);
                return null;
            }));
        for (Future<?> f : futures) f.get();
    }
}
