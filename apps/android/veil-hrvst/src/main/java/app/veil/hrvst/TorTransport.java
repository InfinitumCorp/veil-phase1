package app.veil.hrvst;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * The {@link HrvstUsage.Transport} VEIL uses: every request goes through VEIL's Tor SOCKS proxy, never
 * direct. The host name is left unresolved so the proxy resolves it (SOCKS 5 remote DNS). If the proxy is
 * unreachable the call returns null (a network failure, retried later); it never falls back to a direct
 * connection. Blocking: call from a background executor.
 */
public final class TorTransport implements HrvstUsage.Transport {
    public static final int TIMEOUT_MILLIS = 20_000;

    private final Proxy proxy;

    /** @param socksHost the proxy's host, for VEIL the loopback address of its Tor client */
    public TorTransport(String socksHost, int socksPort) {
        this.proxy = new Proxy(Proxy.Type.SOCKS, InetSocketAddress.createUnresolved(socksHost, socksPort));
    }

    @Override
    public Integer postJson(String url, String body, String bearer) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection(proxy);
            c.setConnectTimeout(TIMEOUT_MILLIS);
            c.setReadTimeout(TIMEOUT_MILLIS);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + bearer);
            byte[] data = body.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(data.length);
            try (OutputStream out = c.getOutputStream()) { out.write(data); }
            int status = c.getResponseCode();
            drain(status >= 400 ? c.getErrorStream() : c.getInputStream());
            return status;
        } catch (IOException | RuntimeException e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static void drain(InputStream in) throws IOException {
        if (in == null) return;
        try (InputStream s = in) {
            byte[] buf = new byte[1024];
            while (s.read(buf) >= 0) { /* discard */ }
        }
    }
}
