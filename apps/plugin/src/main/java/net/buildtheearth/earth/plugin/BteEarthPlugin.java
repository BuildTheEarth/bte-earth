package net.buildtheearth.earth.plugin;

import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import net.buildtheearth.earth.sync.*;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Collects the settings on the main thread, then leaves the world to one background thread.
 * That thread only reads saved files and never touches the running game. PlayerReporter handles players, WarpReporter warps.
 */
public class BteEarthPlugin extends JavaPlugin {
    private SyncThread thread;
    private PlayerReporter players;
    private WarpReporter warps;
    private ScheduledTask lookAgain;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        // worlds of other plugins, such as Multiverse, are loaded once the server has started
        getServer().getGlobalRegionScheduler().run(this, t -> start());
    }

    @Override
    public void onDisable() {
        stop();
    }

    private void stop() {
        if (lookAgain != null) lookAgain.cancel();
        lookAgain = null;
        if (players != null) players.stop();
        players = null;
        if (warps != null) warps.stop();
        warps = null;
        if (thread == null) return;
        thread.shutDown();
        thread = null;
    }

    private void start() {
        stop();
        reloadConfig();
        var config = getConfig();
        String url = config.getString("url", ""), token = config.getString("token", "");
        ConfigurationSection worlds = config.getConfigurationSection("worlds");
        if (url.isBlank()
                || token.isBlank()
                || worlds == null
                || worlds.getKeys(false).isEmpty()) {
            getLogger()
                    .warning("Not syncing yet: set url, token and worlds in "
                            + getDataFolder().toPath().resolve("config.yml") + ", then run /bteearth reload");
            return;
        }

        List<SyncThread.Source> sources = new ArrayList<>();
        List<World> unsaved = new ArrayList<>();
        for (String name : worlds.getKeys(false)) {
            World world = getServer().getWorld(name);
            if (world == null) {
                getLogger().warning("World " + name + " is listed in config.yml but not loaded");
                continue;
            }
            Path regions = regionFolder(world);
            if (regions == null) {
                getLogger().info("World " + name + " has no saved chunks yet. It is synced once the server saves it.");
                unsaved.add(world);
                continue;
            }
            String w = name + ".";
            sources.add(new SyncThread.Source(
                    name, regions, worlds.getInt(w + "x"), worlds.getInt(w + "y"), worlds.getInt(w + "z")));
        }
        // a new world has no files until its first save
        if (!unsaved.isEmpty())
            lookAgain = getServer()
                    .getGlobalRegionScheduler()
                    .runAtFixedRate(
                            this,
                            t -> {
                                if (unsaved.stream().anyMatch(w -> regionFolder(w) != null)) start();
                            },
                            200,
                            200);
        if (sources.isEmpty()) return;

        Set<String> opaque = new HashSet<>();
        for (Material m : Material.values())
            if (!m.isLegacy() && m.isBlock() && m.isOccluding())
                opaque.add(m.getKey().toString());
        try {
            var uploader = new HttpUploader(url, token, new RateLimiter(config.getDouble("max-upload") * 1e6));
            thread = new SyncThread(
                    sources,
                    uploader,
                    new ChunkStripper(opaque::contains),
                    new RateLimiter(config.getDouble("max-disk-read") * 1e6),
                    getDataFolder().toPath().resolve("state"),
                    Math.max(10, config.getInt("interval", 60)),
                    getLogger(),
                    getPluginMeta().getVersion(),
                    getServer().getMinecraftVersion());
            thread.start();
            Set<String> names = new HashSet<>();
            for (var s : sources) names.add(s.name());
            // also without warps to show, so that the map forgets the ones from before
            warps = new WarpReporter(
                    this,
                    config.getBoolean("warps.show") ? WarpReporter.find(getServer()) : List.of(),
                    names,
                    config.getStringList("warps.hide"),
                    new HttpUploader(url, token, new RateLimiter(0)));
            warps.start();
            if (config.getBoolean("players.show")) {
                players = new PlayerReporter(
                        this,
                        names,
                        new HttpUploader(url, token, new RateLimiter(0)),
                        Math.max(0, config.getInt("players.delay")));
                players.start();
            }
        } catch (IllegalArgumentException e) {
            getLogger().warning("Not syncing: " + e.getMessage());
        }
    }

    /** Minecraft 26.1 moved every dimension to its own folder below "dimensions". */
    private static Path regionFolder(World world) {
        Path folder = world.getWorldFolder().toPath().toAbsolutePath().normalize();
        NamespacedKey key = world.getKey();
        List<Path> candidates = new ArrayList<>();
        for (Path root = folder; root != null && candidates.size() < 4; root = root.getParent())
            candidates.add(
                    root.resolve("dimensions").resolve(key.getNamespace()).resolve(key.getKey()));
        switch (world.getEnvironment()) {
            case NETHER -> candidates.add(folder.resolve("DIM-1"));
            case THE_END -> candidates.add(folder.resolve("DIM1"));
            default -> {}
        }
        candidates.add(folder);
        return candidates.stream()
                .map(p -> p.resolve("region"))
                .filter(Files::isDirectory)
                .findFirst()
                .orElse(null);
    }

    private String idle() {
        return lookAgain == null
                ? "BTE Earth is not syncing. See the server log."
                : "BTE Earth waits until the server saves the world for the first time.";
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (args.length == 1 && (args[0].equalsIgnoreCase("hide") || args[0].equalsIgnoreCase("show"))) {
            if (!(sender instanceof Player player)) sender.sendMessage("Only players can use this.");
            else if (players == null) sender.sendMessage("This server does not show players on the BTE Earth map.");
            else {
                boolean hide = args[0].equalsIgnoreCase("hide");
                players.setHidden(player, hide);
                sender.sendMessage(
                        hide
                                ? "You are now hidden from the BTE Earth map on this server."
                                : "You are now shown on the BTE Earth map.");
            }
            return true;
        }
        if (!sender.hasPermission("bteearth.admin")) {
            sender.sendMessage("Use /bteearth hide or /bteearth show to choose whether the BTE Earth map shows you.");
            return true;
        }
        if (args.length == 1 && args[0].equalsIgnoreCase("reload")) {
            getServer().getGlobalRegionScheduler().run(this, t -> {
                start();
                sender.sendMessage(thread == null ? idle() : "BTE Earth settings reloaded.");
            });
            return true;
        }
        if (args.length > 0) return false;
        sender.sendMessage(thread == null ? idle() : thread.status());
        return true;
    }
}
