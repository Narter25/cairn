package com.fieldstone.cairn;

import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.net.UnknownHostException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;
import javax.security.auth.x500.X500Principal;

/**
 * The background check behind the error screen: can the server's name be resolved, does the port answer, and does an HTTPS request
 * to its health address get through a connection the system trusts? It also notes the certificates the server presented.
 *
 * It sends nothing about the person: no cookie, no sign-in, only a plain GET of /api/health. The result stays on the phone; the
 * person may copy it. Plain Java (no Android classes), so it runs on an ordinary JVM too.
 */
final class NetProbe {
    private NetProbe() { }

    static final int TCP_TIMEOUT_MS = 5000;
    private static final int HTTP_TIMEOUT_MS = 8000;
    private static final int MAX_ADDRESSES = 3;

    /** The phone's certificate store, split into what the person installed and what the system ships. */
    static final class Anchors {
        final List<X509Certificate> user;
        final List<X509Certificate> system;

        Anchors(List<X509Certificate> user, List<X509Certificate> system) {
            this.user = user;
            this.system = system;
        }

        /** False when the store could not be read: then nothing can be said about who issued a certificate. */
        boolean usable() {
            return !system.isEmpty();
        }
    }

    /**
     * Writes down the chain the server presented, and leaves every decision to the system's own trust manager: it never accepts
     * anything the system would not. The chain is noted first, so it is available even when the check fails, which is when it matters.
     */
    static final class RecordingTrustManager implements X509TrustManager {
        private final X509TrustManager system;
        private volatile X509Certificate[] chain = new X509Certificate[0];

        RecordingTrustManager(X509TrustManager system) {
            this.system = system;
        }

        @Override
        public void checkServerTrusted(X509Certificate[] presented, String authType) throws CertificateException {
            if (presented != null) chain = presented.clone();
            system.checkServerTrusted(presented, authType);
        }

        @Override
        public void checkClientTrusted(X509Certificate[] presented, String authType) throws CertificateException {
            system.checkClientTrusted(presented, authType);
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return system.getAcceptedIssuers();
        }

        X509Certificate[] chain() {
            return chain;
        }
    }

    /** Reads the Android certificate store: aliases "user:…" were added by the person, "system:…" ship with Android. Empty anywhere else. */
    static Anchors androidAnchors() {
        List<X509Certificate> user = new ArrayList<>();
        List<X509Certificate> system = new ArrayList<>();
        try {
            KeyStore store = KeyStore.getInstance("AndroidCAStore");
            store.load(null, null);
            Enumeration<String> aliases = store.aliases();
            while (aliases.hasMoreElements()) {
                String alias = aliases.nextElement();
                Certificate c = store.getCertificate(alias);
                if (!(c instanceof X509Certificate)) continue;
                if (alias.startsWith("user:")) user.add((X509Certificate) c);
                else if (alias.startsWith("system:")) system.add((X509Certificate) c);
            }
        } catch (Exception e) {
            // no readable store: the judgement stays "unknown"
        }
        return new Anchors(user, system);
    }

    static SslDiagnosis.Probe run(String serverUrl, String userAgent) {
        return run(serverUrl, userAgent, androidAnchors());
    }

    /** Runs all three checks in turn on the calling thread (never the main one). The result is complete even when a step fails. */
    static SslDiagnosis.Probe run(String serverUrl, String userAgent, Anchors anchors) {
        long started = System.currentTimeMillis();
        SslDiagnosis.Probe p = new SslDiagnosis.Probe();
        URL url;
        try {
            url = new URL(serverUrl + "/api/health");
        } catch (IOException e) {
            p.dnsNote = p.tcpNote = p.httpsNote = "not an address: " + describe(e);
            return p;
        }
        p.host = url.getHost();
        p.port = url.getPort() > 0 ? url.getPort() : 443;

        InetAddress[] addresses = lookup(p);
        if (addresses != null) connect(p, addresses);
        else p.tcpNote = "skipped: no address";
        if (p.tcpOk) fetch(p, url, userAgent, anchors);
        else p.httpsNote = "skipped: the port does not answer";
        p.tookMs = System.currentTimeMillis() - started;
        return p;
    }

    // ───────────────────────────── the three steps ─────────────────────────────

    private static InetAddress[] lookup(SslDiagnosis.Probe p) {
        long t = System.currentTimeMillis();
        try {
            InetAddress[] all = InetAddress.getAllByName(p.host);
            int v4 = 0;
            int v6 = 0;
            for (InetAddress a : all) {
                if (a instanceof Inet4Address) v4++;
                else if (a instanceof Inet6Address) v6++;
            }
            p.dnsOk = all.length > 0;
            p.dnsNote = all.length + " address(es), " + v4 + " IPv4 and " + v6 + " IPv6, " + (System.currentTimeMillis() - t) + " ms";
            return p.dnsOk ? all : null;
        } catch (UnknownHostException e) {
            p.dnsNote = "not resolved: " + describe(e);
        } catch (RuntimeException e) {
            p.dnsNote = "failed: " + describe(e);
        }
        return null;
    }

    private static void connect(SslDiagnosis.Probe p, InetAddress[] addresses) {
        StringBuilder failures = new StringBuilder();
        for (int i = 0; i < addresses.length && i < MAX_ADDRESSES; i++) {
            long t = System.currentTimeMillis();
            Socket socket = new Socket();
            try {
                socket.connect(new InetSocketAddress(addresses[i], p.port), TCP_TIMEOUT_MS);
                p.tcpOk = true;
                p.tcpNote = "connected to " + addresses[i].getHostAddress() + " in " + (System.currentTimeMillis() - t) + " ms";
                return;
            } catch (IOException | RuntimeException e) {
                if (failures.length() > 0) failures.append("; ");
                failures.append(addresses[i].getHostAddress()).append(": ").append(describe(e));
            } finally {
                try {
                    socket.close();
                } catch (IOException ignored) {
                    // nothing to do
                }
            }
        }
        p.tcpNote = "no connection (" + failures + ")";
    }

