package com.fieldstone.cairn;

import java.io.ByteArrayOutputStream;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Decides which one thing most likely stands behind a page that would not open, and what to suggest. It is plain Java on purpose
 * (no Android classes): the rules can be run on an ordinary JVM, and MainActivity only gathers the facts and shows the result.
 *
 * The order of the rules follows how failures cascade. A wrong clock breaks every certificate, and a network that wants a sign-in
 * breaks them too, so those two come first. Then the certificate itself (put there by the person, issued by someone private, or
 * simply not trusted), then the web view (the system is satisfied, the web view is not), then the network.
 * Nothing here ever makes a connection insecure: the result is only a message.
 */
final class SslDiagnosis {
    private SslDiagnosis() { }

    enum Cause { CLOCK, USER_CA, MITM, TRUST, CAPTIVE, WEBVIEW, UNREACHABLE, OTHER }

    /** The first certificate problem the web view reported; value and label are those of android.net.http.SslError.SSL_*. NONE: no certificate callback. */
    enum Code {
        NONE(-1, "none"), NOT_YET_VALID(0, "SSL_NOTYETVALID"), EXPIRED(1, "SSL_EXPIRED"), ID_MISMATCH(2, "SSL_IDMISMATCH"),
        UNTRUSTED(3, "SSL_UNTRUSTED"), DATE_INVALID(4, "SSL_DATE_INVALID"), INVALID(5, "SSL_INVALID");

        final int value;
        final String label;

        Code(int value, String label) {
            this.value = value;
            this.label = label;
        }
    }

    /** Who issued the certificates the server presented, judged against the phone's own store. */
    enum Issuer { NONE, PUBLIC, USER, PRIVATE }

    /** A button that may help; at most one per failure. */
    enum Action { NONE, DATE_SETTINGS, NETWORK_SIGN_IN, UPDATE_WEBVIEW }

    /** One line of advice; MainActivity maps each to a string. */
    enum Hint {
        CLOCK_AUTO, CLOCK_EXPIRED, COME_BACK, SIGN_IN, STOP_FILTER, OTHER_NETWORK, REMOVE_USER_CA, STOP_VPN_PROXY, OWNER_CERT,
        OLD_ANDROID, OWNER_CHAIN, UPDATE_WEBVIEW, RESTART_APP, CHECK_INTERNET, STOP_VPN_DNS, SERVER_DOWN, TRY_LATER, SEND_DETAILS
    }

    /** One certificate of the chain the server presented, reduced to what a person can read out. */
    static final class Cert {
        final String subject;
        final String issuer;
        final long notBefore;        // epoch milliseconds, 0 when unknown
        final long notAfter;
        final String sigAlg;
        final boolean selfSigned;

        Cert(String subject, String issuer, long notBefore, long notAfter, String sigAlg, boolean selfSigned) {
            this.subject = subject == null ? "" : subject;
            this.issuer = issuer == null ? "" : issuer;
            this.notBefore = notBefore;
            this.notAfter = notAfter;
            this.sigAlg = sigAlg == null ? "" : sigAlg;
            this.selfSigned = selfSigned;
        }
    }

    /** What the background check (DNS, TCP, HTTPS) found. Only host names and technical notes: no cookies, no tokens, no paths. */
    static final class Probe {
        String host = "";
        int port = 443;
        boolean dnsOk;
        String dnsNote = "";
        boolean tcpOk;
        String tcpNote = "";
        boolean httpsOk;            // a response came back over a connection the system trusts
        String httpsNote = "";
        int httpCode;
        String redirectHost = "";   // set when the server answered with a redirect to another host
        long tookMs;
        List<Cert> chain = new ArrayList<>();
        Issuer issuer = Issuer.NONE;
        int chainLength;
        boolean selfSigned;
    }

