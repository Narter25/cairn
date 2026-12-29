package com.fieldstone.cairn;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.http.SslCertificate;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.AlarmClock;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.GeneralSecurityException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.json.JSONObject;

/**
 * Cairn for Android: a thin shell around the web app of a Cairn server.
 *
 * There is no server, no API key and no account data in this app. It opens the address it was built for (or the one the person
 * types on first start) and adds what a browser tab cannot do alone: picking files, asking for the microphone, saving downloads
 * and opening outside links in the browser. Everything else (accounts, chats, models, keys) lives on the server.
 *
 * The page is drawn edge to edge, under see-through system bars; the shell tells the page how tall the bars are.
 * A web view has no Web Push, so "reply ready" notifications are made here instead: the page prints a short, strictly
 * checked line to its console (see handleSignal) and the shell shows the notification while the app is in the background.
 * There is still no JavaScript bridge: nothing in the page can call into Java.
 */
public class MainActivity extends Activity {
    private static final int REQ_FILE = 1;
    private static final int REQ_SAVE = 2;
    private static final int REQ_MIC = 3;
    private static final int REQ_NOTIFY = 4;
    private static final String PREFS = "cairn";
    private static final String PREF_SERVER = "server_url";
    private static final String PREF_ASKED_NOTIFY = "asked_notify";
    private static final String PREF_DENIED_NOTIFY = "denied_notify";
    private static final String PREF_THEME = "page_theme";    // "light" or "dark": the last colour the page reported
    private static final String CHANNEL_REPLIES = "replies";
    private static final int NOTIFY_ID = 1;
    // the page background of the web app (css/base.css), for the frame around the page before and between its own paints
    private static final int BG_LIGHT = 0xFFF5F6F8;
    private static final int BG_DARK = 0xFF0E1013;
    // API 24-25 cannot draw dark navigation icons: on a light page the bar gets this translucent dark veil so the white ones stay visible
    private static final int NAV_SCRIM = 0x80000000;
    // the gold of the launcher icon and of the web app's accent: the main button of the error screen
    private static final int ACCENT = 0xFFEAA826;
    private static final String WEBVIEW_PACKAGE = "com.google.android.webview";
    private static final int RETRY_GAP_MS = 3000;           // automatic retries keep at least this far apart
    private static final int AUTO_RETRY_DELAY_MS = 1500;    // a change of network is given a moment to settle
    private static final int BACK_ANSWER_MS = 1000;        // how long Back waits for the page to say whether it closed a layer

    private static final int MODE_PROGRESS = 0;
    private static final int MODE_ERROR = 1;
    private static final int MODE_SETUP = 2;
    private static final int MODE_NO_WEBVIEW = 3;

    private SharedPreferences prefs;
    private FrameLayout root;
    private WebView web;

    // the panel above the page: progress, the error screen (cause, advice, buttons), or the first-start address form
    private LinearLayout panel;
    private ProgressBar spinner;
    private TextView title;
    private TextView text;
    private TextView hints;
    private TextView checking;
    private EditText input;
    private Button primary;
    private Button secondary;
    private Button fix;                                 // the one button that may help: date settings, network sign-in, WebView update
    private Button fix2;
    private Button copy;
    private int mode = MODE_PROGRESS;
    private boolean lightFrame;                         // the panel's colours follow the page's theme, not the phone's

    private String serverUrl = "";
    private String serverHost = "";
    private boolean pageFailed;
    private boolean foreground;