    /**
     * A plain GET of /api/health through the system's trust, with the default host name check. Redirects are not followed, so a
     * network that answers for the server and sends the person elsewhere (a sign-in page) shows up as it is.
     */
    private static void fetch(SslDiagnosis.Probe p, URL url, String userAgent, Anchors anchors) {
        RecordingTrustManager recorder = null;
        HttpsURLConnection c = null;
        long t = System.currentTimeMillis();
        try {
            recorder = new RecordingTrustManager(systemTrustManager());
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[] { recorder }, null);
            c = (HttpsURLConnection) url.openConnection();
            c.setSSLSocketFactory(context.getSocketFactory());      // only the trust manager is ours; the host name check stays the default
            c.setConnectTimeout(HTTP_TIMEOUT_MS);
            c.setReadTimeout(HTTP_TIMEOUT_MS);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setRequestMethod("GET");
            c.setRequestProperty("User-Agent", userAgent);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Connection", "close");
            int code = c.getResponseCode();
            p.httpsOk = true;
            p.httpCode = code;
            StringBuilder note = new StringBuilder("HTTP ").append(code).append(" in ").append(System.currentTimeMillis() - t).append(" ms");
            try {
                note.append(", ").append(c.getCipherSuite());
            } catch (RuntimeException ignored) {
                // not available
            }
            if (code >= 300 && code < 400) {
                String other = hostOf(c.getHeaderField("Location"));
                if (!other.isEmpty() && !other.equalsIgnoreCase(p.host)) {
                    p.redirectHost = other;
                    note.append(", redirected to ").append(other);
                }
            } else if (code / 100 == 2 && answersLikeCairn(c)) {
                note.append(", answers like Cairn");
            }
            p.httpsNote = note.toString();
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            p.httpsOk = false;
            p.httpsNote = describe(e);
        } finally {
            if (c != null) c.disconnect();
        }
        if (recorder != null) {
            X509Certificate[] chain = recorder.chain();
            for (X509Certificate cert : chain) p.chain.add(describe(cert));
            p.chainLength = chain.length;
            p.issuer = judge(chain, anchors);
            p.selfSigned = chain.length == 1 && isSelfSigned(chain[0]);
        }
    }

    /** The first bytes of the body, looked at only for Cairn's own {"ok":…} answer. */
    private static boolean answersLikeCairn(HttpsURLConnection c) {
        try (InputStream in = c.getInputStream()) {
            byte[] buffer = new byte[512];
            int n = in.read(buffer);
            return n > 0 && new String(buffer, 0, n, "UTF-8").contains("\"ok\"");
        } catch (IOException e) {
            return false;
        }
    }

    private static String hostOf(String location) {
        if (location == null) return "";
        try {
            String host = new URI(location.trim()).getHost();
            return host == null ? "" : host.toLowerCase(Locale.ROOT);
        } catch (Exception e) {
            return "";
        }
    }

    private static X509TrustManager systemTrustManager() throws GeneralSecurityException {
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init((KeyStore) null);
        for (TrustManager tm : factory.getTrustManagers()) {
            if (tm instanceof X509TrustManager) return (X509TrustManager) tm;
        }
        throw new CertificateException("no system trust manager");
    }

    // ───────────────────────────── who issued the chain ─────────────────────────────

    /**
     * Looks at the chain the server presented and says whether it leads to a certificate the person installed, to one that ships with
     * Android, or to neither. A link counts when a certificate is a store entry itself or is signed by one.
     */
    static SslDiagnosis.Issuer judge(X509Certificate[] chain, Anchors anchors) {
        if (chain == null || chain.length == 0 || anchors == null || !anchors.usable()) return SslDiagnosis.Issuer.NONE;
        for (X509Certificate c : chain) {
            if (chainsTo(c, anchors.user)) return SslDiagnosis.Issuer.USER;
        }
        for (X509Certificate c : chain) {
            if (chainsTo(c, anchors.system)) return SslDiagnosis.Issuer.PUBLIC;
        }
        return SslDiagnosis.Issuer.PRIVATE;
    }

    static boolean chainsTo(X509Certificate cert, List<X509Certificate> anchors) {
        for (X509Certificate anchor : anchors) {
            if (cert.equals(anchor)) return true;
            if (!cert.getIssuerX500Principal().equals(anchor.getSubjectX500Principal())) continue;
            try {
                cert.verify(anchor.getPublicKey());
                return true;
            } catch (GeneralSecurityException | RuntimeException e) {
                // not signed by this one: try the next
            }
        }
        return false;
    }

    static boolean isSelfSigned(X509Certificate cert) {
        if (!cert.getIssuerX500Principal().equals(cert.getSubjectX500Principal())) return false;
        try {
            cert.verify(cert.getPublicKey());
            return true;
        } catch (GeneralSecurityException | RuntimeException e) {
            return false;
        }
    }

    static SslDiagnosis.Cert describe(X509Certificate c) {
        return new SslDiagnosis.Cert(
                SslDiagnosis.cn(c.getSubjectX500Principal().getName(X500Principal.RFC2253)),
                SslDiagnosis.cn(c.getIssuerX500Principal().getName(X500Principal.RFC2253)),
                c.getNotBefore().getTime(), c.getNotAfter().getTime(), c.getSigAlgName(), isSelfSigned(c));
    }

    static String describe(Throwable e) {
        String message = e.getMessage();
        return e.getClass().getSimpleName() + (message == null || message.isEmpty() ? "" : ": " + SslDiagnosis.clip(message, 160));
    }
}