    /** Everything the rules and the report need. MainActivity fills it in; the probe adds to it when it finishes. */
    static final class Facts {
        // what failed
        Code code = Code.NONE;
        boolean handshakeFailed;       // the page failed with ERROR_FAILED_SSL_HANDSHAKE
        boolean networkFailure;        // host lookup, connect, timeout or I/O error
        int httpStatus;                // 5xx answers
        String description = "";       // the web view's own words for a plain load error
        String host = "";
        // the device
        long nowMs;
        long buildTimeMs;
        boolean legacyRoots;           // Android 7.0 and older: some newer root certificates are missing from the system store
        boolean captive;               // the system says this network is a captive portal
        // the certificate the web view complained about (the first of the chain)
        List<Cert> chain = new ArrayList<>();
        // the background check, null while it runs
        Probe probe;
        // certificate errors of other resources on the page (not the main document): recorded, never shown as the failure
        List<String> otherErrors = new ArrayList<>();

        boolean certFailure() {
            return code != Code.NONE || handshakeFailed;
        }

        /** The server's own certificate: from the probe when it has one, else the one the web view reported. */
        Cert leaf() {
            if (probe != null && !probe.chain.isEmpty()) return probe.chain.get(0);
            return chain.isEmpty() ? null : chain.get(0);
        }
    }

    /** One cause, up to three lines of advice, and maybe a button. */
    static final class Plan {
        final Cause cause;
        final List<Hint> hints;
        final Action action;

        Plan(Cause cause, List<Hint> hints, Action action) {
            this.cause = cause;
            this.hints = Collections.unmodifiableList(hints);
            this.action = action;
        }
    }

    static boolean clockIsBehind(Facts f) {
        return f.buildTimeMs > 0 && f.nowMs > 0 && f.nowMs < f.buildTimeMs;
    }

    static Cause classify(Facts f) {
        boolean dateCode = f.code == Code.NOT_YET_VALID || f.code == Code.EXPIRED || f.code == Code.DATE_INVALID;
        if (clockIsBehind(f) || dateCode) return Cause.CLOCK;
        if (f.captive || (f.probe != null && !f.probe.redirectHost.isEmpty())) return Cause.CAPTIVE;
        boolean netDown = f.networkFailure || (f.probe != null && (!f.probe.dnsOk || !f.probe.tcpOk));
        if (f.certFailure()) {
            if (f.probe != null && f.probe.httpsOk) return Cause.WEBVIEW;        // the system is satisfied, the web view is not
            Issuer issuer = f.probe == null ? Issuer.NONE : f.probe.issuer;
            if (issuer == Issuer.USER) return Cause.USER_CA;
            boolean mismatch = f.code == Code.ID_MISMATCH;
            // An issuer nobody knows is a sign of interception only when it cannot just be a root this old phone lacks (a missing
            // newer root looks the same) and when the server did send more than a lone certificate (a lone one may be an incomplete chain).
            boolean privateIssuer = issuer == Issuer.PRIVATE && f.probe != null && (f.probe.selfSigned || (f.probe.chainLength >= 2 && !f.legacyRoots));
            if (mismatch || privateIssuer) return Cause.MITM;
            if (netDown) return Cause.UNREACHABLE;
            return Cause.TRUST;
        }
        if (netDown) return Cause.UNREACHABLE;
        return Cause.OTHER;
    }