    // what is known about a failure, and the automatic retry while the error screen is up
    private final Handler ui = new Handler(Looper.getMainLooper());
    private int attempt;                                // bumped by every connect(): what an older attempt finds out is dropped
    private boolean sslDiagnosed;                       // this attempt's error screen came from the certificate callback, the most precise source
    private long lastConnectMs;                         // SystemClock.elapsedRealtime() of the last connect()
    private String mainUrl = "";                        // the main document being loaded, to tell it from subresources and frames
    private SslDiagnosis.Facts failure;
    private SslDiagnosis.Plan plan;
    private SslDiagnosis.Action fixAction = SslDiagnosis.Action.NONE;
    private final List<String> otherSsl = new ArrayList<>();     // certificate errors of other resources: only for the details
    private ConnectivityManager.NetworkCallback netCallback;
    private volatile boolean netBaseline;               // the first callbacks after registering describe the network already there
    private volatile boolean capsBaseline;
    private volatile boolean netValidated;
    private final Runnable autoRetry = new Runnable() {
        @Override
        public void run() {
            retryAutomatically();
        }
    };
    private int insetTop;                               // px, the status bar (and a camera cut-out)
    private int imeAnimations;
    private int insetBottom;                            // px, the navigation bar; 0 while the keyboard is up
    private int insetLeft;                              // px, a side navigation bar (landscape) or a camera cut-out
    private int insetRight;
    private int frameColor;                             // the colour behind and around the page

    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingMic;
    private String saveUrl;
    private String saveCookie;
    private String saveAgent;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        // The page's last reported colour decides the first frame, so a theme that differs from the phone's does not flash;
        // until the page has reported one, the phone's own light/dark theme applies as before.
        String savedTheme = prefs.getString(PREF_THEME, "");
        boolean haveSaved = savedTheme.equals("light") || savedTheme.equals("dark");
        boolean light = haveSaved ? savedTheme.equals("light") : !isNight();
        frameColor = haveSaved ? (light ? BG_LIGHT : BG_DARK) : getColor(R.color.app_bg);
        root = new FrameLayout(this);
        root.setBackgroundColor(frameColor);
        setContentView(root);
        lightFrame = light;
        buildPanel();
        boolean haveWebView = buildWebView();
        setupSystemBars(light);
        if (haveSaved) getWindow().setBackgroundDrawable(new ColorDrawable(frameColor));
        createNotificationChannel();
        if (haveWebView) start(); else showNoWebView();
    }

    /** Opens the server the app was built for (or the one the person typed), or asks for an address. */
    private void start() {
        String url = normalize(canChangeServer() ? prefs.getString(PREF_SERVER, "") : BuildConfig.SERVER_URL);
        if (url == null) showSetup(); else connect(url);
    }

    // ───────────────────────────── server address ─────────────────────────────

    /** The address the app was built for wins; only a build without one lets the person type their own. */
    private boolean canChangeServer() {
        return BuildConfig.SERVER_URL.isEmpty();
    }

    /** Only https is accepted: the sign-in cookie must never travel in the clear. Returns null for anything that is not an address. */
    static String normalize(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        if (!s.matches("(?i)^https?://.*")) s = "https://" + s;
        Uri u = Uri.parse(s);
        String host = u.getHost();
        if (!"https".equalsIgnoreCase(u.getScheme()) || host == null || !host.contains(".") || u.getUserInfo() != null) return null;
        String path = u.getPath() == null ? "" : u.getPath().replaceAll("/+$", "");
        return "https://" + host.toLowerCase(Locale.ROOT) + (u.getPort() > 0 ? ":" + u.getPort() : "") + path;
    }

    private void connect(String url) {
        serverUrl = url;
        serverHost = Uri.parse(url).getHost();
        mainUrl = url + "/";
        pageFailed = false;
        sslDiagnosed = false;
        attempt++;
        lastConnectMs = SystemClock.elapsedRealtime();
        otherSsl.clear();
        failure = null;
        plan = null;
        unwatchNetwork();
        if (web == null) {
            showNoWebView();
            return;
        }
        showProgress();
        web.loadUrl(url + "/");
    }

    private boolean isOurs(Uri u) {
        return u != null && "https".equalsIgnoreCase(u.getScheme()) && u.getHost() != null && u.getHost().equalsIgnoreCase(serverHost);
    }

    // ───────────────────────────── the panel above the page ─────────────────────────────

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private void buildPanel() {
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(32), dp(32), dp(32), dp(32));
        panel.setBackgroundColor(frameColor);
        panel.setClickable(true);                       // swallow touches so the page below cannot be used while the panel is up

        spinner = new ProgressBar(this);
        title = new TextView(this);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setGravity(Gravity.CENTER);
        text = new TextView(this);
        text.setGravity(Gravity.CENTER);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        text.setPadding(0, dp(8), 0, dp(16));
        text.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);    // a cause found a moment later is read out too
        hints = new TextView(this);
        hints.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        hints.setLineSpacing(dp(2), 1f);
        hints.setPadding(0, 0, 0, dp(20));
        checking = new TextView(this);
        checking.setGravity(Gravity.CENTER);
        checking.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        checking.setPadding(0, 0, 0, dp(16));
        checking.setText(R.string.diag_checking);

        input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImeOptions(EditorInfo.IME_ACTION_GO);
        input.setHint(R.string.setup_hint);
        input.setOnEditorActionListener((v, action, event) -> {
            onPrimary();
            return true;
        });

        primary = new Button(this);
        primary.setOnClickListener(v -> onPrimary());
        secondary = new Button(this);
        secondary.setOnClickListener(v -> onSecondary());
        fix = new Button(this);
        fix.setOnClickListener(v -> onFix());
        fix2 = new Button(this);
        fix2.setOnClickListener(v -> openWebViewStore());
        copy = new Button(this);
        copy.setText(R.string.diag_copy);
        copy.setOnClickListener(v -> copyDetails());

        // a scroll view keeps every button reachable on a small screen or in landscape
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.addView(spinner);
        box.addView(title);
        box.addView(text);
        box.addView(hints, wide(0));
        box.addView(checking, wide(0));
        box.addView(input, wide(0));
        box.addView(fix, wide(10));
        box.addView(primary, wide(10));
        box.addView(copy, wide(10));
        box.addView(fix2, wide(10));
        box.addView(secondary, wide(10));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(box, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        panel.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(panel, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        stylePanel();
    }

    private LinearLayout.LayoutParams wide(int topDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(topDp);
        return lp;
    }

    /** Text and buttons take the page's theme (light or dark, whatever the phone's own theme is) and the app's gold. */
    private void stylePanel() {
        int ink = lightFrame ? 0xFF14161A : 0xFFECEEF1;
        int soft = lightFrame ? 0xFF4A4F57 : 0xFFB4BAC4;
        title.setTextColor(ink);
        text.setTextColor(soft);
        hints.setTextColor(ink);
        checking.setTextColor(soft);
        input.setTextColor(ink);
        input.setHintTextColor(soft);
        spinner.setIndeterminateTintList(ColorStateList.valueOf(ACCENT));
        for (Button b : new Button[] { primary, secondary, fix, fix2, copy }) styleButton(b, Boolean.TRUE.equals(b.getTag()));
    }

    /** A large button (56 dp), filled with the gold or outlined; pressed and keyboard-focused states are visible, not only coloured. */
    private void styleButton(Button b, boolean filled) {
        b.setTag(Boolean.valueOf(filled));
        int ink = lightFrame ? 0xFF14161A : 0xFFECEEF1;
        int outline = lightFrame ? 0x40000000 : 0x59FFFFFF;
        int fill = filled ? ACCENT : Color.TRANSPARENT;
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setMinHeight(dp(56));
        b.setMinimumHeight(dp(56));
        b.setTextColor(filled ? 0xFF1B1405 : ink);
        b.setStateListAnimator(null);
        b.setElevation(0f);
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[] { android.R.attr.state_focused }, roundRect(fill, ink, dp(3)));
        states.addState(new int[0], roundRect(fill, filled ? ACCENT : outline, dp(1)));
        int ripple = filled ? 0x33000000 : (lightFrame ? 0x1F000000 : 0x33FFFFFF);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(ripple), states, roundRect(Color.BLACK, Color.BLACK, 0)));
    }

    private GradientDrawable roundRect(int fill, int stroke, int strokePx) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(14));
        d.setStroke(strokePx, stroke);
        return d;
    }

    /** The progress and address screens show none of the error screen's extras. */
    private void hideDiagnosis() {
        hints.setVisibility(View.GONE);
        checking.setVisibility(View.GONE);
        fix.setVisibility(View.GONE);
        fix2.setVisibility(View.GONE);
        copy.setVisibility(View.GONE);
    }

    private void showProgress() {
        mode = MODE_PROGRESS;
        panel.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.VISIBLE);
        title.setVisibility(View.GONE);
        text.setText(R.string.connecting);
        input.setVisibility(View.GONE);
        primary.setVisibility(View.GONE);
        secondary.setVisibility(View.GONE);
        hideDiagnosis();
    }

    private void showSetup() {
        mode = MODE_SETUP;
        panel.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        title.setVisibility(View.VISIBLE);
        title.setText(R.string.setup_title);
        text.setText(R.string.setup_text);
        input.setVisibility(View.VISIBLE);
        input.setText(prefs.getString(PREF_SERVER, ""));
        primary.setVisibility(View.VISIBLE);
        primary.setText(R.string.setup_connect);
        styleButton(primary, true);
        secondary.setVisibility(View.GONE);
        hideDiagnosis();
    }

    private void onPrimary() {
        if (mode == MODE_SETUP) {
            String url = normalize(input.getText().toString());
            if (url == null) {
                Toast.makeText(this, R.string.setup_invalid, Toast.LENGTH_SHORT).show();
                return;
            }
            prefs.edit().putString(PREF_SERVER, url).apply();
            connect(url);
        } else if (mode == MODE_ERROR) {
            connect(serverUrl);
        } else if (mode == MODE_NO_WEBVIEW) {
            retryWebView();
        }
    }

    private void onSecondary() {
        if (mode == MODE_ERROR && canChangeServer()) showSetup();
    }

    // ───────────────────────────── when the page does not open ─────────────────────────────

    /**
     * The error screen names one most likely cause, gives up to three lines of advice and the one button that may help, and a
     * "Copy details" button. It is shown at once from what is known, and refined when the background check (DNS, TCP, HTTPS) finishes.
     * Nothing is ever skipped or accepted here: a certificate problem always ends the load (see Client.onReceivedSslError).
     */
    private SslDiagnosis.Facts newFailure() {
        SslDiagnosis.Facts f = new SslDiagnosis.Facts();
        f.host = serverHost;
        f.nowMs = System.currentTimeMillis();
        f.buildTimeMs = BuildConfig.BUILD_TIME_MS;
        f.legacyRoots = Build.VERSION.SDK_INT < 25;          // Android 7.0 and older lack some newer root certificates
        f.captive = NetInfo.read(this).captive;
        f.otherErrors.addAll(otherSsl);
        return f;
    }

    private void diagnose(final SslDiagnosis.Facts f) {
        failure = f;
        showFailure(true);
        final int id = attempt;
        final String url = serverUrl;
        final String agent = "CairnApp/" + BuildConfig.VERSION_NAME + " (connection check)";
        new Thread(() -> {
            final SslDiagnosis.Probe probe = NetProbe.run(url, agent);
            runOnUiThread(() -> {
                if (isDestroyed() || id != attempt || failure != f || mode != MODE_ERROR) return;     // the person has already tried again
                f.probe = probe;
                showFailure(false);
            });
        }, "cairn-probe").start();
    }

    private void showFailure(boolean probing) {
        plan = SslDiagnosis.plan(failure);
        mode = MODE_ERROR;
        panel.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        title.setVisibility(View.VISIBLE);
        title.setText(titleOf(plan.cause));
        text.setText(reasonOf(plan.cause, failure));
        StringBuilder lines = new StringBuilder();
        for (SslDiagnosis.Hint h : plan.hints) lines.append(lines.length() > 0 ? "\n" : "").append("• ").append(getString(hintOf(h)));
        hints.setText(lines);
        hints.setVisibility(View.VISIBLE);
        checking.setVisibility(probing ? View.VISIBLE : View.GONE);
        input.setVisibility(View.GONE);
        fixAction = plan.action;
        fix.setVisibility(plan.action == SslDiagnosis.Action.NONE ? View.GONE : View.VISIBLE);
        fix.setText(fixLabelOf(plan.action));
        styleButton(fix, true);
        fix2.setVisibility(View.GONE);
        primary.setVisibility(View.VISIBLE);
        primary.setText(R.string.retry);
        styleButton(primary, plan.action == SslDiagnosis.Action.NONE);      // the button that may help comes first
        copy.setVisibility(View.VISIBLE);
        styleButton(copy, false);
        secondary.setVisibility(canChangeServer() ? View.VISIBLE : View.GONE);
        secondary.setText(R.string.change_server);
        styleButton(secondary, false);
        watchNetwork();
    }

    private int titleOf(SslDiagnosis.Cause cause) {
        switch (cause) {
            case CLOCK: return R.string.clock_title;
            case USER_CA: return R.string.userca_title;
            case MITM: return R.string.mitm_title;
            case TRUST: return R.string.trust_title;
            case CAPTIVE: return R.string.captive_title;
            case WEBVIEW: return R.string.webview_title;
            case UNREACHABLE:
            case OTHER:
            default: return R.string.error_title;
        }
    }

    private String reasonOf(SslDiagnosis.Cause cause, SslDiagnosis.Facts f) {
        switch (cause) {
            case CLOCK: return getString(R.string.clock_reason);
            case USER_CA: return getString(R.string.userca_reason);
            case MITM: return getString(R.string.mitm_reason);
            case TRUST: return getString(R.string.error_ssl);
            case CAPTIVE: return getString(R.string.captive_reason);
            case WEBVIEW: return getString(R.string.webview_reason);
            case UNREACHABLE: return getString(R.string.unreachable_reason);
            case OTHER:
            default: return f.description.isEmpty() ? getString(R.string.error_title) : f.description;
        }
    }

    private int hintOf(SslDiagnosis.Hint hint) {
        switch (hint) {
            case CLOCK_AUTO: return R.string.hint_clock_auto;
            case CLOCK_EXPIRED: return R.string.hint_clock_expired;
            case COME_BACK: return R.string.hint_come_back;
            case SIGN_IN: return R.string.hint_sign_in;
            case STOP_FILTER: return R.string.hint_stop_filter;
            case OTHER_NETWORK: return R.string.hint_other_network;
            case REMOVE_USER_CA: return R.string.hint_remove_user_ca;
            case STOP_VPN_PROXY: return R.string.hint_stop_vpn_proxy;
            case OWNER_CERT: return R.string.hint_owner_cert;
            case OLD_ANDROID: return R.string.hint_old_android;
            case OWNER_CHAIN: return R.string.hint_owner_chain;
            case UPDATE_WEBVIEW: return R.string.hint_update_webview;
            case RESTART_APP: return R.string.hint_restart_app;
            case CHECK_INTERNET: return R.string.hint_check_internet;
            case STOP_VPN_DNS: return R.string.hint_stop_vpn_dns;
            case SERVER_DOWN: return R.string.hint_server_down;
            case TRY_LATER: return R.string.hint_try_later;
            case SEND_DETAILS:
            default: return R.string.hint_send_details;
        }
    }

    private int fixLabelOf(SslDiagnosis.Action action) {
        switch (action) {
            case DATE_SETTINGS: return R.string.fix_date;
            case NETWORK_SIGN_IN: return R.string.fix_network;
            case UPDATE_WEBVIEW:
            default: return R.string.fix_webview;
        }
    }

    private void onFix() {
        if (mode == MODE_NO_WEBVIEW) {
            openWebViewSettings();
            return;
        }
        switch (fixAction) {
            case DATE_SETTINGS:
                startSafely(new Intent(Settings.ACTION_DATE_SETTINGS));
                break;
            case NETWORK_SIGN_IN:
                openNetworkSignIn();
                break;
            case UPDATE_WEBVIEW:
                openWebViewStore();
                break;
            default:
                break;
        }
    }

    private void startSafely(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // nothing on this phone can open it
        }
    }

    /** The system's own sign-in page for the network; without one, any plain http page makes the network show its sign-in. */
    private void openNetworkSignIn() {
        Intent portal = new Intent(ConnectivityManager.ACTION_CAPTIVE_PORTAL_SIGN_IN);
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        Network network = cm == null ? null : cm.getActiveNetwork();
        if (network != null) portal.putExtra(ConnectivityManager.EXTRA_NETWORK, network);
        try {
            startActivity(portal);
        } catch (ActivityNotFoundException | SecurityException e) {
            startSafely(new Intent(Intent.ACTION_VIEW, Uri.parse("http://neverssl.com")));
        }
    }

    /** Only the person can pass this on: it goes to the clipboard and nowhere else. */
    private void copyDetails() {
        if (failure == null || plan == null) return;
        String report = DiagnosticReport.build(plan.cause, getString(titleOf(plan.cause)), reportEnv(), failure);
        ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null) return;
        clipboard.setPrimaryClip(ClipData.newPlainText("Cairn", report));
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, R.string.diag_copied, Toast.LENGTH_SHORT).show();   // 13+ shows its own confirmation
    }

    private DiagnosticReport.Env reportEnv() {
        DiagnosticReport.Env env = new DiagnosticReport.Env();
        env.app = "Cairn " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + "), built " + DiagnosticReport.day(BuildConfig.BUILD_TIME_MS);
        env.android = Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + "), " + Build.MANUFACTURER + " " + Build.MODEL;
        env.webView = webViewVersion();
        env.network = NetInfo.read(this).text;
        return env;
    }

    /** The WebView's package and version where the system tells (Android 8+), else the Chrome version in the user agent. */
    private String webViewVersion() {
        if (Build.VERSION.SDK_INT >= 26) {
            PackageInfo info = WebView.getCurrentWebViewPackage();
            if (info != null) return info.versionName + " (" + info.packageName + ")";
        }
        if (web == null) return "not available";
        Matcher m = Pattern.compile("Chrome/([0-9.]+)").matcher(web.getSettings().getUserAgentString());
        return m.find() ? m.group(1) : "unknown";
    }

    // ── which resource failed: only the main document may replace the page with the error screen ──

    /** The main page of our server. A script, a font or a frame (ours or somebody else's) never takes the page away. */
    private boolean isMainDocument(String errorUrl) {
        Uri failed = Uri.parse(errorUrl == null ? "" : errorUrl);
        if (!isOurs(failed)) return false;
        boolean waitingForThePage = mode == MODE_PROGRESS && panel.getVisibility() == View.VISIBLE;
        return waitingForThePage || samePage(failed, Uri.parse(mainUrl));
    }

    private static boolean samePage(Uri a, Uri b) {
        if (a.getHost() == null || b.getHost() == null || !a.getHost().equalsIgnoreCase(b.getHost())) return false;
        int portA = a.getPort() > 0 ? a.getPort() : 443;
        int portB = b.getPort() > 0 ? b.getPort() : 443;
        String pathA = a.getPath() == null ? "" : a.getPath().replaceAll("/+$", "");
        String pathB = b.getPath() == null ? "" : b.getPath().replaceAll("/+$", "");
        return portA == portB && pathA.equals(pathB);
    }

    /** Remembered for "Copy details" only (host and code, no address paths); at most five. */
    private void noteOtherSslError(SslError error) {
        String host = Uri.parse(error.getUrl() == null ? "" : error.getUrl()).getHost();
        String entry = (host == null ? "?" : host) + " (" + codeOf(error.getPrimaryError()).label + ")";
        if (!otherSsl.contains(entry) && otherSsl.size() < 5) otherSsl.add(entry);
        if (failure != null && !failure.otherErrors.contains(entry) && failure.otherErrors.size() < 5) failure.otherErrors.add(entry);
    }

    private static SslDiagnosis.Code codeOf(int primary) {
        switch (primary) {
            case SslError.SSL_NOTYETVALID: return SslDiagnosis.Code.NOT_YET_VALID;
            case SslError.SSL_EXPIRED: return SslDiagnosis.Code.EXPIRED;
            case SslError.SSL_IDMISMATCH: return SslDiagnosis.Code.ID_MISMATCH;
            case SslError.SSL_UNTRUSTED: return SslDiagnosis.Code.UNTRUSTED;
            case SslError.SSL_DATE_INVALID: return SslDiagnosis.Code.DATE_INVALID;
            default: return SslDiagnosis.Code.INVALID;
        }
    }

    /** The certificate the web view complained about, reduced to names, dates and the signature algorithm (the last two when it can be read). */
    private static SslDiagnosis.Cert certOf(SslCertificate c) {
        if (c == null) return null;
        String subject = c.getIssuedTo() == null || c.getIssuedTo().getCName() == null ? "" : c.getIssuedTo().getCName();
        String issuer = c.getIssuedBy() == null || c.getIssuedBy().getCName() == null ? "" : c.getIssuedBy().getCName();
        X509Certificate x509 = x509Of(c);
        if (x509 == null) {
            return new SslDiagnosis.Cert(SslDiagnosis.clip(subject, 80), SslDiagnosis.clip(issuer, 80), 0, 0, "", !subject.isEmpty() && subject.equals(issuer));
        }
        boolean selfSigned = x509.getSubjectX500Principal().equals(x509.getIssuerX500Principal());
        return new SslDiagnosis.Cert(SslDiagnosis.clip(subject, 80), SslDiagnosis.clip(issuer, 80),
                x509.getNotBefore().getTime(), x509.getNotAfter().getTime(), x509.getSigAlgName(), selfSigned);
    }

    /**
     * The full certificate behind an SslCertificate: a getter on Android 10+; before that the saved-state bundle carries its encoded
     * bytes (the dates have no getter that old). Null when it cannot be read: the names alone are still reported.
     */
    private static X509Certificate x509Of(SslCertificate c) {
        try {
            if (Build.VERSION.SDK_INT >= 29) return c.getX509Certificate();
            Bundle saved = SslCertificate.saveState(c);
            byte[] der = saved == null ? null : saved.getByteArray("x509-certificate");
            if (der == null) return null;
            return (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(der));
        } catch (GeneralSecurityException | RuntimeException e) {
            return null;
        }
    }

    // ── trying again by itself while the error screen is up ──

    /**
     * While the error screen is shown, a network that appears or starts to work (Wi-Fi sign-in done, airplane mode off) and a return
     * from the settings both make the app try again. The first callbacks after registering only describe the network that is
     * already there, so they are not news. The callback is taken off when a new attempt starts and in onDestroy.
     */
    private void watchNetwork() {
        if (netCallback != null) return;
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm == null) return;
        boolean hadNetwork = cm.getActiveNetwork() != null;
        netBaseline = !hadNetwork;
        capsBaseline = !hadNetwork;
        netValidated = false;
        netCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                if (!netBaseline) {
                    netBaseline = true;
                    return;
                }
                ui.post(() -> scheduleRetry());
            }

            @Override
            public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                boolean validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                boolean news = capsBaseline && validated && !netValidated;
                capsBaseline = true;
                netValidated = validated;
                if (news) ui.post(() -> scheduleRetry());
            }
        };
        try {
            cm.registerDefaultNetworkCallback(netCallback);
        } catch (RuntimeException e) {
            netCallback = null;
        }
    }

    private void unwatchNetwork() {
        ui.removeCallbacks(autoRetry);
        ConnectivityManager.NetworkCallback callback = netCallback;
        if (callback == null) return;
        netCallback = null;
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        try {
            if (cm != null) cm.unregisterNetworkCallback(callback);
        } catch (RuntimeException ignored) {
            // it was not registered
        }
    }

    private void scheduleRetry() {
        ui.removeCallbacks(autoRetry);
        ui.postDelayed(autoRetry, AUTO_RETRY_DELAY_MS);
    }

    private void retryAutomatically() {
        if (mode != MODE_ERROR || web == null || serverUrl.isEmpty() || !foreground) return;
        if (SystemClock.elapsedRealtime() - lastConnectMs < RETRY_GAP_MS) return;
        connect(serverUrl);
    }

    // ── no web view on this phone ──

    private void showNoWebView() {
        mode = MODE_NO_WEBVIEW;
        unwatchNetwork();
        panel.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        title.setVisibility(View.VISIBLE);
        title.setText(R.string.nowebview_title);
        text.setText(R.string.nowebview_reason);
        hints.setText("• " + getString(R.string.hint_webview_missing));
        hints.setVisibility(View.VISIBLE);
        checking.setVisibility(View.GONE);
        input.setVisibility(View.GONE);
        fix.setVisibility(View.VISIBLE);
        fix.setText(R.string.fix_app_settings);
        styleButton(fix, true);
        fix2.setVisibility(View.VISIBLE);
        fix2.setText(R.string.fix_store);
        styleButton(fix2, false);
        primary.setVisibility(View.VISIBLE);
        primary.setText(R.string.retry);
        styleButton(primary, false);
        copy.setVisibility(View.GONE);
        secondary.setVisibility(View.GONE);
    }

    /** Called from "Try again" and when the person comes back from the settings: the web view may work now. */
    private void retryWebView() {
        if (!buildWebView()) return;
        root.requestApplyInsets();
        start();
    }

    private String webViewPackage() {
        if (Build.VERSION.SDK_INT >= 26) {
            PackageInfo info = WebView.getCurrentWebViewPackage();
            if (info != null) return info.packageName;
        }
        return WEBVIEW_PACKAGE;
    }

    private void openWebViewSettings() {
        startSafely(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + webViewPackage())));
    }

    private void openWebViewStore() {
        String id = webViewPackage();
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + id)));
        } catch (ActivityNotFoundException e) {
            startSafely(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + id)));
        }
    }

    // ───────────────────────────── the web view ─────────────────────────────

    /** False when this phone has no usable WebView (switched off, being updated, not installed): the constructor throws then. */
    @SuppressLint("SetJavaScriptEnabled")
    private boolean buildWebView() {
        try {
            web = new WebView(this);
        } catch (RuntimeException | LinkageError e) {
            web = null;
            return false;
        }
        web.setBackgroundColor(frameColor);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);   // spoken answers play without an extra tap
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " CairnApp/" + BuildConfig.VERSION_NAME);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, agent, disposition, mime, length) -> startSave(url, agent, disposition, mime));
        // no JavaScript bridge on purpose: the page cannot call into the app
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return true;
    }

    /** The renderer process died (usually out of memory): build a fresh view instead of closing the app. */
    private void rebuildWebView() {
        if (web != null) {
            root.removeView(web);
            web.destroy();
            web = null;
        }
        if (!buildWebView()) {
            showNoWebView();
            return;
        }
        root.requestApplyInsets();                          // the fresh view needs the bar heights again
        if (!serverUrl.isEmpty()) connect(serverUrl);
    }

    private void openOutside(Uri u) {
        String scheme = u.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme) && !"mailto".equals(scheme) && !"tel".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (ActivityNotFoundException ignored) {
            // no app for this link
        }
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return false;
            Uri u = request.getUrl();
            if (isOurs(u) || "about".equals(u.getScheme())) return false;
            openOutside(u);                                // links to other sites open in the browser, not inside the app
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (isOurs(Uri.parse(url))) {
                pageFailed = false;
                mainUrl = url;                             // called once per main frame load: the document that may fail the screen
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            pushInsets();                                  // the bar heights are known before the first frame is shown
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            CookieManager.getInstance().flush();           // keep the sign-in even if the system kills the app right now
            pushInsets();
            if (!pageFailed && isOurs(Uri.parse(url))) panel.setVisibility(View.GONE);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            pageFailed = true;
            if (sslDiagnosed) return;                      // the certificate callback of this attempt already said more than this can
            SslDiagnosis.Facts f = newFailure();
            int code = error.getErrorCode();
            f.description = String.valueOf(error.getDescription());
            f.handshakeFailed = code == ERROR_FAILED_SSL_HANDSHAKE;
            f.networkFailure = code == ERROR_HOST_LOOKUP || code == ERROR_CONNECT || code == ERROR_TIMEOUT || code == ERROR_IO;
            diagnose(f);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && response.getStatusCode() >= 500) {
                pageFailed = true;
                SslDiagnosis.Facts f = newFailure();
                f.httpStatus = response.getStatusCode();
                f.description = "HTTP " + response.getStatusCode();
                diagnose(f);
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();                              // never continue past a certificate problem, whatever resource it is
            if (!isMainDocument(error.getUrl())) {
                noteOtherSslError(error);                  // a script, a font or a frame: the page stays, the details mention it
                return;
            }
            pageFailed = true;
            sslDiagnosed = true;
            SslDiagnosis.Facts f = newFailure();
            f.code = codeOf(error.getPrimaryError());
            SslDiagnosis.Cert cert = certOf(error.getCertificate());
            if (cert != null) f.chain.add(cert);
            diagnose(f);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            rebuildWebView();
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePathCallback != null) filePathCallback.onReceiveValue(null);
            filePathCallback = callback;
            try {
                startActivityForResult(params.createIntent(), REQ_FILE);
            } catch (ActivityNotFoundException e) {
                filePathCallback = null;
                callback.onReceiveValue(null);
            }
            return true;
        }

        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> askMic(request));
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingMic == request) pendingMic = null;
        }

        /** The page's one-way note to the app. Only lines printed by our own scripts count; everything else is dropped. */
        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            String source = message.sourceId();
            if (source != null && source.startsWith(serverUrl + "/js/")) handleSignal(message.message());
            return true;                                   // handled: nothing is written to the system log
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(R.string.ok, (d, w) -> result.confirm())
                    .setOnCancelListener(d -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(R.string.ok, (d, w) -> result.confirm())
                    .setNegativeButton(R.string.cancel, (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
            if (message != null && message.startsWith(DeviceAction.PREFIX)) {
                confirmDeviceAction(view, url, message, result);
                return true;
            }
            final EditText field = new EditText(MainActivity.this);
            field.setText(defaultValue);
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setView(field)
                    .setPositiveButton(R.string.ok, (d, w) -> result.confirm(field.getText().toString()))
                    .setNegativeButton(R.string.cancel, (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .show();
            return true;
        }
    }

    private boolean allowDeviceAction(WebView view, String source) {
        return view == web && foreground && !pageFailed && panel.getVisibility() == View.GONE
                && DeviceAction.trusted(serverUrl, view.getUrl(), source);
    }

    /** The page supplies a command, never the confirmation text, an intent name, a URI or arbitrary extras. */
    private void confirmDeviceAction(WebView view, String source, String message, JsPromptResult result) {
        DeviceAction action = DeviceAction.parse(message);
        if (action == null || !allowDeviceAction(view, source)) {
            result.confirm("failed");
            return;
        }
        final Intent intent;
        final String question;
        int n = action.value;
        switch (action.kind) {
            case ALARM:
                intent = new Intent(AlarmClock.ACTION_SET_ALARM)
                        .putExtra(AlarmClock.EXTRA_HOUR, n / 60).putExtra(AlarmClock.EXTRA_MINUTES, n % 60)
                        .putExtra(AlarmClock.EXTRA_SKIP_UI, false);
                question = getString(R.string.device_alarm, String.format(Locale.ROOT, "%02d:%02d", n / 60, n % 60));
                break;
            case TIMER:
                intent = new Intent(AlarmClock.ACTION_SET_TIMER)
                        .putExtra(AlarmClock.EXTRA_LENGTH, n).putExtra(AlarmClock.EXTRA_SKIP_UI, false);
                question = getString(R.string.device_timer, String.format(Locale.ROOT, "%02d:%02d:%02d", n / 3600, n / 60 % 60, n % 60));
                break;
            case ALARMS:
                intent = new Intent(AlarmClock.ACTION_SHOW_ALARMS);
                question = getString(R.string.device_alarms);
                break;
            case WIFI:
                intent = new Intent(Settings.ACTION_WIFI_SETTINGS);
                question = getString(R.string.device_wifi);
                break;
            case BLUETOOTH:
                intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
                question = getString(R.string.device_bluetooth);
                break;
            case SOUND:
                intent = new Intent(Settings.ACTION_SOUND_SETTINGS);
                question = getString(R.string.device_sound);
                break;
            case DISPLAY:
                intent = new Intent(Settings.ACTION_DISPLAY_SETTINGS);
                question = getString(R.string.device_display);
                break;
            case BATTERY:
                intent = new Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS);
                question = getString(R.string.device_battery);
                break;
            default:
                result.confirm("failed");
                return;
        }
        new AlertDialog.Builder(this)
                .setTitle(R.string.app_name)
                .setMessage(question)
                .setPositiveButton(R.string.device_open, (dialog, which) -> {
                    if (!allowDeviceAction(view, source)) { result.confirm("failed"); return; }
                    try {
                        startActivity(intent);
                    } catch (ActivityNotFoundException | SecurityException unavailable) {
                        result.confirm("failed");
                        return;
                    }
                    result.confirm("opened");
                })
                .setNegativeButton(R.string.cancel, (dialog, which) -> result.confirm("cancelled"))
                .setOnCancelListener(dialog -> result.confirm("cancelled"))
                .show();
    }

    // ───────────────────────────── system bars ─────────────────────────────

    private boolean isNight() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Edge to edge: the page fills the screen and shows through the status bar and the navigation bar. */
    private void setupSystemBars(boolean lightPage) {
        Window w = getWindow();
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);     // no grey veil behind the three navigation buttons
        }
        if (Build.VERSION.SDK_INT >= 28) {
            // draw into the camera cut-out on the short edges too; the side heights below tell the page how far to stay clear of it
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }
        if (Build.VERSION.SDK_INT >= 30) w.setDecorFitsSystemWindows(false);
        applyBarIcons(lightPage);
        if (Build.VERSION.SDK_INT >= 30) followKeyboard();
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            // During an IME animation Android sends the final size here before the first frame.
            if (imeAnimations == 0) readInsets(insets);
            return insets;
        });
        root.requestApplyInsets();
    }

    @android.annotation.TargetApi(30)
    private void followKeyboard() {
        root.setWindowInsetsAnimationCallback(new WindowInsetsAnimation.Callback(WindowInsetsAnimation.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
            @Override
            public void onPrepare(WindowInsetsAnimation animation) {
                if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) imeAnimations++;
            }

            @Override
            public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
                if (imeAnimations > 0) readInsets(insets);
                return insets;
            }

            @Override
            public void onEnd(WindowInsetsAnimation animation) {
                if ((animation.getTypeMask() & WindowInsets.Type.ime()) == 0) return;
                imeAnimations = Math.max(0, imeAnimations - 1);
                if (imeAnimations == 0) root.requestApplyInsets();
            }
        });
    }

    /** The page reported its colour: bar icons, the window and the frame around the page follow it, and it is remembered for the next start. */
    private void applyTheme(boolean light) {
        frameColor = light ? BG_LIGHT : BG_DARK;
        lightFrame = light;
        applyBarIcons(light);
        getWindow().setBackgroundDrawable(new ColorDrawable(frameColor));
        root.setBackgroundColor(frameColor);
        panel.setBackgroundColor(frameColor);
        stylePanel();
        if (web != null) web.setBackgroundColor(frameColor);
        String name = light ? "light" : "dark";
        if (!name.equals(prefs.getString(PREF_THEME, ""))) prefs.edit().putString(PREF_THEME, name).apply();
    }

    /** Dark icons on a light page, light icons on a dark one. */
    @SuppressWarnings("deprecation")
    private void applyBarIcons(boolean lightPage) {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(lightPage ? mask : 0, mask);
            }
        } else {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (lightPage && Build.VERSION.SDK_INT >= 23) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (lightPage && Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            w.getDecorView().setSystemUiVisibility(flags);
        }
        if (Build.VERSION.SDK_INT < 26) w.setNavigationBarColor(lightPage ? NAV_SCRIM : Color.TRANSPARENT);
    }

    /**
     * Splits the system insets into the bars and the keyboard. The page extends under the bars (it pads itself by the
     * heights it is told); while the keyboard is up the web view ends where the keyboard begins, as it did before.
     */
    @SuppressWarnings("deprecation")
    private void readInsets(WindowInsets insets) {
        int top;
        int nav;
        int keyboard;
        int left;
        int right;
        if (Build.VERSION.SDK_INT >= 30) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            top = bars.top;
            nav = bars.bottom;
            left = bars.left;
            right = bars.right;
            keyboard = ime.bottom;
        } else {
            top = insets.getSystemWindowInsetTop();
            nav = insets.getStableInsetBottom();
            left = insets.getSystemWindowInsetLeft();
            right = insets.getSystemWindowInsetRight();
            if (Build.VERSION.SDK_INT >= 28) {
                DisplayCutout cutout = insets.getDisplayCutout();
                if (cutout != null) {
                    left = Math.max(left, cutout.getSafeInsetLeft());
                    right = Math.max(right, cutout.getSafeInsetRight());
                }
            }
            int system = insets.getSystemWindowInsetBottom();
            keyboard = system > nav ? system : 0;
        }
        int bottom = keyboard > 0 ? 0 : nav;
        boolean barsChanged = insetTop != top || insetBottom != bottom || insetLeft != left || insetRight != right;
        insetTop = top;
        insetBottom = bottom;
        insetLeft = left;
        insetRight = right;
        if (web != null) {
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) web.getLayoutParams();
            if (lp.bottomMargin != keyboard) {
                lp.bottomMargin = keyboard;
                web.setLayoutParams(lp);
            }
        }
        panel.setPadding(dp(32) + left, dp(32) + top, dp(32) + right, dp(32) + (keyboard > 0 ? keyboard : nav));
        if (barsChanged) pushInsets();
    }

    /** Tells the page how big the bars and the cut-out are, in CSS pixels (the page uses them as --cairn-sat, -sab, -sal and -sar). */
    private void pushInsets() {
        if (web == null) return;
        float density = getResources().getDisplayMetrics().density;
        String js = "(function(){var s=document.documentElement.style;"
                + "s.setProperty('--cairn-sat','" + Math.round(insetTop / density) + "px');"
                + "s.setProperty('--cairn-sab','" + Math.round(insetBottom / density) + "px');"
                + "s.setProperty('--cairn-sal','" + Math.round(insetLeft / density) + "px');"
                + "s.setProperty('--cairn-sar','" + Math.round(insetRight / density) + "px');})()";
        web.evaluateJavascript(js, null);
    }

    // ───────────────────────────── notes from the page, and notifications ─────────────────────────────

    /**
     * The only things the page can ask for, one per console line: the colour of the bar icons, the notification permission
     * and a "reply ready" notification. Anything else is ignored, and the text of a notification is cut to a safe length.
     */
    private void handleSignal(String line) {
        if (line == null || !line.startsWith("cairn:")) return;
        String body = line.substring(6);
        if (body.equals("theme:light")) applyTheme(true);
        else if (body.equals("theme:dark")) applyTheme(false);
        else if (body.equals("notify:clear")) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(NOTIFY_ID);
        }
        else if (body.equals("notify:ask")) askNotifications(false);
        else if (body.equals("notify:ask!")) askNotifications(true);
        else if (body.startsWith("reply:") && body.length() < 600) showReply(body.substring(6));
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_REPLIES, getString(R.string.notify_channel), NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription(getString(R.string.notify_channel_desc));
        nm.createNotificationChannel(channel);
    }

    /** Android 13+ needs the person's yes. Asked once on its own; again (or the system page) only when they flip the switch themselves. */
    private void askNotifications(boolean explicit) {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        if (!explicit && prefs.getBoolean(PREF_ASKED_NOTIFY, false)) return;
        prefs.edit().putBoolean(PREF_ASKED_NOTIFY, true).apply();
        if (explicit && prefs.getBoolean(PREF_DENIED_NOTIFY, false)) {
            Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            try {
                startActivity(settings);
            } catch (ActivityNotFoundException ignored) {
                // no settings page to open
            }
            return;
        }
        requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
    }

    private static String clip(String text, int max) {
        String t = text == null ? "" : text.replaceAll("\\s+", " ").trim();
        return t.length() > max ? t.substring(0, max - 1) + "…" : t;
    }

    /** `json` is {"t": title, "b": text}. Shown only while the app is in the background; tapping it opens the app. */
    @SuppressWarnings("deprecation")
    private void showReply(String json) {
        if (foreground) return;
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        String heading;
        String text;
        try {
            JSONObject o = new JSONObject(json);
            heading = clip(o.optString("t", "Cairn"), 60);
            text = clip(o.optString("b", ""), 140);
        } catch (Exception e) {
            return;
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL_REPLIES) : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_cairn).setContentTitle(heading).setContentText(text).setContentIntent(tap).setAutoCancel(true);
        nm.notify(NOTIFY_ID, b.build());
    }

    // ───────────────────────────── microphone ─────────────────────────────

    /** Only the microphone, only for our own server. Camera, location and everything else are refused. */
    private void askMic(PermissionRequest request) {
        boolean audioOnly = request.getResources().length > 0;
        for (String r : request.getResources()) {
            if (!PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) audioOnly = false;
        }
        if (!audioOnly || !isOurs(request.getOrigin())) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
            return;
        }
        if (pendingMic != null) pendingMic.deny();
        pendingMic = request;
        requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, REQ_MIC);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == REQ_NOTIFY) {
            boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            prefs.edit().putBoolean(PREF_DENIED_NOTIFY, !granted).apply();
            if (!granted) Toast.makeText(this, R.string.notify_denied, Toast.LENGTH_LONG).show();
            return;
        }
        if (code != REQ_MIC || pendingMic == null) return;
        PermissionRequest request = pendingMic;
        pendingMic = null;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else {
            request.deny();
            Toast.makeText(this, R.string.mic_denied, Toast.LENGTH_LONG).show();
        }
    }

    // ───────────────────────────── files: picking and saving ─────────────────────────────

    /** Downloads (project archives, chat exports) are saved through the system "save as" dialog: no storage permission needed. */
    private void startSave(String url, String agent, String disposition, String mime) {
        if (url == null || serverUrl.isEmpty() || !url.startsWith(serverUrl + "/") || !isOurs(Uri.parse(url))) {
            Toast.makeText(this, R.string.download_unsupported, Toast.LENGTH_LONG).show();
            return;
        }
        if (saveUrl != null) return; // A second download must not replace the file in an open picker.
        saveUrl = url;
        saveAgent = agent;
        saveCookie = CookieManager.getInstance().getCookie(url);
        String saveName = DownloadName.from(disposition, URLUtil.guessFileName(url, null, mime));
        String type = mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(type)
                .putExtra(Intent.EXTRA_TITLE, saveName);
        try {
            startActivityForResult(intent, REQ_SAVE);
        } catch (ActivityNotFoundException e) {
            clearSave();
            Toast.makeText(this, R.string.save_failed, Toast.LENGTH_LONG).show();
        }
    }

    private void clearSave() {
        saveUrl = saveCookie = saveAgent = null;
    }

    private void save(final Uri destination) {
        final String url = saveUrl;
        final String cookie = saveCookie;
        final String agent = saveAgent;
        clearSave();
        if (url == null || serverUrl.isEmpty() || !url.startsWith(serverUrl + "/")
                || !"content".equals(destination.getScheme())) {
            Toast.makeText(this, R.string.save_failed, Toast.LENGTH_LONG).show();
            return;
        }
        new Thread(() -> {
            boolean ok = false;
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(60000);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Accept-Encoding", "identity");
                if (cookie != null) connection.setRequestProperty("Cookie", cookie);
                if (agent != null) connection.setRequestProperty("User-Agent", agent);
                if (connection.getResponseCode() == HttpURLConnection.HTTP_OK) {
                    int length = connection.getContentLength();
                    long copied = 0;
                    try (InputStream in = connection.getInputStream(); OutputStream out = getContentResolver().openOutputStream(destination)) {
                        byte[] buffer = new byte[64 * 1024];
                        int n;
                        if (out == null) throw new java.io.IOException("No document stream");
                        while ((n = in.read(buffer)) != -1) {
                            out.write(buffer, 0, n);
                            copied += n;
                        }
                        ok = length < 0 ? copied > 0 : copied == length;
                    }
                }
            } catch (Exception e) {
                ok = false;
            } finally {
                if (connection != null) connection.disconnect();
            }
            final boolean saved = ok;
            runOnUiThread(() -> Toast.makeText(MainActivity.this, saved ? R.string.saved : R.string.save_failed, Toast.LENGTH_LONG).show());
        }, "cairn-save").start();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == REQ_FILE) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
                filePathCallback = null;
            }
        } else if (request == REQ_SAVE) {
            if (result == RESULT_OK && data != null && data.getData() != null) save(data.getData());
            else clearSave();
        }
    }

    // ───────────────────────────── lifecycle ─────────────────────────────

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web == null || panel.getVisibility() != View.GONE) {      // no page on screen: there is no menu or window to close
            goBackOrLeave();
            return;
        }
        // The page is asked first: if a menu, a window, a sheet or the drawer is open, closing it is what Back means. The page gets nothing
        // new for this (no JavaScript interface, no call from the page into the app): the answer is the result of the script below.
        final boolean[] answered = new boolean[1];
        final Runnable giveUp = new Runnable() {
            @Override
            public void run() {
                if (answered[0]) return;
                answered[0] = true;
                goBackOrLeave();                                       // the page did not answer in time: Back must never get stuck
            }
        };
        ui.postDelayed(giveUp, BACK_ANSWER_MS);
        web.evaluateJavascript("window.__cairnBack&&window.__cairnBack()", value -> {
            if (answered[0]) return;
            answered[0] = true;
            ui.removeCallbacks(giveUp);
            if (!"true".equals(value)) goBackOrLeave();                // anything but a plain true: nothing was closed
        });
    }

    /** What Back did before the page was asked: one step back in the page's history, or, at its start, the app goes to the background. */
    private void goBackOrLeave() {
        if (web != null && panel.getVisibility() == View.GONE && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (web != null) {
            web.onResume();
            web.evaluateJavascript("window.__cairnBg=false;window.dispatchEvent(new Event('cairn-resume'))", null);
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(NOTIFY_ID);              // the person is back: the notification has done its job
        // back from the date or network settings (or from enabling WebView): try again once, not in a loop
        if (mode == MODE_NO_WEBVIEW) retryWebView();
        else if (mode == MODE_ERROR && !serverUrl.isEmpty() && SystemClock.elapsedRealtime() - lastConnectMs >= RETRY_GAP_MS) connect(serverUrl);
    }

    @Override
    protected void onPause() {
        foreground = false;
        if (web != null) {
            web.evaluateJavascript("window.__cairnBg=true;window.dispatchEvent(new Event('cairn-pause'))", null);   // JavaScript keeps running in the background; the page knows it is not on screen
            web.onPause();
        }
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        unwatchNetwork();
        ui.removeCallbacksAndMessages(null);
        if (web != null) {
            root.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
