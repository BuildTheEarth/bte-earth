package net.buildtheearth.earth.receiver;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.*;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.function.Supplier;

/** Shows the last look of the monitor to staff. Any user name works with the right password. */
final class StatusPage {
    private final HttpServer http;

    StatusPage(InetSocketAddress address, String password, Supplier<Monitor.State> state) throws IOException {
        http = HttpServer.create(address, 0);
        http.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
        http.createContext("/", e -> {
            try (e) {
                boolean allowed = allowed(e.getRequestHeaders().getFirst("Authorization"), password);
                Monitor.State s = state.get();
                byte[] body = (!allowed
                                ? "Password required"
                                : s == null
                                        ? "The first check is still running. Reload in a moment."
                                        : page(s, Instant.now()))
                        .getBytes(StandardCharsets.UTF_8);
                e.getResponseHeaders()
                        .set(
                                "Content-Type",
                                allowed && s != null ? "text/html; charset=utf-8" : "text/plain; charset=utf-8");
                e.getResponseHeaders().set("Cache-Control", "no-store");
                if (!allowed)
                    e.getResponseHeaders()
                            .set("WWW-Authenticate", "Basic realm=\"BTE Earth status\", charset=\"UTF-8\"");
                e.sendResponseHeaders(allowed ? 200 : 401, body.length);
                e.getResponseBody().write(body);
            }
        });
        http.start();
    }

    int port() {
        return http.getAddress().getPort();
    }

    void close() {
        http.stop(0);
    }

