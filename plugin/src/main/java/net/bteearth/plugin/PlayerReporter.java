package net.bteearth.plugin;

import com.google.gson.*;
import net.bteearth.sync.HttpUploader;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

import java.net.URL;
import java.util.*;
import java.util.concurrent.*;

/**
 * Sends where players are to the map, a little later than it happened. Newer positions never leave the server.
 * Only players who agreed to it themselves are sent. Those who are vanished, invisible, spectating or in an unlisted world are left out, with all their waiting positions.
 */
final class PlayerReporter implements Listener {
    private static final int LOOK_TICKS = 40, SEND_SECONDS = 3;

    private record Seen(long time, String world, double x, double y, double z) {}

    private record Track(String name, String skin, Deque<Seen> seen) {}

    private final Plugin plugin;
    private final Set<String> worlds;
    private final HttpUploader uploader;
    private final long delay;
    private final NamespacedKey shown, invited;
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
        // versions before 0.5 showed everyone who had not hidden themselves; that was no consent, so their keys are not used
        this.shown = new NamespacedKey(plugin, "shown");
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
        player.getScheduler().runAtFixedRate(plugin, task -> {
            if (stopped) task.cancel();
            else look(player);
        }, null, LOOK_TICKS, LOOK_TICKS);
    }

    private void look(Player player) {
        Location l = player.getLocation();
        String world = l.getWorld().getName();
        boolean seen = worlds.contains(world) && visible(player);
        if (seen && !isShown(player)) invite(player);
        if (!seen || !isShown(player)) {
            tracks.remove(player.getUniqueId());
            return;
        }
        Track track = tracks.computeIfAbsent(player.getUniqueId(), id -> new Track(player.getName(), skin(player), new ConcurrentLinkedDeque<>()));
        track.seen.add(new Seen(System.currentTimeMillis(), world, l.getX(), l.getY(), l.getZ()));
    }

    /** Once per player, and not to those who already chose. */
    private void invite(Player player) {
        var data = player.getPersistentDataContainer();
        if (data.has(invited)) return;
        data.set(invited, PersistentDataType.BYTE, (byte) 1);
        player.sendMessage("Your builds are on the public BTE Earth map. You are not, unless you want to: /bteearth show tells what others would see.");
    }

    private boolean visible(Player player) {
        return player.getGameMode() != GameMode.SPECTATOR && !player.isInvisible() && player.isVisibleByDefault()
                && player.getMetadata("vanished").stream().noneMatch(MetadataValue::asBoolean); // set by the common vanish plugins
    }

    long delaySeconds() {
        return delay / 1000;
    }

    boolean isShown(Player player) {
        return player.getPersistentDataContainer().has(shown);
    }

    void setShown(Player player, boolean show) {
        var data = player.getPersistentDataContainer();
        data.set(invited, PersistentDataType.BYTE, (byte) 1);
        if (show) data.set(shown, PersistentDataType.BYTE, (byte) 1);
        else {
            data.remove(shown);
            tracks.remove(player.getUniqueId());
        }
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

    /** The mark tells the map that everyone in the list agreed. It ignores lists without it, which older versions send. */
    static String message(JsonArray players) {
        JsonObject out = new JsonObject();
        out.addProperty("consent", true);
        out.add("players", players);
        return out.toString();
    }

    private void send() {
        try {
            JsonArray players = due(System.currentTimeMillis());
            if (players.isEmpty() && empty) return;
            uploader.sendPlayers(message(players));
            empty = players.isEmpty();
            if (failing) plugin.getLogger().info("Showing players on the map again");
            failing = false;
        } catch (Exception e) {
            if (stopped) return;
            // the map forgets players by itself, so a missed update needs no repair
            if (!failing) plugin.getLogger().warning("Players are not shown on the map for now: " + SyncThread.reason(e));
            failing = true;
        }
    }
}
