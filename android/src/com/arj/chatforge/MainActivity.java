package com.arj.chatforge;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.view.WindowManager;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * ChatForge Android shell by A.R.J.
 *
 * Hardened shell (2026-12-16 lessons): predictive back, WebView lifecycle
 * teardown, file-chooser callback closed exactly once, state-restore
 * fallback, runtime-only assets.
 *
 * Native streaming HTTP bridge: the WebView page cannot reliably call
 * provider APIs itself (CORS, cleartext rules for local Ollama), so requests
 * run here and stream back line by line. HTTPS is allowed to any host;
 * plain HTTP only to localhost / private LAN hosts. API keys arrive in
 * headers from the page, are used for that one request, and are never
 * logged or stored natively.
 */
public class MainActivity extends Activity {
    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private OnBackInvokedCallback backCb;
    private ExecutorService executor;
    private String pendingSaveText;
    private static final int REQ_SAVE = 43;
    private final Map<String, HttpURLConnection> active = new ConcurrentHashMap<>();
    /* Ids cancelled before/without a live connection (stop race): a
       request that starts after cancel must abort, not stream on. */
    private final Map<String, Long> cancelledIds = new ConcurrentHashMap<>();
    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private int backGeneration;

    private void closeFileCb(Uri[] value) {
        if (fileCb != null) {
            ValueCallback<Uri[]> cb = fileCb;
            fileCb = null;
            cb.onReceiveValue(value);
        }
    }

    private boolean backPending;

    /* Back law (2026-12-17): ask the page first. It shows Stay/Exit at
       the root and Discard/Keep editing for a dirty form, and only
       returns "back" for an ordinary internal history step. If the page
       cannot answer, never exit silently: confirm natively. */
    private void handleBack() {
        if (web == null) { finish(); return; }
        if (backPending) return;
        backPending = true;
        final int generation = ++backGeneration;
        /* If the page never answers, Back must not stay dead. */
        uiHandler.postDelayed(new Runnable() {
            @Override public void run() {
                if (backPending && generation == backGeneration) {
                    backPending = false;
                    if (web != null) showExitDialog();
                }
            }
        }, 1500);
        web.evaluateJavascript(
            "window.__arjBack ? window.__arjBack() : null",
            new ValueCallback<String>() {
                @Override public void onReceiveValue(String value) {
                    if (generation != backGeneration || !backPending) return;
                    backPending = false;
                    if (web == null) return;
                    if ("\"handled\"".equals(value)) return;
                    /* Only an explicit page "back" (an internal panel
                       history step) may use WebView history; anything
                       else must never bypass the exit confirmation. */
                    if ("\"back\"".equals(value)) {
                        String url = web.getUrl();
                        if (web.canGoBack() && url != null
                                && url.startsWith("file:///android_asset/")) {
                            web.goBack();
                        } else {
                            web.evaluateJavascript(
                                "window.__arjForceCloseLayer && window.__arjForceCloseLayer()",
                                null);
                        }
                        return;
                    }
                    showExitDialog();
                }
            });
    }

