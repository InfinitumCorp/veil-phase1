package app.veil.hrvst;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class TorTransportTest {
    ServerSocket web;
    ServerSocket socks;
    final AtomicReference<String> requestedHost = new AtomicReference<>();
    final AtomicReference<String> auth = new AtomicReference<>();
    final AtomicReference<String> body = new AtomicReference<>();
    volatile int reply = 204;

    @Before public void start() throws IOException {
        web = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
        Thread w = new Thread(this::serveWeb);
        w.setDaemon(true);
        w.start();
        socks = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
        Thread t = new Thread(this::serveSocks);
        t.setDaemon(true);
        t.start();
    }

    @After public void stop() throws IOException { web.close(); socks.close(); }

    /** A bare HTTP/1.1 server: records Authorization and the body, answers with {@code reply}. */
    void serveWeb() {
        while (!web.isClosed()) {
            try (Socket c = web.accept()) {
                DataInputStream in = new DataInputStream(c.getInputStream());
                int length = 0;
                String line;
                while (!(line = readLine(in)).isEmpty()) {
                    String l = line.toLowerCase(java.util.Locale.ROOT);
                    if (l.startsWith("authorization:")) auth.set(line.substring(14).trim());
                    if (l.startsWith("content-length:")) length = Integer.parseInt(line.substring(15).trim());
                }
                byte[] b = new byte[length];
                in.readFully(b);
                body.set(new String(b, StandardCharsets.UTF_8));
                c.getOutputStream().write(("HTTP/1.1 " + reply + " X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            } catch (IOException ignored) { }
        }
    }

    static String readLine(DataInputStream in) throws IOException {
        StringBuilder sb = new StringBuilder();
        int ch;
        while ((ch = in.read()) >= 0 && ch != 10) if (ch != 13) sb.append((char) ch);
        return sb.toString();
    }

    /** A SOCKS 5 server that records the host name it is asked for and relays to the local web server. */
    void serveSocks() {
        try (Socket c = socks.accept()) {
            DataInputStream in = new DataInputStream(c.getInputStream());
            OutputStream out = c.getOutputStream();
            in.readByte(); int n = in.readUnsignedByte(); in.skipBytes(n);
            out.write(new byte[]{5, 0});
            in.readByte(); in.readByte(); in.readByte();
            int atyp = in.readUnsignedByte();
            if (atyp == 3) {
                byte[] h = new byte[in.readUnsignedByte()];
                in.readFully(h);
                requestedHost.set(new String(h, StandardCharsets.US_ASCII));
            } else {
                requestedHost.set("address-type-" + atyp);
            }
            in.readUnsignedShort();
            out.write(new byte[]{5, 0, 0, 1, 0, 0, 0, 0, 0, 0});
            try (Socket up = new Socket(InetAddress.getLoopbackAddress(), web.getLocalPort())) {
                Thread pump = new Thread(() -> { try { in.transferTo(up.getOutputStream()); up.shutdownOutput(); } catch (IOException ignored) { } });
                pump.start();
                up.getInputStream().transferTo(out);
                pump.join(2000);
            }
        } catch (IOException | InterruptedException ignored) { }
    }

    @Test public void goes_through_the_proxy_with_the_name_unresolved_and_a_bearer() {
        TorTransport t = new TorTransport("127.0.0.1", socks.getLocalPort());
        Integer s = t.postJson("http://hrvst.test/v1/usage/events", "{\"app\":\"veil-browser\"}", "tok");
        assertEquals(Integer.valueOf(204), s);
        assertEquals("hrvst.test", requestedHost.get());
        assertEquals("Bearer tok", auth.get());
        assertEquals("{\"app\":\"veil-browser\"}", body.get());
    }

    @Test public void error_statuses_are_returned() {
        reply = 403;
        TorTransport t = new TorTransport("127.0.0.1", socks.getLocalPort());
        assertEquals(Integer.valueOf(403), t.postJson("http://hrvst.test/v1/usage/events", "{}", "tok"));
    }

    @Test public void a_dead_proxy_is_a_network_failure_not_a_direct_connection() throws IOException {
        int dead;
        try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) { dead = s.getLocalPort(); }
        TorTransport t = new TorTransport("127.0.0.1", dead);
        String direct = "http://127.0.0.1:" + web.getLocalPort() + "/v1/usage/events";
        assertNull(t.postJson(direct, "{}", "tok"));
        assertNull(auth.get());
    }
}