    static Plan plan(Facts f) {
        Cause cause = classify(f);
        List<Hint> h = new ArrayList<>();
        Action action = Action.NONE;
        switch (cause) {
            case CLOCK:
                action = Action.DATE_SETTINGS;
                h.add(Hint.CLOCK_AUTO);
                Cert leaf = f.leaf();
                if (f.code == Code.EXPIRED || (leaf != null && leaf.notAfter > 0 && f.nowMs > leaf.notAfter && !clockIsBehind(f))) h.add(Hint.CLOCK_EXPIRED);
                h.add(Hint.COME_BACK);
                break;
            case CAPTIVE:
                action = Action.NETWORK_SIGN_IN;
                h.add(Hint.SIGN_IN);
                h.add(Hint.COME_BACK);
                break;
            case USER_CA:
                h.add(Hint.STOP_FILTER);
                h.add(Hint.OTHER_NETWORK);
                h.add(Hint.REMOVE_USER_CA);
                break;
            case MITM:
                h.add(Hint.STOP_VPN_PROXY);
                h.add(Hint.OTHER_NETWORK);
                h.add(Hint.OWNER_CERT);
                break;
            case TRUST:
                h.add(Hint.OTHER_NETWORK);
                if (f.legacyRoots) h.add(Hint.OLD_ANDROID);
                h.add(Hint.OWNER_CHAIN);
                break;
            case WEBVIEW:
                action = Action.UPDATE_WEBVIEW;
                h.add(Hint.UPDATE_WEBVIEW);
                h.add(Hint.RESTART_APP);
                break;
            case UNREACHABLE:
                h.add(Hint.CHECK_INTERNET);
                h.add(Hint.STOP_VPN_DNS);
                h.add(Hint.SERVER_DOWN);
                break;
            default:
                h.add(Hint.TRY_LATER);
                h.add(Hint.SEND_DETAILS);
                break;
        }
        return new Plan(cause, h, action);
    }

    // ───────────────────────────── distinguished names ─────────────────────────────

    /** The common name (or, failing that, the organisation) in an RFC 2253 name such as "CN=host.example,O=Example\, Inc,C=US". */
    static String cn(String dn) {
        if (dn == null) return "";
        String cn = null;
        String org = null;
        for (String ava : splitName(dn)) {
            int eq = ava.indexOf('=');
            if (eq <= 0) continue;
            String key = ava.substring(0, eq).trim();
            String value = unescape(ava.substring(eq + 1).trim());
            if (key.equalsIgnoreCase("CN")) { if (cn == null) cn = value; }
            else if (key.equalsIgnoreCase("O")) { if (org == null) org = value; }
        }
        String r = cn != null && !cn.isEmpty() ? cn : (org != null && !org.isEmpty() ? org : dn);
        return clip(r, 80);
    }

    /** Splits at commas and plus signs that are not escaped with a backslash. */
    private static List<String> splitName(String dn) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        for (int i = 0; i < dn.length(); i++) {
            char c = dn.charAt(i);
            if (c == '\\' && i + 1 < dn.length()) {
                cur.append(c).append(dn.charAt(++i));
            } else if (c == ',' || c == '+' || c == ';') {
                out.add(cur.toString());
                cur.setLength(0);
            } else {
                cur.append(c);
            }
        }
        out.add(cur.toString());
        return out;
    }

    /** Undoes RFC 2253 escaping: "\," and friends, and "\C3\A9" style pairs of hex digits (UTF-8 bytes). */
    private static String unescape(String s) {
        if (s.indexOf('\\') < 0) return s;
        StringBuilder out = new StringBuilder();
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        Charset utf8 = Charset.forName("UTF-8");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c != '\\' || i + 1 >= s.length()) {
                flush(bytes, out, utf8);
                out.append(c);
                continue;
            }
            char n = s.charAt(i + 1);
            if (i + 2 < s.length() && isHex(n) && isHex(s.charAt(i + 2))) {
                bytes.write(Integer.parseInt(s.substring(i + 1, i + 3), 16));
                i += 2;
            } else {
                flush(bytes, out, utf8);
                out.append(n);
                i++;
            }
        }
        flush(bytes, out, utf8);
        return out.toString();
    }

    private static void flush(ByteArrayOutputStream bytes, StringBuilder out, Charset utf8) {
        if (bytes.size() == 0) return;
        out.append(new String(bytes.toByteArray(), utf8));
        bytes.reset();
    }

    private static boolean isHex(char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
    }

    /** One line, at most `max` characters. */
    static String clip(String text, int max) {
        String t = text == null ? "" : text.replaceAll("\\s+", " ").trim();
        return t.length() > max ? t.substring(0, max - 1) + "…" : t;
    }
}
