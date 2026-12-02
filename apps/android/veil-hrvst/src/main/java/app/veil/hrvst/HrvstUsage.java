package app.veil.hrvst;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;

/**
 * HRVST usage sender for VEIL on Android, following the official collector and matching
 * apps/apple/Veil/HRVSTUsage.swift. Always on: no switch. Idle until an https /v1/usage endpoint is
 * configured (none is invented) and a Cumulus ID token is present. Calls are synchronous; the app runs
 * them on its own background executor, and the transport must go through VEIL's Tor proxy.
 */
public final class HrvstUsage {
    public interface Transport { Integer postJson(String url, String body, String bearer); }
    public interface TokenSource { String token(); }
    public interface Clock { long nowMillis(); }

    public static final int FLUSH_AT = 20;
    public static final long RETRY_MILLIS = 30_000L;

    private static final class Event {
        final String name; final String at; final Map<String, Object> props;
        Event(String name, String at, Map<String, Object> props) { this.name = name; this.at = at; this.props = props; }
    }

    private final String base;
    private final String app;
    private final Transport transport;
    private final TokenSource tokens;
    private final Clock clock;
    private final Deque<Event> queue = new ArrayDeque<>();
    private boolean recordCreated;
    private long recordFailedAt = -1;
    private long sendFailedAt = -1;

    /** endpoint null or invalid, or app invalid: nothing is ever sent. */
    public HrvstUsage(String endpoint, String app, Transport transport, TokenSource tokens, Clock clock) {
        String a = app == null ? HrvstRules.DEFAULT_APP : app;
        this.base = HrvstRules.isValidApp(a) ? HrvstRules.normalizeEndpoint(endpoint) : null;
        this.app = a;
        this.transport = transport;
        this.tokens = tokens;
        this.clock = clock;
    }

    public boolean isCollecting() { return base != null && tokens.token() != null; }

    public synchronized int queued() { return queue.size(); }

    /** Records one action. Ignored while signed out, unconfigured, or with an invalid name. */
    public synchronized void track(String name, Map<String, Object> props) {
        if (!isCollecting() || !HrvstRules.isValidName(name)) return;
        while (queue.size() >= HrvstRules.MAX_QUEUE) queue.pollFirst();
        queue.addLast(new Event(name, iso(clock.nowMillis()), HrvstRules.clean(props)));
        enable();
        if (queue.size() >= FLUSH_AT && !failedRecently(sendFailedAt)) flush();
    }

    /** A person just signed in: drop anything left from an earlier session, then create the record. */
    public synchronized void beginSession() { reset(); enable(); }

    /** Sign-out or New Identity. */
    public synchronized void forget() { reset(); }

    /** POST /consents { app } once per sign-in. No UI. Returns whether the record exists. */
    public synchronized boolean enable() {
        if (recordCreated) return true;
        String bearer = tokens.token();
        if (base == null || bearer == null || failedRecently(recordFailedAt)) return false;
        Integer status = transport.postJson(base + "/consents", "{\"app\":" + str(app) + "}", bearer);
        if (HrvstRules.classify(status) == HrvstRules.Outcome.SENT) {
            recordCreated = true; recordFailedAt = -1;
            return true;
        }
        recordFailedAt = clock.nowMillis();
        return false;
    }

    /** Sends up to 100 waiting events. */
    public synchronized void flush() {
        String bearer = tokens.token();
        if (base == null || bearer == null || queue.isEmpty() || !enable()) return;
        List<Event> batch = new ArrayList<>();
        while (batch.size() < HrvstRules.MAX_BATCH && !queue.isEmpty()) batch.add(queue.pollFirst());
        Integer status = transport.postJson(base + "/events", eventsBody(batch), bearer);
        switch (HrvstRules.classify(status)) {
            case SENT: sendFailedAt = -1; break;
            case DROP: break;
            default:
                sendFailedAt = clock.nowMillis();
                for (int i = batch.size() - 1; i >= 0; i--) queue.addFirst(batch.get(i));
                while (queue.size() > HrvstRules.MAX_QUEUE) queue.pollLast();
        }
    }

    private void reset() {
        queue.clear(); recordCreated = false; recordFailedAt = -1; sendFailedAt = -1;
    }

    private boolean failedRecently(long at) { return at >= 0 && clock.nowMillis() - at < RETRY_MILLIS; }

    private String eventsBody(List<Event> events) {
        StringBuilder sb = new StringBuilder("{\"app\":").append(str(app)).append(",\"events\":[");
        for (int i = 0; i < events.size(); i++) {
            Event e = events.get(i);
            if (i > 0) sb.append(',');
            sb.append("{\"at\":").append(str(e.at)).append(",\"name\":").append(str(e.name));
            if (e.props != null) {
                sb.append(",\"props\":{");
                boolean first = true;
                for (Map.Entry<String, Object> p : e.props.entrySet()) {
                    if (!first) sb.append(',');
                    first = false;
                    Object v = p.getValue();
                    sb.append(str(p.getKey())).append(':').append(v instanceof String ? str((String) v) : String.valueOf(v));
                }
                sb.append('}');
            }
            sb.append('}');
        }
        return sb.append("]}").toString();
    }

    /** As `new Date().toISOString()` writes it. */
    static String iso(long millis) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(millis));
    }

    static String str(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') sb.append('\\').append(c);
            else if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
            else sb.append(c);
        }
        return sb.append('"').toString();
    }
}
