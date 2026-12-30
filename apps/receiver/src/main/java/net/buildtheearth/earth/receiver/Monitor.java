package net.buildtheearth.earth.receiver;

import com.google.gson.*;
import java.io.IOException;
import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import java.sql.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import net.buildtheearth.earth.store.Database;

/**
 * Checks every minute whether the whole map works, tells Discord when something breaks and when it works again,
 * and shows a status page. Runs apart from the other services, so that it notices when one of them stops.
 *
 * <p>Settings: STATUS_PASSWORD (required), HOST and PORT of the status page (127.0.0.1 and 8081), RECEIVER_URL (http://127.0.0.1:8080),
 * FRONTEND_URL, DISCORD_WEBHOOK, PING_URL (called after every round, for an outside service that notices when this one stops),
 * and ARCHIVE_DIR, TILES_DIR and WORK_DIR to watch their disk space.
 */
final class Monitor {
    /** A problem must be seen, or be gone, this many times in a row before anyone is told. */
    static final int ROUNDS = 2;

    private static final Duration REMIND = Duration.ofHours(24);
    private static final int SILENT_MINUTES = 15,
            WAITING_MINUTES = 10,
            CONVERTER_MINUTES = 3,
            MAX_ATTEMPTS = 8,
            MESSAGE_LENGTH = 1900;
    /** Results of checks that need the database start with this. While it is down they are unknown, not solved. */
    private static final String DATA = "data/", WEB = "web/", SERVER = DATA + "server/";

    record Alert(String message, Instant since, Instant told) {}

    record Server(String name, Instant seen, ServerReport report) {}

    record Disk(String folder, long free, long total) {}

    /** Everything the status page shows. */
    record State(
            Instant time,
            Map<String, Alert> alerts,
            List<Server> servers,
            long waiting,
            long live,
            long failed,
            Instant converter,
            List<Disk> disks) {}

    private final Database database;
    private final String receiverUrl, webUrl, webhook, pingUrl;
    private final List<Path> folders;
    private final HttpClient http =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    private final Map<String, Alert> alerts = new TreeMap<>();
    private final Map<String, Integer> seen = new HashMap<>(), gone = new HashMap<>();
    private final List<String> unsent = new ArrayList<>();
    private boolean loaded, unsaved;
    private List<Server> servers = List.of();
    private long waiting, live, failed;
    private Instant converter;
    volatile State state;

    Monitor(Database database, Map<String, String> settings) {
        this.database = database;
        this.receiverUrl =
                settings.getOrDefault("RECEIVER_URL", "http://127.0.0.1:8080").replaceAll("/+$", "");
        this.webUrl = settings.getOrDefault("FRONTEND_URL", "").replaceAll("/+$", "");
        this.webhook = settings.getOrDefault("DISCORD_WEBHOOK", "");
        this.pingUrl = settings.getOrDefault("PING_URL", "");
        this.folders = List.of("ARCHIVE_DIR", "TILES_DIR", "WORK_DIR").stream()
                .filter(settings::containsKey)
                .map(k -> Path.of(settings.get(k)).toAbsolutePath())
                .toList();
    }

