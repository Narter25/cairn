package com.fieldstone.cairn;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The text behind "Copy details": what a person can paste to whoever runs the server. It names the most likely cause on its first
 * line and then lists what was found. It is built only from the device, the network and the certificate: there is no account data
 * in it, no cookie, no token and no page address beyond the server's host name. Nothing is sent anywhere by the app.
 */
final class DiagnosticReport {
    private DiagnosticReport() { }

    /** The parts only Android can tell; MainActivity writes each as one readable line. */
    static final class Env {
        String app = "";
        String android = "";
        String webView = "";
        String network = "";
    }

    static String build(SslDiagnosis.Cause cause, String title, Env env, SslDiagnosis.Facts f) {
        StringBuilder out = new StringBuilder();
        out.append(cause.name()).append(": ").append(SslDiagnosis.clip(title, 120)).append('\n');
        line(out, "App", env.app);
        line(out, "Android", env.android);
        line(out, "WebView", env.webView);
        line(out, "Time", time(f.nowMs));
        line(out, "Network", env.network);
        line(out, "Server", f.host);
        line(out, "Failure", failure(f));

        List<SslDiagnosis.Cert> chain = f.probe != null && !f.probe.chain.isEmpty() ? f.probe.chain : f.chain;
        if (chain.isEmpty()) {
            out.append("Certificate chain: not available\n");
        } else {
            out.append(f.probe != null && !f.probe.chain.isEmpty() ? "Certificate chain, as the server presented it:\n" : "Certificate the web view reported:\n");
            for (int i = 0; i < chain.size(); i++) {
                SslDiagnosis.Cert c = chain.get(i);
                out.append("  ").append(i + 1).append(". ").append(c.subject).append(", issued by ").append(c.issuer)
                        .append(", valid ").append(day(c.notBefore)).append(" to ").append(day(c.notAfter)).append(" (UTC), ")
                        .append(c.sigAlg.isEmpty() ? "signature n/a" : c.sigAlg).append(c.selfSigned ? ", self-signed" : "").append('\n');
            }
        }

        if (f.probe == null) {
            out.append("Checks: still running when these details were copied\n");
        } else {
            SslDiagnosis.Probe p = f.probe;
            if (p.issuer != SslDiagnosis.Issuer.NONE) {
                out.append("Trust: chain leads to a certificate the person installed: ").append(yes(p.issuer == SslDiagnosis.Issuer.USER))
                        .append("; to a system certificate authority: ").append(yes(p.issuer == SslDiagnosis.Issuer.PUBLIC))
                        .append("; certificates presented: ").append(p.chainLength).append('\n');
            }
            out.append("Checks from this phone (").append(p.tookMs).append(" ms):\n");
            out.append("  DNS: ").append(p.dnsOk ? "ok, " : "failed, ").append(p.dnsNote).append('\n');
            out.append("  TCP ").append(p.port).append(": ").append(p.tcpOk ? "ok, " : "failed, ").append(p.tcpNote).append('\n');
            out.append("  HTTPS /api/health: ").append(p.httpsOk ? "ok, " : "failed, ").append(p.httpsNote).append('\n');
        }
        if (!f.otherErrors.isEmpty()) {
            out.append("Certificate errors of other resources (not the main page): ");
            for (int i = 0; i < f.otherErrors.size(); i++) out.append(i > 0 ? ", " : "").append(f.otherErrors.get(i));
            out.append('\n');
        }
        return out.toString().trim();
    }

    private static String failure(SslDiagnosis.Facts f) {
        if (f.code != SslDiagnosis.Code.NONE) return f.code.label + " (" + f.code.value + ")";
        if (f.handshakeFailed) return "TLS handshake failed (ERROR_FAILED_SSL_HANDSHAKE)";
        if (f.httpStatus >= 500) return "HTTP " + f.httpStatus;
        return "load error: " + SslDiagnosis.clip(f.description, 160);
    }

    private static void line(StringBuilder out, String name, String value) {
        out.append(name).append(": ").append(value == null || value.isEmpty() ? "n/a" : SslDiagnosis.clip(value, 200)).append('\n');
    }

    private static String yes(boolean b) {
        return b ? "yes" : "no";
    }

    /** The phone's own date, time and zone: the first thing to look at when a certificate looks expired. */
    static String time(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssZ", Locale.ROOT);
        return f.format(new Date(ms)) + " (" + TimeZone.getDefault().getID() + ")";
    }

    /** A date such as 2026-12-12, in UTC; "?" when unknown. */
    static String day(long ms) {
        if (ms <= 0) return "?";
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }
}