    private void showExitDialog() {
        new AlertDialog.Builder(this)
            .setTitle("Exit ChatForge?")
            .setMessage("Exit ChatForge?")
            .setNegativeButton("Stay", null)
            .setPositiveButton("Exit", new DialogInterface.OnClickListener() {
                @Override public void onClick(DialogInterface d, int w) { finish(); }
            })
            .show();
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        /* Keep chats/keys out of recents thumbnails and screenshots. */
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE);
        executor = Executors.newCachedThreadPool();
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(11, 11, 15));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new NativeBridge(), "ChatForgeNative");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String u = r.getUrl().toString();
                if (u.startsWith("file:///android_asset/")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); }
                catch (Exception e) { /* no handler; stay in app */ }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb,
                                                       FileChooserParams p) {
                closeFileCb(null);
                fileCb = cb;
                try {
                    startActivityForResult(p.createIntent(), 42);
                } catch (Exception e) {
                    closeFileCb(null);
                    return false;
                }
                return true;
            }
        });
        setContentView(web);
        if (Build.VERSION.SDK_INT >= 33) {
            backCb = new OnBackInvokedCallback() {
                @Override public void onBackInvoked() { handleBack(); }
            };
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCb);
        }
        WebBackForwardList restored = (b != null) ? web.restoreState(b) : null;
        String restoredUrl = web.getUrl();
        if (restored == null || restoredUrl == null
                || !restoredUrl.startsWith("file:///android_asset/index.html")) {
            /* A restored about:blank/foreign page would strand the user
               on a blank app; always land on the real entry page. */
            web.loadUrl("file:///android_asset/index.html");
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        /* singleTask: reuse this instance and its WebView state instead
           of stacking a second copy that overwrites saved chats. */
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == 42) {
            closeFileCb(WebChromeClient.FileChooserParams.parseResult(res, data));
        } else if (req == REQ_SAVE) {
            String text = pendingSaveText;
            pendingSaveText = null;
            if (text == null) text = readPendingSaveFile();
            deletePendingSaveFile();
            Uri uri = (res == RESULT_OK && data != null) ? data.getData() : null;
            if (uri == null) { notifySaved("cancelled"); return; }
            if (text == null || executor == null) { notifySaved("failed"); return; }
            final Uri target = uri;
            final String payload = text;
            executor.execute(new Runnable() {
                @Override public void run() {
                    boolean ok = false;
                    try (OutputStream out =
                            getContentResolver().openOutputStream(target, "wt")) {
                        if (out != null) {
                            out.write(payload.getBytes(StandardCharsets.UTF_8));
                            out.flush();
                            ok = true;
                        }
                    } catch (Exception e) {
                        ok = false;
                    }
                    if (!ok) {
                        /* Never leave a truncated backup behind that
                           looks like a real export. */
                        try {
                            DocumentsContract.deleteDocument(
                                    getContentResolver(), target);
                        } catch (Exception ignored) { }
                    }
                    final String outcome = ok ? "ok" : "failed";
                    runOnUiThread(new Runnable() {
                        @Override public void run() { notifySaved(outcome); }
                    });
                }
            });
        }
    }

    /* Pending export text survives activity recreation via a private
       cache file (a Bundle cannot hold a multi-MB backup). The write
       is atomic (tmp file + fsync + rename) and the file ends with a
       length + SHA-256 trailer, so a process death mid-write can
       never be read back as a complete export: a short or corrupt
       file reads as null and the save is reported "failed". */
    private File pendingSaveFile() {
        return new File(getCacheDir(), "pending-save.txt");
    }

    private File pendingSaveTmpFile() {
        return new File(getCacheDir(), "pending-save.txt.tmp");
    }

    private static String sha256Hex(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder hex = new StringBuilder(digest.length * 2);
        for (byte b : digest) hex.append(String.format("%02x", b));
        return hex.toString();
    }

    private boolean writePendingSaveFile(String text) {
        File tmp = pendingSaveTmpFile();
        try {
            byte[] payload = text.getBytes(StandardCharsets.UTF_8);
            byte[] trailer = ("\nCF1:" + payload.length + ":"
                    + sha256Hex(payload)).getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(payload);
                out.write(trailer);
                out.flush();
                out.getFD().sync();
            }
            if (!tmp.renameTo(pendingSaveFile())) {
                tmp.delete();
                return false;
            }
            return true;
        } catch (Exception e) {
            try { tmp.delete(); } catch (Exception ignored) { }
            return false;
        }
    }

    private String readPendingSaveFile() {
        File f = pendingSaveFile();
        /* Payload cap plus trailer; anything larger is not ours. */
        if (!f.exists() || f.length() > 30000100L) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] bytes = new byte[(int) f.length()];
            int read = 0;
            while (read < bytes.length) {
                int n = in.read(bytes, read, bytes.length - read);
                if (n < 0) break;
                read += n;
            }
            if (read != bytes.length) return null;
            String whole = new String(bytes, StandardCharsets.UTF_8);
            int marker = whole.lastIndexOf("\nCF1:");
            if (marker < 0) return null;
            String[] parts = whole.substring(marker + 5).split(":");
            if (parts.length != 2) return null;
            long declared = Long.parseLong(parts[0]);
            String payloadText = whole.substring(0, marker);
            byte[] payload = payloadText.getBytes(StandardCharsets.UTF_8);
            if (payload.length != declared) return null;
            if (!sha256Hex(payload).equals(parts[1].trim())) return null;
            return payloadText;
        } catch (Exception e) {
            return null;
        }
    }

    private void deletePendingSaveFile() {
        try { pendingSaveFile().delete(); } catch (Exception ignored) { }
        try { pendingSaveTmpFile().delete(); } catch (Exception ignored) { }
    }

    @Override public boolean onKeyDown(int code, KeyEvent e) {
        if (code == KeyEvent.KEYCODE_BACK && Build.VERSION.SDK_INT < 33) {
            handleBack();
            return true;
        }
        return super.onKeyDown(code, e);
    }

    @Override protected void onSaveInstanceState(Bundle b) {
        super.onSaveInstanceState(b);
        if (web != null) web.saveState(b);
    }

    @Override protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onDestroy() {
        closeFileCb(null);
        pendingSaveText = null;
        backPending = false;
        uiHandler.removeCallbacksAndMessages(null);
        if (isFinishing()) deletePendingSaveFile();
        if (backCb != null && Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCb);
            backCb = null;
        }
        for (HttpURLConnection conn : active.values()) {
            try { conn.disconnect(); } catch (Exception ignored) { }
        }
        active.clear();
        if (executor != null) { executor.shutdownNow(); executor = null; }
        if (web != null) {
            ViewGroup parent = (ViewGroup) web.getParent();
            if (parent != null) parent.removeView(web);
            web.stopLoading();
            web.removeJavascriptInterface("ChatForgeNative");
            web.setWebChromeClient(null);
            web.setWebViewClient(null);
            web.clearHistory();
            web.loadUrl("about:blank");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    /* ---------------- Native streaming bridge ---------------- */

    /* Outcome is explicit so the page can tell the truth:
       "ok" | "cancelled" | "failed" | "too-large". */
    private void notifySaved(String outcome) {
        if (web != null) {
            web.evaluateJavascript(
                    "window.__chatforgeSaved && window.__chatforgeSaved("
                            + JSONObject.quote(outcome) + ")", null);
        }
    }

    private void emit(String id, String type, String text) {
        final String payload = Base64.encodeToString(
                (text == null ? "" : text).getBytes(StandardCharsets.UTF_8),
                Base64.NO_WRAP);
        final String js = "window.__chatforgeNative && window.__chatforgeNative("
                + JSONObject.quote(id) + "," + JSONObject.quote(type) + ","
                + JSONObject.quote(payload) + ")";
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (web != null) web.evaluateJavascript(js, null);
            }
        });
    }

    /* Same rule as core.js, on literal addresses only: never resolve a
       hostname here (DNS answers can rebind), and ".local"/link-local
       are not trusted for plain HTTP. Use the LAN IP for Ollama. */
    private static boolean isPrivateHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase().replaceAll("^\\[|\\]$", "");
        if (h.equals("localhost") || h.equals("::1") || h.equals("::")) return true;
        if (h.contains(":")) {
            if (!h.matches("[0-9a-f:.]+")) return false;
            try {
                byte[] a = InetAddress.getByName(h).getAddress();
                if (a.length == 16) {
                    if ((a[0] & 0xfe) == (byte) 0xfc) return true; /* fc00::/7 */
                    boolean mapped = true;
                    for (int i = 0; i < 10; i++) if (a[i] != 0) mapped = false;
                    if (mapped && a[10] == (byte) 0xff && a[11] == (byte) 0xff)
                        return isPrivateIpv4(a[12] & 255, a[13] & 255);
                    boolean loop = a[15] == 1;
                    for (int i = 0; i < 15; i++) if (a[i] != 0) loop = false;
                    return loop;
                }
                return false;
            } catch (Exception e) {
                return false;
            }
        }
        String[] parts = h.split("\\.");
        if (parts.length != 4) return false;
        int[] o = new int[4];
        try {
            for (int i = 0; i < 4; i++) {
                if (!parts[i].matches("\\d{1,3}")) return false;
                o[i] = Integer.parseInt(parts[i]);
                if (o[i] > 255) return false;
            }
        } catch (Exception e) {
            return false;
        }
        if (o[0] == 0) return o[1] == 0 && o[2] == 0 && o[3] == 0;
        return isPrivateIpv4(o[0], o[1]);
    }

    private static boolean isPrivateIpv4(int a, int b) {
        return a == 127 || a == 10 || (a == 172 && b >= 16 && b <= 31)
                || (a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127);
    }

    /* Error text crossing the bridge must never carry a key. */
    private static String redact(String text) {
        if (text == null) return "";
        return text
                .replaceAll("(?i)(Bearer\\s+)[A-Za-z0-9._~+/=-]+", "$1[key]")
                .replaceAll("\\b(?:sk-ant-|sk-|AIza|ghp_|gho_|xai-)[A-Za-z0-9_-]{8,}", "[key]")
                .replaceAll("(?i)((?:x-api-key|x-goog-api-key|api[_-]?key|access[_-]?token|authorization)[\"']?\\s*[:=]\\s*[\"']?)[^\\s\"',}]+", "$1[key]")
                .replaceAll("(?i)([?&](?:key|api_key|access_token|token)=)[^&#\\s]+", "$1[key]");
    }

    public class NativeBridge {
        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(new Runnable() {
                @Override public void run() { finish(); }
            });
        }
        @JavascriptInterface
        public void start(final String id, final String method, final String urlText,
                          final String headersJson, final String body) {
            if (executor == null) { emit(id, "error", "App is closing."); return; }
            executor.execute(new Runnable() {
                @Override public void run() {
                    runRequest(id, method, urlText, headersJson, body);
                }
            });
        }

        /* Export save through the system document picker: Android
           WebView cannot download blob: URLs, so a page-side
           a[download] would silently save nothing. The real outcome
           (saved / cancelled / write failed) is reported back through
           window.__chatforgeSaved; oversize is refused, never
           silently truncated into a corrupt backup. */
        @JavascriptInterface
        public void saveText(final String name, final String mime,
                             final String text) {
            if (text == null || text.length() > 30000000) {
                runOnUiThread(new Runnable() {
                    @Override public void run() { notifySaved("too-large"); }
                });
                return;
            }
            String safeMime = ("application/json".equals(mime)
                    || "text/markdown".equals(mime)) ? mime : "text/plain";
            String safeName = name == null ? ""
                    : name.replaceAll("[^A-Za-z0-9._-]", "-");
            if (safeName.isEmpty() || safeName.startsWith("."))
                safeName = "chatforge-export.txt";
            if (safeName.length() > 80)
                safeName = safeName.substring(0, 80);
            final String title = safeName;
            final String type = safeMime;
            pendingSaveText = text;
            /* Persist synchronously (this bridge call is not on the UI
               thread) and atomically before the picker opens, so
               recreation during the picker can neither lose the
               export nor read a half-written file as complete. If the
               write fails, the in-memory copy still serves this
               attempt and a recreation honestly reports "failed". */
            writePendingSaveFile(text);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(type);
                    intent.putExtra(Intent.EXTRA_TITLE, title);
                    try {
                        startActivityForResult(intent, REQ_SAVE);
                    } catch (Exception e) {
                        pendingSaveText = null;
                        deletePendingSaveFile();
                        notifySaved("failed");
                    }
                }
            });
        }

        @JavascriptInterface
        public void cancel(String id) {
            if (id == null) return;
            long now = System.currentTimeMillis();
            cancelledIds.put(id, now);
            for (Map.Entry<String, Long> e : cancelledIds.entrySet())
                if (now - e.getValue() > 600000L) cancelledIds.remove(e.getKey());
            HttpURLConnection conn = active.remove(id);
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) { }
            }
        }
    }

    private void runRequest(String id, String method, String urlText,
                            String headersJson, String body) {
        HttpURLConnection conn = null;
        StringBuilder batch = new StringBuilder();
        try {
            if (cancelledIds.containsKey(id)) { emit(id, "error", "Stopped."); return; }
            URL url = new URL(urlText);
            String protocol = url.getProtocol();
            if (!protocol.equals("https")
                    && !(protocol.equals("http") && isPrivateHost(url.getHost()))) {
                emit(id, "error",
                        "Plain HTTP is allowed only for localhost or your home network. Use HTTPS.");
                return;
            }
            conn = (HttpURLConnection) url.openConnection();
            active.put(id, conn);
            if (cancelledIds.containsKey(id)) { emit(id, "error", "Stopped."); return; }
            conn.setRequestMethod(method == null || method.isEmpty() ? "POST" : method);
            conn.setConnectTimeout(30000);
            conn.setReadTimeout(300000);
            conn.setInstanceFollowRedirects(false);
            JSONObject headers = new JSONObject(
                    headersJson == null || headersJson.isEmpty() ? "{}" : headersJson);
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                conn.setRequestProperty(key, headers.optString(key));
            }
            if (body != null && !body.isEmpty()) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
            }
            if (cancelledIds.containsKey(id)) { emit(id, "error", "Stopped."); return; }
            int status = conn.getResponseCode();
            emit(id, "status", String.valueOf(status));
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (in != null) {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(in, StandardCharsets.UTF_8))) {
                    String line;
                    long lastEmit = System.currentTimeMillis();
                    while ((line = reader.readLine()) != null) {
                        if (cancelledIds.containsKey(id)) {
                            emit(id, "error", "Stopped.");
                            return;
                        }
                        /* Batch bridge emits: one evaluateJavascript per
                           line floods the UI thread on fast streams. */
                        batch.append(line).append("\n");
                        long now = System.currentTimeMillis();
                        if (batch.length() >= 16384 || now - lastEmit >= 50) {
                            emit(id, "chunk", batch.toString());
                            batch.setLength(0);
                            lastEmit = now;
                        }
                    }
                }
            }
            if (batch.length() > 0) emit(id, "chunk", batch.toString());
            if (cancelledIds.containsKey(id)) { emit(id, "error", "Stopped."); return; }
            emit(id, "done", "");
        } catch (Exception e) {
            if (batch.length() > 0) emit(id, "chunk", batch.toString());
            if (cancelledIds.containsKey(id)) {
                emit(id, "error", "Stopped.");
            } else {
                String message = e.getMessage();
                emit(id, "error", redact(message == null
                        ? e.getClass().getSimpleName() : message));
            }
        } finally {
            active.remove(id);
            cancelledIds.remove(id);
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) { }
            }
        }
    }
}
