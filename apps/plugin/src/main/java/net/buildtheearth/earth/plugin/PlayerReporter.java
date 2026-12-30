package net.buildtheearth.earth.plugin;

import com.google.gson.*;
import java.net.URL;
import java.util.*;
import java.util.concurrent.*;
import net.buildtheearth.earth.sync.HttpUploader;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/**
 * Sends where players are to the map, a little later than it happened. Newer positions never leave the server.
 * Players who are hidden, vanished, invisible, spectating or in an unlisted world are left out, with all their waiting positions.
 */
final class PlayerReporter implements Listener {
    private static final int LOOK_TICKS = 40, SEND_SECONDS = 3;

    private record Seen(long time, String world, double x, double y, double z) {}

    private record Track(String name, String skin, Deque<Seen> seen) {}

    private final Plugin plugin;
    private final Set<String> worlds;
    private final HttpUploader uploader;
    private final long delay;
    private final NamespacedKey hidden, told, invited;
    private final Map<UUID, Track> tracks = new ConcurrentHashMap<>();
    private final ScheduledExecutorService sender = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "BTE Earth players");
        t.setDaemon(true);
        return t;
    });
    private volatile boolean stopped;
    private boolean empty = true, failing;

    PlayerReporter(Plugin plugin, Set<String> worlds, HttpUploader uploader, int delaySeconds) {
        this.plugin = plugin;
        this.worlds = Set.copyOf(worlds);
        this.uploader = uploader;
        this.delay = delaySeconds * 1000L;
        this.hidden = new NamespacedKey(plugin, "hidden");
        this.told = new NamespacedKey(plugin, "told");
        this.invited = new NamespacedKey(plugin, "invited");
    }

    void start() {
        plugin.getServer().getPluginManager().registerEvents(this, plugin);
        plugin.getServer().getOnlinePlayers().forEach(this::follow);
        sender.scheduleWithFixedDelay(this::send, SEND_SECONDS, SEND_SECONDS, TimeUnit.SECONDS);
    }

    void stop() {
        stopped = true;
        HandlerList.unregisterAll(this);
        sender.shutdownNow();
        uploader.close();
        tracks.clear();
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent e) {
        follow(e.getPlayer());
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent e) {
        tracks.remove(e.getPlayer().getUniqueId());
    }

    /** Runs on the player's own thread, as Folia needs. */
    private void follow(Player player) {
        player.getScheduler()
                .runAtFixedRate(
                        plugin,
                        task -> {
                            if (stopped) task.cancel();
                            else look(player);
                        },
                        null,
                        LOOK_TICKS,
                        LOOK_TICKS);
    }

    private void look(Player player) {
        Location l = player.getLocation();
        String world = l.getWorld().getName();
        if (!worlds.contains(world) || !visible(player)) {
            tracks.remove(player.getUniqueId());
            return;
        }
        var data = player.getPersistentDataContainer();
        // version 0.5 told players that they were not shown, so they have to hear that this changed
        if (!data.has(told) || data.has(invited)) {
            data.remove(invited);
            data.set(told, PersistentDataType.BYTE, (byte) 1);
            player.sendMessage(
                    "Your position on this server is shown on the public BTE Earth map. Use /bteearth hide if you do not want that.");
        }
        Track track = tracks.computeIfAbsent(
                player.getUniqueId(), id -> new Track(player.getName(), skin(player), new ConcurrentLinkedDeque<>()));
        track.seen.add(new Seen(System.currentTimeMillis(), world, l.getX(), l.getY(), l.getZ()));
    }

    private boolean visible(Player player) {
        return !isHidden(player)
                && player.getGameMode() != GameMode.SPECTATOR
                && !player.isInvisible()
                && player.isVisibleByDefault()
                && player.getMetadata("vanished").stream()
                        .noneMatch(MetadataValue::asBoolean); // set by the common vanish plugins
    }

    boolean isHidden(Player player) {
        return player.getPersistentDataContainer().has(hidden);
    }

    void setHidden(Player player, boolean hide) {
        if (hide) {
            player.getPersistentDataContainer().set(hidden, PersistentDataType.BYTE, (byte) 1);
            tracks.remove(player.getUniqueId());
        } else player.getPersistentDataContainer().remove(hidden);
    }

    /** The skin's name on Mojang's texture server, or an empty text. */
    private static String skin(Player player) {
        URL url = player.getPlayerProfile().getTextures().getSkin();
        return url == null ? "" : url.getPath().substring(url.getPath().lastIndexOf('/') + 1);
    }

    /** The newest position of everyone that is old enough to be shown. */
    JsonArray due(long now) {
        JsonArray out = new JsonArray();
        for (Track t : tracks.values()) {
            Seen last = null;
            for (Seen s : t.seen) {
                if (s.time > now - delay) break;
                if (last != null) t.seen.remove(last);
                last = s;
            }
            if (last == null) continue;
            JsonObject p = new JsonObject();
            p.addProperty("name", t.name);
            p.addProperty("skin", t.skin);
            p.addProperty("world", last.world);
            p.addProperty("x", Math.round(last.x * 10) / 10.0);
            p.addProperty("y", Math.round(last.y * 10) / 10.0);
            p.addProperty("z", Math.round(last.z * 10) / 10.0);
            out.add(p);
        }
        return out;
    }

    private void send() {
        try {
            JsonArray players = due(System.currentTimeMillis());
            if (players.isEmpty() && empty) return;
            uploader.sendPlayers(players.toString());
            empty = players.isEmpty();
            if (failing) plugin.getLogger().info("Showing players on the map again");
            failing = false;
        } catch (Exception e) {
            if (stopped) return;
            // the map forgets players by itself, so a missed update needs no repair
            if (!failing)
                plugin.getLogger().warning("Players are not shown on the map for now: " + SyncThread.reason(e));
            failing = true;
        }
    }
}
