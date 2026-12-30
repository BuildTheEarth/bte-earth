package net.buildtheearth.earth.store;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.DoubleAdder;
import java.util.concurrent.locks.LockSupport;

/**
 * Numbers for Prometheus. Counts what happens and asks for the rest when Prometheus calls.
 * They are served on a port of their own, METRICS_PORT, because they are not meant for the public.
 */
public final class Metrics {
    /** A caller that has not finished its question by then gets no answer. */
    private static final int LONGEST_CALL_MS = 2000;

    /** Looks something up for one answer. */
    public interface Source {
        void write(Page page) throws Exception;
    }

    private record Kind(String type, String help) {}

    private final Map<String, Kind> kinds = new ConcurrentHashMap<>();
    /** Per name, the labels as Prometheus writes them. */
    private final Map<String, Map<String, DoubleAdder>> counters = new ConcurrentSkipListMap<>();

    private final List<Source> sources = new CopyOnWriteArrayList<>();

    public Metrics() {
        gauge("jvm_memory_used_bytes", "Memory in use by Java");
        gauge("jvm_memory_max_bytes", "Most memory that Java may use");
        source(page -> {
            Runtime r = Runtime.getRuntime();
            page.add("jvm_memory_used_bytes", r.totalMemory() - r.freeMemory(), "area", "heap");
            page.add("jvm_memory_max_bytes", r.maxMemory(), "area", "heap");
        });
    }

    /** Announces a number that only goes up. Without labels it starts at 0, so that the first event is seen as a change. */
    public Metrics counter(String name, String help, boolean labels) {
        kinds.put(name, new Kind("counter", help));
        counters.put(name, new ConcurrentSkipListMap<>());
        if (!labels) add(name, 0);
        return this;
    }

    public Metrics gauge(String name, String help) {
        kinds.put(name, new Kind("gauge", help));
        return this;
    }

    public Metrics source(Source source) {
        sources.add(source);
        return this;
    }

    /** @param labels name, value, name, value */
    public void add(String counter, double amount, String... labels) {
        counters.get(counter)
                .computeIfAbsent(labels(labels), k -> new DoubleAdder())
                .add(amount);
    }

    private static String labels(String... labels) {
        if (labels.length == 0) return "";
        StringJoiner out = new StringJoiner(",", "{", "}");
        for (int i = 0; i < labels.length; i += 2)
            out.add(labels[i] + "=\""
                    + labels[i + 1].replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + '"');
        return out.toString();
    }

    /** One answer, in Prometheus' text format. */
    public final class Page {
        private final Map<String, StringBuilder> lines = new TreeMap<>();

        public void add(String gauge, double value, String... labels) {
            line(gauge, labels(labels), value);
        }

        private void line(String name, String labels, double value) {
            String number = value == Math.rint(value) && Math.abs(value) < 1e15
                    ? Long.toString((long) value)
                    : Double.toString(value);
            lines.computeIfAbsent(name, n -> {
                        Kind kind = Objects.requireNonNull(kinds.get(n), n);
                        return new StringBuilder(
                                "# HELP " + n + ' ' + kind.help + "\n# TYPE " + n + ' ' + kind.type + '\n');
                    })
                    .append(name)
                    .append(labels)
                    .append(' ')
                    .append(number)
                    .append('\n');
        }
    }

    /** A source that fails leaves its numbers out, so that a graph shows a gap instead of something wrong. */
    String text() {
        Page page = new Page();
        counters.forEach((name, series) -> series.forEach((labels, sum) -> page.line(name, labels, sum.sum())));
        for (Source s : sources) {
            try {
                s.write(page);
            } catch (Exception e) {
                System.err.println("Metrics are incomplete: " + e);
            }
        }
        return String.join("", page.lines.values());
    }

    /** Serves /metrics when METRICS_PORT is set. HOST is the address to listen on. */
    public void serve(Map<String, String> settings) throws IOException {
        String port = settings.getOrDefault("METRICS_PORT", "");
        if (!port.isBlank())
            serve(new InetSocketAddress(settings.getOrDefault("HOST", "127.0.0.1"), Integer.parseInt(port)));
    }

    /**
     * Answers one call at a time until the socket is closed. Java's own HttpServer is not used: it stops for good when memory is short
     * for a moment, and a call that never ends blocks all others.
     */
    public ServerSocket serve(InetSocketAddress address) throws IOException {
        ServerSocket server = new ServerSocket();
        server.bind(address);
        // never keeps the program running
        Thread.ofPlatform().daemon().name("metrics").start(() -> {
            while (!server.isClosed()) {
                try (Socket call = server.accept()) {
                    answer(call);
                } catch (Throwable e) {
                    // the caller went away or memory is short: go on with the next one, but not in a tight loop
                    LockSupport.parkNanos(100_000_000);
                }
            }
        });
        System.out.println("Metrics on " + address);
        return server;
    }

    private void answer(Socket call) throws IOException {
        long end = System.nanoTime() + LONGEST_CALL_MS * 1_000_000L;
        StringBuilder request = new StringBuilder();
        while (request.indexOf("\r\n\r\n") < 0) {
            long left = (end - System.nanoTime()) / 1_000_000;
            if (left <= 0 || request.length() > 16_384) return;
            call.setSoTimeout((int) left);
            int b = call.getInputStream().read();
            if (b < 0) return;
            request.append((char) b);
        }
        String[] first = request.substring(0, request.indexOf("\r\n")).split(" ");
        boolean found = first.length > 1 && first[1].split("\\?", 2)[0].equals("/metrics");
        byte[] body = found ? text().getBytes(StandardCharsets.UTF_8) : new byte[0];
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes(("HTTP/1.1 " + (found ? "200 OK" : "404 Not Found")
                        + "\r\nContent-Type: text/plain; version=0.0.4; charset=utf-8\r\nContent-Length: " + body.length
                        + "\r\nConnection: close\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        out.writeBytes(body);
        call.getOutputStream().write(out.toByteArray());
    }
}
