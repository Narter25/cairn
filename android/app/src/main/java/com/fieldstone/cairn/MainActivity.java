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
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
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
import android.widget.TextView;
import android.widget.Toast;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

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
    private static final String CHANNEL_REPLIES = "replies";
    private static final int NOTIFY_ID = 1;

    private static final int MODE_PROGRESS = 0;
    private static final int MODE_ERROR = 1;
    private static final int MODE_SETUP = 2;

    private SharedPreferences prefs;
    private FrameLayout root;
    private WebView web;

    // the panel above the page: progress, error with "try again", or the first-start address form
    private LinearLayout panel;
    private ProgressBar spinner;
    private TextView title;
    private TextView text;
    private EditText input;
    private Button primary;
    private Button secondary;
    private int mode = MODE_PROGRESS;

    private String serverUrl = "";
    private String serverHost = "";
    private boolean pageFailed;
    private boolean foreground;
    private int insetTop;                               // px, the status bar (and a camera cut-out)
    private int insetBottom;                            // px, the navigation bar; 0 while the keyboard is up

    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingMic;
    private String saveUrl;
    private String saveCookie;
    private String saveAgent;
    private String saveName;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.app_bg));
        setContentView(root);
        buildPanel();
        buildWebView();
        setupSystemBars();
        createNotificationChannel();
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
        pageFailed = false;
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
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(dp(32), dp(32), dp(32), dp(32));
        panel.setBackgroundColor(getColor(R.color.app_bg));
        panel.setClickable(true);                       // swallow touches so the page below cannot be used while the panel is up

        spinner = new ProgressBar(this);
        title = new TextView(this);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setGravity(Gravity.CENTER);
        text = new TextView(this);
        text.setGravity(Gravity.CENTER);
        text.setPadding(0, dp(8), 0, dp(16));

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

        LinearLayout.LayoutParams wide = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        panel.addView(spinner);
        panel.addView(title);
        panel.addView(text);
        panel.addView(input, wide);
        panel.addView(primary, wide);
        panel.addView(secondary, wide);
        root.addView(panel, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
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
    }

    private void showError(String detail) {
        mode = MODE_ERROR;
        panel.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        title.setVisibility(View.VISIBLE);
        title.setText(R.string.error_title);
        text.setText(detail == null ? "" : detail);
        input.setVisibility(View.GONE);
        primary.setVisibility(View.VISIBLE);
        primary.setText(R.string.retry);
        secondary.setVisibility(canChangeServer() ? View.VISIBLE : View.GONE);
        secondary.setText(R.string.change_server);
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
        secondary.setVisibility(View.GONE);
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
        }
    }

    private void onSecondary() {
        if (mode == MODE_ERROR && canChangeServer()) showSetup();
    }

    // ───────────────────────────── the web view ─────────────────────────────

    @SuppressLint("SetJavaScriptEnabled")
    private void buildWebView() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.app_bg));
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
    }

    /** The renderer process died (usually out of memory): build a fresh view instead of closing the app. */
    private void rebuildWebView() {
        root.removeView(web);
        web.destroy();
        buildWebView();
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
            if (isOurs(Uri.parse(url))) pageFailed = false;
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
            if (request.isForMainFrame()) {
                pageFailed = true;
                showError(error.getDescription().toString());
            }
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && response.getStatusCode() >= 500) {
                pageFailed = true;
                showError("HTTP " + response.getStatusCode());
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();                              // never continue past a certificate problem
            pageFailed = true;
            showError(getString(R.string.error_ssl));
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

    // ───────────────────────────── system bars ─────────────────────────────

    private boolean isNight() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Edge to edge: the page fills the screen and shows through the status bar and the navigation bar. */
    private void setupSystemBars() {
        Window w = getWindow();
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);     // no grey veil behind the three navigation buttons
        }
        if (Build.VERSION.SDK_INT >= 30) w.setDecorFitsSystemWindows(false);
        applyBarIcons(!isNight());
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            readInsets(insets);
            return insets;
        });
        root.requestApplyInsets();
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
        if (Build.VERSION.SDK_INT >= 30) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            top = bars.top;
            nav = bars.bottom;
            keyboard = ime.bottom;
        } else {
            top = insets.getSystemWindowInsetTop();
            nav = insets.getStableInsetBottom();
            int system = insets.getSystemWindowInsetBottom();
            keyboard = system > nav ? system : 0;
        }
        insetTop = top;
        insetBottom = keyboard > 0 ? 0 : nav;
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) web.getLayoutParams();
        if (lp.bottomMargin != keyboard) {
            lp.bottomMargin = keyboard;
            web.setLayoutParams(lp);
        }
        panel.setPadding(dp(32), dp(32) + top, dp(32), dp(32) + (keyboard > 0 ? keyboard : nav));
        pushInsets();
    }

    /** Tells the page how tall the bars are, in CSS pixels (the page uses them as --cairn-sat and --cairn-sab). */
    private void pushInsets() {
        if (web == null) return;
        float density = getResources().getDisplayMetrics().density;
        String js = "(function(){var s=document.documentElement.style;"
                + "s.setProperty('--cairn-sat','" + Math.round(insetTop / density) + "px');"
                + "s.setProperty('--cairn-sab','" + Math.round(insetBottom / density) + "px');})()";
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
        if (body.equals("theme:light")) applyBarIcons(true);
        else if (body.equals("theme:dark")) applyBarIcons(false);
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
        if (url == null || !url.startsWith(serverUrl + "/")) {
            Toast.makeText(this, R.string.download_unsupported, Toast.LENGTH_LONG).show();
            return;
        }
        saveUrl = url;
        saveAgent = agent;
        saveCookie = CookieManager.getInstance().getCookie(url);
        saveName = URLUtil.guessFileName(url, disposition, mime);
        String type = mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(type)
                .putExtra(Intent.EXTRA_TITLE, saveName);
        try {
            startActivityForResult(intent, REQ_SAVE);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.save_failed, Toast.LENGTH_LONG).show();
        }
    }

    private void save(final Uri destination) {
        final String url = saveUrl;
        final String cookie = saveCookie;
        final String agent = saveAgent;
        new Thread(() -> {
            boolean ok = false;
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(60000);
                if (cookie != null) connection.setRequestProperty("Cookie", cookie);
                if (agent != null) connection.setRequestProperty("User-Agent", agent);
                if (connection.getResponseCode() / 100 == 2) {
                    try (InputStream in = connection.getInputStream(); OutputStream out = getContentResolver().openOutputStream(destination)) {
                        byte[] buffer = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
                        ok = true;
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
        } else if (request == REQ_SAVE && result == RESULT_OK && data != null && data.getData() != null) {
            save(data.getData());
        }
    }

    // ───────────────────────────── lifecycle ─────────────────────────────

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (panel.getVisibility() == View.GONE && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        web.onResume();
        web.evaluateJavascript("window.__cairnBg=false", null);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(NOTIFY_ID);              // the person is back: the notification has done its job
    }

    @Override
    protected void onPause() {
        foreground = false;
        web.evaluateJavascript("window.__cairnBg=true", null);   // JavaScript keeps running in the background; the page knows it is not on screen
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
