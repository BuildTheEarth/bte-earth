package net.buildtheearth.earth.sync;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;

public final class HttpUploader implements Uploader, AutoCloseable {
    private final HttpClient client =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(20)).build();
    private final String base, token;
    private final RateLimiter limiter;

    public HttpUploader(String url, String token, RateLimiter limiter) {
        URI uri = URI.create(url);
        boolean local = List.of("localhost", "127.0.0.1", "[::1]").contains(String.valueOf(uri.getHost()));
        if (!"https".equals(uri.getScheme()) && !("http".equals(uri.getScheme()) && local))
            throw new IllegalArgumentException("The map address must start with https://");
        this.base = url.replaceAll("/+$", "") + "/v1/";
        this.token = token;
        this.limiter = limiter;
    }

    /** Announces a world and where its block 0, 0, 0 lies on the BTE grid. */
    public void register(String world, int offsetX, int offsetY, int offsetZ) throws IOException, InterruptedException {
        send(request("worlds/" + name(world) + "?x=" + offsetX + "&y=" + offsetY + "&z=" + offsetZ)
                .PUT(HttpRequest.BodyPublishers.noBody()));
    }

    @Override
    public void upload(String world, boolean live, List<ChunkBatch.Update> updates)
            throws IOException, InterruptedException {
        byte[] body = ChunkBatch.encode(updates);
        limiter.use(body.length);
        send(request("worlds/" + name(world) + "/chunks?live=" + live)
                .POST(HttpRequest.BodyPublishers.ofByteArray(body)));
    }

    /** Replaces the players shown for this server. They disappear by themselves if this is not repeated. */
    public void sendPlayers(String json) throws IOException, InterruptedException {
        send(request("players").timeout(Duration.ofSeconds(10)).POST(HttpRequest.BodyPublishers.ofString(json)));
    }

    /** Replaces the warps shown for this server. The map keeps them until the next time. */
    public void sendWarps(String json) throws IOException, InterruptedException {
        send(request("warps").timeout(Duration.ofSeconds(20)).POST(HttpRequest.BodyPublishers.ofString(json)));
    }

    /** Tells the map how this server is doing. */
    public void sendStatus(String json) throws IOException, InterruptedException {
        send(request("status").timeout(Duration.ofSeconds(20)).POST(HttpRequest.BodyPublishers.ofString(json)));
    }

    private static String name(String world) {
        return URLEncoder.encode(world, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create(base + path))
                .timeout(Duration.ofMinutes(5))
                .header("Authorization", "Bearer " + token);
    }

    private void send(HttpRequest.Builder request) throws IOException, InterruptedException {
        HttpResponse<String> r = client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() == 401) throw new IOException("The map refused this server's token");
        if (r.statusCode() / 100 != 2)
            throw new IOException(
                    "The map answered " + r.statusCode() + ": " + r.body().strip());
    }

    @Override
    public void close() {
        client.shutdownNow();
    }
}