    private static boolean allowed(String header, String password) {
        if (header == null || !header.startsWith("Basic ")) return false;
        try {
            String login = new String(Base64.getDecoder().decode(header.substring(6)), StandardCharsets.UTF_8);
            byte[] given = login.substring(login.indexOf(':') + 1).getBytes(StandardCharsets.UTF_8);
            return MessageDigest.isEqual(given, password.getBytes(StandardCharsets.UTF_8));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static String page(Monitor.State s, Instant now) {
        StringBuilder h = new StringBuilder(HEAD);
        boolean old = Duration.between(s.time(), now).toMinutes() >= 5;
        int n = s.alerts().size();
        h.append("<h1 class=\"")
                .append(old || n > 0 ? "bad" : "good")
                .append("\">")
                .append(
                        old
                                ? "The monitor is stuck"
                                : n == 0 ? "Everything works" : n == 1 ? "1 problem" : n + " problems")
                .append("</h1><p>Checked ")
                .append(ago(s.time(), now))
                .append("</p>");
        if (n > 0) {
            h.append("<ul>");
            s.alerts().values().stream()
                    .sorted(Comparator.comparing(Monitor.Alert::since))
                    .forEach(a -> h.append("<li>")
                            .append(escape(a.message()))
                            .append("<small>Started ")
                            .append(ago(a.since(), now))
                            .append("</small></li>"));
            h.append("</ul>");
        }
        h.append("<h2>Map</h2><dl>");
        row(
                h,
                "Changes waiting",
                s.waiting() == 0 ? "None" : "%,d tiles, %,d of them recent edits".formatted(s.waiting(), s.live()));
        row(h, "Tiles that failed", s.failed() == 0 ? "None" : "%,d".formatted(s.failed()));
        row(h, "Converter last seen", s.converter() == null ? "Never" : ago(s.converter(), now));
        for (var d : s.disks()) row(h, "Free for " + d.folder(), size(d.free()) + " of " + size(d.total()));
        h.append("</dl><h2>Team servers</h2>");
        if (s.servers().isEmpty()) h.append("<p>None yet. Add one with <code>receiver add-server NAME</code>.</p>");
        else {
            h.append("<div class=\"scroll\"><table><tr><th>Server<th>Last seen<th>Sync<th>Minecraft<th>Plugin</tr>");
            for (var server : s.servers()) {
                var r = server.report();
                StringBuilder sync = new StringBuilder();
                if (r != null)
                    for (var w : r.worlds()) {
                        if (!sync.isEmpty()) sync.append("<br>");
                        sync.append(escape(w.name()))
                                .append(
                                        w.waiting() == 0
                                                ? ": up to date"
                                                : ": first sync, %,d region files left".formatted(w.waiting()));
                        if (w.unreadable() > 0) sync.append(", %,d unreadable chunks".formatted(w.unreadable()));
                    }
                h.append("<tr><td>")
                        .append(escape(server.name()))
                        .append("<td>")
                        .append(server.seen() == null ? "Never" : ago(server.seen(), now))
                        .append("<td>")
                        .append(sync.isEmpty() ? "Unknown" : sync)
                        .append("<td>")
                        .append(r == null ? "" : escape(r.game()))
                        .append("<td>")
                        .append(r == null ? "" : escape(r.plugin()))
                        .append("</tr>");
            }
            h.append("</table></div>");
        }
        return h.append("</main>").toString();
    }

    private static void row(StringBuilder h, String name, String value) {
        h.append("<dt>").append(escape(name)).append("<dd>").append(escape(value));
    }

    static String escape(String s) {
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    static String size(long bytes) {
        return bytes >= 1L << 40
                ? "%.1f TB".formatted(Locale.ROOT, bytes / (double) (1L << 40))
                : "%d GB".formatted(bytes >> 30);
    }

    static String duration(Duration d) {
        long m = Math.max(0, d.toMinutes());
        if (m < 1) return "less than a minute";
        long value = m < 60 ? m : m < 48 * 60 ? m / 60 : m / 1440;
        return value + (m < 60 ? " minute" : m < 48 * 60 ? " hour" : " day") + (value == 1 ? "" : "s");
    }

    private static String ago(Instant t, Instant now) {
        return duration(Duration.between(t, now)) + " ago";
    }

    private static final String HEAD = """
            <!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="30"><title>BTE Earth status</title>
            <style>
            body { margin: 0; background: #dfe7f5; color: #17223b; font: 15px/1.5 Rubik, system-ui, sans-serif; }
            main { box-sizing: border-box; max-width: 940px; margin: 0 auto; min-height: 100vh; padding: 32px clamp(16px, 4vw, 44px) 48px; background: #fff; }
            h1 { display: flex; align-items: center; gap: 14px; margin: 0; font-size: 28px; line-height: 1.2; }
            h1::before { content: ''; width: 22px; height: 22px; background: #2f9e4f; clip-path: polygon(0 4px, 4px 4px, 4px 0, calc(100% - 4px) 0, calc(100% - 4px) 4px, 100% 4px, 100% calc(100% - 4px), calc(100% - 4px) calc(100% - 4px), calc(100% - 4px) 100%, 4px 100%, 4px calc(100% - 4px), 0 calc(100% - 4px)); }
            h1.bad::before { background: #e0453a; }
            h2 { margin: 32px 0 8px; font-size: 18px; }
            p { margin: 4px 0; color: #55617a; }
            ul { margin: 18px 0 0; padding: 0; list-style: none; }
            li { margin-top: 8px; padding: 12px 16px; background: #fdeceb; overflow-wrap: anywhere; }
            small { display: block; color: #55617a; font-size: 13px; }
            dl { display: grid; grid-template-columns: minmax(130px, auto) 1fr; gap: 6px 24px; margin: 0; }
            dt { color: #55617a; overflow-wrap: anywhere; } dd { margin: 0; }
            .scroll { overflow-x: auto; }
            @media (max-width: 600px) { dl { display: block; } dd { margin-bottom: 10px; } th, td { white-space: nowrap; } }
            table { width: 100%; border-collapse: collapse; } th { color: #55617a; font-weight: 500; text-align: left; }
            th, td { padding: 9px 16px 9px 0; border-bottom: 2px solid #edf1f8; vertical-align: top; }
            code { padding: 2px 6px; background: #edf1f8; }
            </style><main>
            """;
}
