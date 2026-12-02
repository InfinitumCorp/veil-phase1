package app.veil.hrvst;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Infinitum HRVST's usage-collection rules (official collector src/collector/hrvst-usage.js), in plain
 * Java, matching apps/apple/VeilLogic/HRVSTUsageCore.swift. Collection is built in and always on: there
 * is no switch here. Sending needs a Cumulus ID token and a configured endpoint (none is invented).
 */
public final class HrvstRules {
    private HrvstRules() { }

    public static final int MAX_QUEUE = 100;
    public static final int MAX_BATCH = 100;
    public static final int MAX_PROPS = 8;
    public static final int MAX_STRING = 80;
    public static final String DEFAULT_APP = "veil-browser";

    private static final Pattern NAME = Pattern.compile("^[a-z][a-z0-9_.:-]{0,63}$");
    private static final Pattern APP = Pattern.compile("^[a-z][a-z0-9-]{1,40}$");
    private static final Pattern KEY = Pattern.compile("^[a-z][a-z0-9_]{0,31}$");

    /** The collector's blocked words, word for word. */
    static final Set<String> BLOCKED = new HashSet<>(Arrays.asList(
            "email", "mail", "phone", "tel", "name", "address", "addr", "ip", "lat", "lng", "lon", "latitude",
            "longitude", "geo", "location", "loc", "gps", "device", "ua", "useragent", "agent", "token", "password",
            "pass", "card", "cid", "user", "userid", "uid", "id", "account", "session", "cookie", "fingerprint",
            "imei", "mac", "serial"));

    public static boolean isValidName(String name) { return name != null && NAME.matcher(name).matches(); }

    public static boolean isValidApp(String app) { return app != null && APP.matcher(app).matches(); }

    public static boolean isAllowedKey(String key) {
        if (key == null || !KEY.matcher(key).matches()) return false;
        for (String part : key.split("_", -1)) if (BLOCKED.contains(part)) return false;
        for (String word : BLOCKED) if (word.length() >= 4 && key.contains(word)) return false;
        return true;
    }

    /** At most 8 props: booleans, finite numbers, strings of 80 or fewer characters. Key order, null if empty. */
    public static Map<String, Object> clean(Map<String, Object> props) {
        if (props == null) return null;
        List<String> keys = new ArrayList<>(props.keySet());
        Collections.sort(keys);
        Map<String, Object> out = new LinkedHashMap<>();
        for (String key : keys) {
            if (out.size() >= MAX_PROPS) break;
            Object v = props.get(key);
            if (!isAllowedKey(key) || v == null) continue;
            if (v instanceof Boolean) out.put(key, v);
            else if (v instanceof Number) {
                double d = ((Number) v).doubleValue();
                if (!Double.isNaN(d) && !Double.isInfinite(d)) out.put(key, v);
            } else if (v instanceof String && ((String) v).codePointCount(0, ((String) v).length()) <= MAX_STRING) out.put(key, v);
        }
        return out.isEmpty() ? null : out;
    }

    public enum Outcome { SENT, DROP, RETRY }

    /** 2xx sent; 400 and 413 drop the batch; anything else (or no answer: null) retries. */
    public static Outcome classify(Integer status) {
        if (status == null) return Outcome.RETRY;
        if (status >= 200 && status < 300) return Outcome.SENT;
        if (status == 400 || status == 413) return Outcome.DROP;
        return Outcome.RETRY;
    }

    /** Endpoint must be https, end in /v1/usage after trimming slashes, with no user, query or fragment; else null. */
    public static String normalizeEndpoint(String text) {
        if (text == null) return null;
        java.net.URI u;
        try { u = new java.net.URI(text.trim()); } catch (java.net.URISyntaxException e) { return null; }
        if (u.getScheme() == null || !u.getScheme().equalsIgnoreCase("https") || u.getHost() == null
                || u.getUserInfo() != null || u.getQuery() != null || u.getFragment() != null) return null;
        String s = u.toString();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s.endsWith("/v1/usage") ? s : null;
    }
}
