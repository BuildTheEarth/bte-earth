package net.buildtheearth.earth.plugin;

import com.google.gson.*;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.ConnectException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.logging.Level;
import java.util.logging.Logger;
import net.buildtheearth.earth.sync.*;

/** Syncs all published worlds in turn, at the lowest priority. */
final class SyncThread extends Thread {
    record Source(String name, Path regions, int x, int y, int z) {}

    private final List<Source> sources;
    private final HttpUploader uploader;
    private final ChunkStripper stripper;
    private final RateLimiter disk;
    private final Path states;
    private final int interval;
    private final Logger logger;
    private final String pluginVersion, gameVersion;
    private final Map<String, WorldSync.Progress> progress = Collections.synchronizedMap(new LinkedHashMap<>());
    private volatile long uploaded;
    private volatile String problem;

    SyncThread(
            List<Source> sources,
            HttpUploader uploader,
            ChunkStripper stripper,
            RateLimiter disk,
            Path states,
            int interval,
            Logger logger,
            String pluginVersion,
            String gameVersion) {
        super("BTE Earth sync");
        setDaemon(true);
        setPriority(MIN_PRIORITY);
        this.sources = sources;
        this.uploader = uploader;
        this.stripper = stripper;
        this.disk = disk;
        this.states = states;
        this.interval = interval;
        this.logger = logger;
        this.pluginVersion = pluginVersion;
        this.gameVersion = gameVersion;
    }

    @Override
    public void run() {
        Map<Source, WorldSync> syncs = new LinkedHashMap<>();
        int failures = 0;
        while (!isInterrupted()) {
            long start = System.currentTimeMillis();
            boolean more = false;
            try {
                for (Source s : sources) {
                    WorldSync sync = syncs.get(s);
                    if (sync == null) {
                        uploader.register(s.name, s.x, s.y, s.z);
                        Path state = states.resolve(URLEncoder.encode(s.name, StandardCharsets.UTF_8));
                        syncs.put(
                                s,
                                sync = new WorldSync(
                                        s.name, s.regions, state, stripper, uploader, disk, logger::warning));
                    }
                    // changes everywhere are checked again at least once per interval, also during the first sync
                    WorldSync.Progress p = sync.pass(interval * 1000L / sources.size());
                    uploaded += p.uploaded();
                    WorldSync.Progress before = progress.put(s.name, p);
                    if (p.waiting() == 0 && before != null && before.waiting() > 0)
                        logger.info("First sync of " + s.name + " is complete");
                    more |= p.waiting() > 0;
                }
                if (problem != null) logger.info("Syncing with the map again");
                problem = null;
                failures = 0;
                uploader.sendStatus(report());
                if (!more) sleep(Math.max(0, start + interval * 1000L - System.currentTimeMillis()));
            } catch (InterruptedException e) {
                break;
            } catch (Exception e) {
                // the map or network may be down for a while: say so once, then retry quietly
                if (isInterrupted()) break;
                if (problem == null) {
                    if (e instanceof IOException || e instanceof UncheckedIOException)
                        logger.warning("Sync paused, retrying: " + reason(e));
                    else logger.log(Level.WARNING, "Sync paused, retrying", e);
                }
                problem = reason(e);
                try {
                    uploader.sendStatus(
                            report()); // the map may be fine and the trouble here, such as an unreadable disk
                } catch (IOException | InterruptedException unreachable) {
                    if (unreachable instanceof InterruptedException) break;
                }
                try {
                    sleep(Math.min(300, 10L << Math.min(failures++, 5)) * 1000);
                } catch (InterruptedException stop) {
                    break;
                }
            }
        }
        uploader.close();
    }

    static String reason(Exception e) {
        if (e instanceof ConnectException) return "the map cannot be reached";
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    /** What the people who run the map see about this server. */
    private String report() {
        JsonObject o = new JsonObject();
        o.addProperty("plugin", pluginVersion);
        o.addProperty("game", gameVersion);
        o.addProperty("problem", problem == null ? "" : problem);
        JsonArray worlds = new JsonArray();
        synchronized (progress) {
            progress.forEach((name, p) -> {
                JsonObject w = new JsonObject();
                w.addProperty("name", name);
                w.addProperty("waiting", p.waiting());
                w.addProperty("unreadable", p.unreadable());
                worlds.add(w);
            });
        }
        o.add("worlds", worlds);
        return o.toString();
    }

    String status() {
        StringBuilder s = new StringBuilder("BTE Earth: " + uploaded + " chunks sent since start");
        synchronized (progress) {
            progress.forEach((w, p) -> s.append("\n")
                    .append(w)
                    .append(
                            p.waiting() == 0
                                    ? ": up to date"
                                    : ": first sync running, " + p.waiting() + " region files left")
                    .append(p.unreadable() == 0 ? "" : ", " + p.unreadable() + " chunks cannot be read"));
        }
        if (problem != null) s.append("\nPaused, retrying: ").append(problem);
        return s.toString();
    }

    void shutDown() {
        interrupt();
        try {
            join(5000); // unfinished uploads are simply sent again after a restart
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