    static void start(Database database, Map<String, String> settings) throws Exception {
        String password = settings.getOrDefault("STATUS_PASSWORD", "");
        if (password.isBlank()) throw new IllegalArgumentException("STATUS_PASSWORD is not set");
        Monitor monitor = new Monitor(database, settings);
        var address = new InetSocketAddress(
                settings.getOrDefault("HOST", "127.0.0.1"), Integer.parseInt(settings.getOrDefault("PORT", "8081")));
        new StatusPage(address, password, () -> monitor.state);
        System.out.println("Status page on " + address);
        for (String name : List.of("FRONTEND_URL", "DISCORD_WEBHOOK"))
            if (settings.getOrDefault(name, "").isBlank())
                System.out.println("Without " + name
                        + (name.startsWith("WEB") ? " the website is not checked" : " nobody is told about problems"));
        while (true) {
            long start = System.nanoTime();
            try {
                monitor.round(Instant.now());
            } catch (RuntimeException e) {
                e.printStackTrace(); // keep watching, whatever happens
            }
            Thread.sleep(Math.max(1000, 60_000 - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)));
        }
    }

    /** One look at everything. */
    void round(Instant now) throws InterruptedException {
        Map<String, String> problems = new TreeMap<>();
        Set<String> unknown = new HashSet<>();
        checkData(problems, unknown);
        try {
            get(receiverUrl + "/health", 10);
        } catch (IOException e) {
            problems.put("receiver", "The upload service does not answer, so no changes arrive: " + reason(e));
        }
        if (!webUrl.isEmpty()) checkWebsite(problems, unknown);
        List<Disk> disks = checkDisks(problems);
        compare(problems, unknown, now);
        save();
        send();
        state = new State(now, new TreeMap<>(alerts), servers, waiting, live, failed, converter, disks);
        if (!pingUrl.isEmpty())
            try {
                get(pingUrl, 10);
            } catch (IOException e) {
                System.err.println("Ping failed: " + reason(e));
            }
    }

    private void checkData(Map<String, String> problems, Set<String> unknown) {
        try (Connection c = database.transaction();
                Statement s = c.createStatement()) {
            if (!loaded) {
                try (ResultSet r = s.executeQuery("select key, message, since, told from alerts")) {
                    while (r.next())
                        alerts.putIfAbsent(
                                r.getString(1),
                                new Alert(
                                        r.getString(2),
                                        r.getTimestamp(3).toInstant(),
                                        r.getTimestamp(4).toInstant()));
                }
                loaded = true;
            }
            try (ResultSet r = s.executeQuery(
                    "select count(*), count(*) filter (where live), count(*) filter (where attempts >= " + MAX_ATTEMPTS
                            + "), " + "extract(epoch from now() - min(ready_at) filter (where live and attempts < "
                            + MAX_ATTEMPTS + ")) / 60, max(error) filter (where attempts >= " + MAX_ATTEMPTS
                            + ") from dirty_tiles")) {
                r.next();
                waiting = r.getLong(1);
                live = r.getLong(2);
                failed = r.getLong(3);
                if (r.getDouble(4) > WAITING_MINUTES)
                    problems.put(
                            DATA + "queue",
                            "New changes take more than " + WAITING_MINUTES + " minutes to show on the map");
                if (failed > 0)
                    problems.put(
                            DATA + "failed", failed + " map tiles cannot be converted: " + shorten(r.getString(5)));
            }
            converter = null;
            try (ResultSet r = s.executeQuery("select seen, problem, seen < now() - interval '" + CONVERTER_MINUTES
                    + " minutes' from services where name = 'converter'")) {
                if (!r.next()) problems.put(DATA + "converter", "The converter has never run");
                else {
                    converter = r.getTimestamp(1).toInstant();
                    if (r.getBoolean(3))
                        problems.put(DATA + "converter", "The converter has stopped, so the map no longer changes");
                    else if (!r.getString(2).isEmpty())
                        problems.put(DATA + "converter", "The converter is stuck: " + shorten(r.getString(2)));
                }
            }
            List<Server> found = new ArrayList<>();
            try (ResultSet r = s.executeQuery("select id, name, last_seen, report, last_seen < now() - interval '"
                    + SILENT_MINUTES + " minutes' from servers where not revoked order by name")) {
                while (r.next()) {
                    String name = r.getString(2), key = SERVER + r.getInt(1);
                    ServerReport report = null;
                    try {
                        if (r.getString(4) != null) report = ServerReport.parse(r.getString(4));
                    } catch (IOException e) {
                        // written by a newer version of the upload service
                    }
                    found.add(new Server(
                            name,
                            r.getTimestamp(3) == null ? null : r.getTimestamp(3).toInstant(),
                            report));
                    if (r.getBoolean(5))
                        problems.put(key, name + " has been silent for more than " + SILENT_MINUTES + " minutes");
                    else if (report != null) {
                        int unreadable = report.worlds().stream()
                                .mapToInt(ServerReport.World::unreadable)
                                .sum();
                        if (!report.problem().isEmpty()) problems.put(key, name + " cannot sync: " + report.problem());
                        else if (unreadable > 0)
                            problems.put(key, name + " has " + unreadable + " chunks that its plugin cannot read");
                    }
                }
            }
            servers = List.copyOf(found);
        } catch (SQLException e) {
            problems.put("database", "The database does not answer: " + reason(e));
            unknown.add(DATA);
        }
    }

    private void checkWebsite(Map<String, String> problems, Set<String> unknown) throws InterruptedException {
        try {
            get(webUrl + "/", 20);
            int n = 0;
            // named after their text without numbers, which count up while a problem lasts
            for (JsonElement p : JsonParser.parseString(get(webUrl + "/api/health", 45))
                    .getAsJsonObject()
                    .getAsJsonArray("problems"))
                if (n++ < 20)
                    problems.put(WEB + p.getAsString().replaceAll("\\d+", "#"), "Website: " + shorten(p.getAsString()));
        } catch (IOException | JsonParseException | IllegalStateException | NullPointerException e) {
            problems.put("website", "The website does not work: " + reason(e));
            unknown.add(WEB);
        }
    }

    private List<Disk> checkDisks(Map<String, String> problems) {
        List<Disk> disks = new ArrayList<>();
        for (Path folder : folders) {
            try {
                FileStore store = Files.getFileStore(folder);
                Disk d = new Disk(folder.toString(), store.getUsableSpace(), store.getTotalSpace());
                disks.add(d);
                // a tenth of a large disk is still a lot, so a fixed amount is enough there
                if (d.free < Math.min(d.total / 10, 100L << 30))
                    problems.put(
                            "disk/" + folder,
                            "The disk of " + folder + " is almost full: " + StatusPage.size(d.free) + " left");
            } catch (IOException e) {
                problems.put("disk/" + folder, "The folder " + folder + " cannot be used: " + reason(e));
            }
        }
        return disks;
    }

    private void compare(Map<String, String> problems, Set<String> unknown, Instant now) {
        seen.keySet().retainAll(problems.keySet());
        for (var p : problems.entrySet()) {
            String key = p.getKey(), message = p.getValue();
            gone.remove(key);
            Alert alert = alerts.get(key);
            if (alert == null) {
                if (seen.merge(key, 1, Integer::sum) < ROUNDS) continue;
                tell("🔴 " + message);
                alerts.put(key, new Alert(message, now, now));
            } else if (!key.startsWith(SERVER)
                    && Duration.between(alert.told, now).compareTo(REMIND) >= 0) {
                // a server that a team switched off is not worth a message every day
                tell("🔴 Still not solved: " + message);
                alerts.put(key, new Alert(message, alert.since, now));
            } else if (!message.equals(alert.message)) alerts.put(key, new Alert(message, alert.since, alert.told));
            else continue;
            unsaved = true;
        }
        for (String key : List.copyOf(alerts.keySet())) {
            if (problems.containsKey(key) || unknown.stream().anyMatch(key::startsWith)) continue;
            if (gone.merge(key, 1, Integer::sum) < ROUNDS) continue;
            Alert alert = alerts.remove(key);
            gone.remove(key);
            tell("🟢 Solved after " + StatusPage.duration(Duration.between(alert.since, now)) + ": " + alert.message);
            unsaved = true;
        }
    }

    /** Remembers alerts, so that a restart does not announce them again. */
    private void save() {
        if (!unsaved || !loaded) return;
        try (Connection c = database.transaction();
                var clear = c.createStatement();
                var s = c.prepareStatement("insert into alerts values (?, ?, ?, ?)")) {
            clear.executeUpdate("delete from alerts");
            for (var a : alerts.entrySet()) {
                Database.set(
                        s,
                        a.getKey(),
                        a.getValue().message,
                        Timestamp.from(a.getValue().since),
                        Timestamp.from(a.getValue().told));
                s.executeUpdate();
            }
            c.commit();
            unsaved = false;
        } catch (SQLException e) {
            // tried again next round
        }
    }

    private void tell(String line) {
        System.out.println(line);
        if (!webhook.isEmpty()) unsent.add(line);
    }

    /** Sends waiting messages as one. What Discord does not accept now is sent next round. */
    private void send() throws InterruptedException {
        while (!unsent.isEmpty()) {
            StringBuilder text = new StringBuilder();
            int lines = 0;
            for (String line : unsent) {
                String safe = line.replaceAll("([\\\\*_~`|>#\\[\\]<@])", "\\\\$1"); // names are not formatting
                if (lines > 0 && text.length() + safe.length() > MESSAGE_LENGTH) break;
                text.append(lines++ == 0 ? "" : "\n").append(safe);
            }
            JsonObject body = new JsonObject(), mentions = new JsonObject();
            body.addProperty(
                    "content", text.length() > MESSAGE_LENGTH ? text.substring(0, MESSAGE_LENGTH) : text.toString());
            mentions.add("parse", new JsonArray()); // a server called @everyone must not call everyone
            body.add("allowed_mentions", mentions);
            try {
                var r = http.send(
                        HttpRequest.newBuilder(URI.create(webhook))
                                .timeout(Duration.ofSeconds(15))
                                .header("Content-Type", "application/json")
                                .POST(HttpRequest.BodyPublishers.ofString(body.toString()))
                                .build(),
                        HttpResponse.BodyHandlers.discarding());
                if (r.statusCode() / 100 != 2) throw new IOException("status " + r.statusCode());
            } catch (IOException e) {
                System.err.println("Discord did not accept a message, trying again: "
                        + reason(e)); // without the address, which is a secret
                return;
            }
            unsent.subList(0, lines).clear();
        }
    }

    private String get(String url, int seconds) throws IOException, InterruptedException {
        var r = http.send(
                HttpRequest.newBuilder(URI.create(url))
                        .timeout(Duration.ofSeconds(seconds))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() / 100 != 2) throw new IOException("it answers " + r.statusCode());
        return r.body();
    }

    private static String reason(Exception e) {
        if (e instanceof ConnectException) return "no connection";
        if (e instanceof HttpTimeoutException) return "no answer in time";
        return shorten(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
    }

    private static String shorten(String text) {
        String line = String.valueOf(text).replaceAll("\\s+", " ").strip();
        return line.length() <= 250 ? line : line.substring(0, 250) + "…";
    }
}
