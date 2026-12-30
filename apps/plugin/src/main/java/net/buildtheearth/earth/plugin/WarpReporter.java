package net.buildtheearth.earth.plugin;

import com.google.gson.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.logging.Level;
import net.buildtheearth.earth.sync.HttpUploader;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.plugin.Plugin;

/** Sends the warps in the listed worlds to the map: when they change, and now and then in case the map lost them. */
final class WarpReporter {
    private static final int LOOK_TICKS = 20 * 60, FIRST_TICKS = 100;
    private static final long REPEAT = 3_600_000;

    private final Plugin plugin;
    private final List<WarpSource> sources;
    private final Set<String> worlds, hidden = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
    private final HttpUploader uploader;
    private final ExecutorService sender = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "BTE Earth warps");
        t.setDaemon(true);
        return t;
    });
    private volatile boolean stopped;
    /** Only used by the sending thread. */
    private String sent;

    private long sentAt;
    private boolean failing;

    /** @param sources where to look; without any, the map forgets this server's warps */
    WarpReporter(
            Plugin plugin,
            List<WarpSource> sources,
            Set<String> worlds,
            Collection<String> hidden,
            HttpUploader uploader) {
        this.plugin = plugin;
        this.sources = sources;
        this.worlds = Set.copyOf(worlds);
        this.hidden.addAll(hidden);
        this.uploader = uploader;
    }

    /** Every source that this server has. */
    static List<WarpSource> find(Server server) {
        List<WarpSource> out = new ArrayList<>();
        Plugin essentials = server.getPluginManager().getPlugin("Essentials");
        if (essentials != null && essentials.isEnabled()) out.add(new EssentialsWarps(essentials));
        return out;
    }

    void start() {
        plugin.getServer()
                .getGlobalRegionScheduler()
                .runAtFixedRate(
                        plugin,
                        task -> {
                            if (stopped) task.cancel();
                            else look();
                        },
                        FIRST_TICKS,
                        LOOK_TICKS);
    }

    void stop() {
        stopped = true;
        sender.shutdownNow();
        uploader.close();
    }

    private void look() {
        String warps;
        try {
            warps = collect().toString();
        } catch (Exception | LinkageError e) {
            // what the map has is better than nothing
            plugin.getLogger().log(Level.WARNING, "The warps cannot be read", e);
            stopped = true;
            return;
        }
        sender.execute(() -> send(warps, System.currentTimeMillis()));
    }

    JsonArray collect() throws Exception {
        JsonArray out = new JsonArray();
        for (WarpSource source : sources)
            for (WarpSource.Warp w : source.warps()) {
                Location at = w.at();
                if (hidden.contains(w.name())
                        || at == null
                        || !at.isWorldLoaded()
                        || !worlds.contains(at.getWorld().getName())) continue;
                JsonObject o = new JsonObject();
                o.addProperty("name", w.name());
                o.addProperty("source", source.id());
                o.addProperty("command", w.command());
                o.addProperty("world", at.getWorld().getName());
                o.addProperty("x", Math.round(at.getX() * 10) / 10.0);
                o.addProperty("y", Math.round(at.getY() * 10) / 10.0);
                o.addProperty("z", Math.round(at.getZ() * 10) / 10.0);
                out.add(o);
            }
        return out;
    }

    private void send(String warps, long now) {
        if (warps.equals(sent) && now - sentAt < REPEAT) return;
        try {
            uploader.sendWarps(warps);
            sent = warps;
            sentAt = now;
            if (failing) plugin.getLogger().info("The map has the warps again");
            failing = false;
        } catch (Exception e) {
            if (stopped) return;
            if (!failing)
                plugin.getLogger()
                        .warning("The warps could not be sent to the map, trying again every minute: "
                                + SyncThread.reason(e));
            failing = true;
        }
    }
}
