package net.buildtheearth.earth.receiver;

import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.Objects;
import net.buildtheearth.earth.store.Archive;
import net.buildtheearth.earth.store.Database;

/** Settings come from DATABASE_URL, ARCHIVE_DIR, and optionally HOST, PORT and METRICS_PORT. Monitor describes its own. */
public final class Main {
    public static void main(String[] args) throws Exception {
        Database database = new Database(setting("DATABASE_URL"));
        String command = args.length == 0 ? "serve" : args[0];
        if (command.equals("serve") && args.length <= 1) {
            var address = new InetSocketAddress(
                    System.getenv().getOrDefault("HOST", "127.0.0.1"),
                    Integer.parseInt(System.getenv().getOrDefault("PORT", "8080")));
            var server = new ReceiverServer(address, database, new Archive(Path.of(setting("ARCHIVE_DIR"))));
            Runtime.getRuntime().addShutdownHook(new Thread(server::close));
            System.out.println("Listening on " + address);
            if (!System.getenv().getOrDefault("METRICS_PORT", "").isBlank()) {
                MapMetrics map = new MapMetrics(database, System.getenv());
                map.addTo(server.metrics);
                map.measureFolders();
                server.metrics.serve(System.getenv());
            }
        } else if (command.equals("monitor") && args.length == 1) {
            Monitor.start(database, System.getenv());
        } else if (command.equals("add-server") && args.length == 2) {
            System.out.println(database.addServer(args[1]));
        } else if (command.equals("set-team") && args.length == 3) {
            System.out.println(database.setTeam(args[1], args[2]) ? "Linked" : "No such server");
        } else if (command.equals("set-areas") && args.length == 2) {
            System.out.println("Stored " + database.setAreas(Path.of(args[1])) + " areas");
        } else if (command.equals("revoke-server") && args.length == 2) {
            System.out.println(database.revokeServer(args[1]) ? "Revoked" : "No such server");
        } else if (command.equals("convert-again") && args.length == 1) {
            System.out.println("Queued " + database.convertAgain() + " tiles");
        } else {
            System.err.println(
                    "Usage: receiver [serve | monitor | add-server NAME | revoke-server NAME | set-team NAME TEAM_ID | set-areas FILE | convert-again]");
            System.exit(2);
        }
    }

    private static String setting(String name) {
        return Objects.requireNonNull(System.getenv(name), name + " is not set");
    }
}
