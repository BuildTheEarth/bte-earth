package net.bteearth.store;

import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.DoubleAdder;

/**
 * Numbers for Prometheus. Counts what happens and asks for the rest when Prometheus calls.
 * They are served on a port of their own, METRICS_PORT, because they are not meant for the public.
 */
public final class Metrics {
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
        counters.get(counter).computeIfAbsent(labels(labels), k -> new DoubleAdder()).add(amount);
    }

    private static String labels(String... labels) {
        if (labels.length == 0) return "";
        StringJoiner out = new StringJoiner(",", "{", "}");
        for (int i = 0; i < labels.length; i += 2)
            out.add(labels[i] + "=\"" + labels[i + 1].replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + '"');
        return out.toString();
    }

    /** One answer, in Prometheus' text format. */
    public final class Page {
        private final Map<String, StringBuilder> lines = new TreeMap<>();

        public void add(String gauge, double value, String... labels) {
            line(gauge, labels(labels), value);
        }

        private void line(String name, String labels, double value) {
            String number = value == Math.rint(value) && Math.abs(value) < 1e15 ? Long.toString((long) value) : Double.toString(value);
            lines.computeIfAbsent(name, n -> {
                Kind kind = Objects.requireNonNull(kinds.get(n), n);
                return new StringBuilder("# HELP " + n + ' ' + kind.help + "\n# TYPE " + n + ' ' + kind.type + '\n');
            }).append(name).append(labels).append(' ').append(number).append('\n');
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
        if (!port.isBlank()) serve(new InetSocketAddress(settings.getOrDefault("HOST", "127.0.0.1"), Integer.parseInt(port)));
    }

    public HttpServer serve(InetSocketAddress address) throws IOException {
        HttpServer http = HttpServer.create(address, 0);
        http.createContext("/", e -> {
            try (e) {
                if (!e.getRequestURI().getPath().equals("/metrics")) {
                    e.sendResponseHeaders(404, -1);
                    return;
                }
                byte[] body = text().getBytes(StandardCharsets.UTF_8);
                e.getResponseHeaders().set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
                e.sendResponseHeaders(200, body.length);
                e.getResponseBody().write(body);
            }
        });
        // one at a time is enough, and never keeps the program running
        http.setExecutor(Executors.newSingleThreadExecutor(Thread.ofPlatform().daemon().name("metrics").factory()));
        http.start();
        System.out.println("Metrics on " + address);
        return http;
    }
}
