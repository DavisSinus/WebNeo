package io.sinus.webneo.shell;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StrictMode;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.Toast;

import io.sinus.webneo.MainActivity;
import io.sinus.webneo.crypto.SecretVault;
import io.sinus.webneo.fs.KvStore;
import io.sinus.webneo.fs.ProjectStore;
import io.sinus.webneo.fs.StorageRoots;
import io.sinus.webneo.fs.WorkspaceFs;
import io.sinus.webneo.net.PortForwardManager;
import io.sinus.webneo.perm.PermissionManager;
import io.sinus.webneo.proc.ProcessManager;
import io.sinus.webneo.service.HostService;
import io.sinus.webneo.term.TerminalManager;
import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Native host shell facade. Owns every native capability (file system, project store, process
 * runtime, terminal, port forwarding, permissions, lifecycle, secret vault) and exposes them to
 * the WebView IDE through one uniform JSON bridge:
 *
 *   JS → native:  WebNeoHost.init(token) / invoke(token, method, params, callbackId) / callSync(token, method, params)
 *   native → JS:  window.__webneoBridgeReply(callbackId, ok, json)   (invoke replies)
 *                 window.__webneoHostEmit(jsonString)                 (events: term.data, proc.exit, lifecycle, perm.result ...)
 */
public final class WebNeoShell {
    public interface JsBridge { void evalJs(String js); }

    private static final String[] SYNC_METHODS = new String[]{
            "settings.load", "settings.save", "system.info", "capabilities", "lifecycle.state", "store.get", "crypto.fingerprint", "crypto.seal"
    };

    private final Activity activity;
    private final File filesDir;
    private final File workspaceDir;
    private final File settingsFile;
    private final File settingsBackupFile;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicInteger threads = new AtomicInteger(1);
    private final ExecutorService pool = Executors.newFixedThreadPool(4, new ThreadFactory() {
        @Override public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "webneo-host-" + threads.getAndIncrement());
            t.setDaemon(true);
            return t;
        }
    });

    public final WorkspaceFs fs;
    public final ProjectStore projects;
    public final KvStore kv;
    public final SecretVault vault;
    public final ProcessManager proc;
    public final TerminalManager term;
    public final PortForwardManager ports;
    public final PermissionManager permissions;

    private volatile JsBridge js;
    private volatile String token = "";
    private volatile boolean authorized = false;
    private volatile boolean destroyed = false;
    private volatile String lastLifecycle = "created";
    private volatile boolean keepAlive = false;
    private volatile String lastSavedName = null;

    public WebNeoShell(Activity activity) {
        this.activity = activity;
        this.filesDir = activity.getFilesDir();
        this.workspaceDir = new File(filesDir, "workspace");
        if (!workspaceDir.exists()) //noinspection ResultOfMethodCallIgnored
            workspaceDir.mkdirs();
        this.settingsFile = new File(filesDir, "settings.json");
        this.settingsBackupFile = new File(filesDir, "settings.json.bak");
        this.fs = new WorkspaceFs(workspaceDir);
        // Project data lives in <storage root>/WebNeo/Projects/<project folder> — shared storage
        // (/sdcard/WebNeo) when accessible, app-specific fallback otherwise. See StorageRoots.
        File projectsDir = StorageRoots.activeProjectsDir(activity);
        this.projects = new ProjectStore(projectsDir);
        try {
            // ONE-TIME import of the legacy internal store (filesDir/store/projects/<id>, old layout).
            // The marker lives in SharedPreferences so later launches never import again; the old folder
            // is deleted once everything was imported, so it cannot be re-copied as duplicates either.
            android.content.SharedPreferences sp = activity.getSharedPreferences("webneo", android.content.Context.MODE_PRIVATE);
            if (!sp.getBoolean("legacy_projects_imported", false)) {
                File legacyDir = new File(filesDir, "store/projects");
                JSONObject rep = projects.importLegacyReport(legacyDir);
                int failed = Json.integer(rep, "failed", 0);
                sp.edit().putBoolean("legacy_projects_imported", true).apply();
                if (failed == 0) {
                    try { Json.deleteRecursive(legacyDir); } catch (Throwable ignored) { }
                }
            }
        } catch (Throwable ignored) { }
        try {
            // old builds could leave several identical copies of the same project (re-seeding / re-migrating);
            // park the extras under Projects/.trash (hidden, recoverable) and keep the earliest one
            projects.quarantineDuplicates();
        } catch (Throwable ignored) { }
        this.kv = new KvStore(new File(filesDir, "store"));
        this.vault = new SecretVault();
        this.proc = new ProcessManager(workspaceDir);
        this.term = new TerminalManager(workspaceDir);
        this.ports = new PortForwardManager();
        this.permissions = new PermissionManager(activity);

        this.proc.setListener(new ProcessManager.Listener() {
            @Override public void onProcOutput(String id, String stream, String data) {
                JSONObject p = new JSONObject();
                try { p.put("id", id); p.put("stream", stream); p.put("data", data); } catch (Exception ignored) { }
                emitEvent("proc.output", p);
            }
            @Override public void onProcExit(String id, int exitCode) {
                JSONObject p = new JSONObject();
                try { p.put("id", id); p.put("exitCode", exitCode); } catch (Exception ignored) { }
                emitEvent("proc.exit", p);
            }
        });
        this.term.setListener(new TerminalManager.Listener() {
            @Override public void onTermData(String id, String data) {
                JSONObject p = new JSONObject();
                try { p.put("id", id); p.put("data", data); } catch (Exception ignored) { }
                emitEvent("term.data", p);
            }
            @Override public void onTermExit(String id, int exitCode) {
                JSONObject p = new JSONObject();
                try { p.put("id", id); p.put("exitCode", exitCode); } catch (Exception ignored) { }
                emitEvent("term.exit", p);
            }
        });
        this.permissions.setListener(new PermissionManager.Listener() {
            @Override public void onPermissionResult(String name, boolean granted) {
                JSONObject p = new JSONObject();
                try { p.put("name", name); p.put("granted", granted); } catch (Exception ignored) { }
                emitEvent("perm.result", p);
            }
        });
    }

    public void setJsBridge(JsBridge bridge) { this.js = bridge; }

    public void setToken(String token) { this.token = token == null ? "" : token; }

    public File workspaceDir() { return workspaceDir; }

    /**
     * Re-check where projects should live (called from Activity.onResume). When shared-storage access
     * has just been granted, the project store moves from the app fallback to /sdcard/WebNeo/Projects.
     */
    public void refreshStorage() {
        try {
            File target = StorageRoots.activeProjectsDir(activity);
            if (!target.equals(projects.dir())) {
                if (projects.relocate(target)) {
                    try { projects.quarantineDuplicates(); } catch (Throwable ignored) { }
                    emitEvent("storage.relocated", storageInfo());
                }
            }
        } catch (Throwable ignored) { }
    }

    private JSONObject storageInfo() {
        JSONObject o = new JSONObject();
        try {
            o.put("projectsRoot", projects.dir().getAbsolutePath());
            o.put("shared", StorageRoots.sharedWritable(activity));
            o.put("needsAccess", StorageRoots.needsSharedAccess(activity));
        } catch (Exception ignored) { }
        return o;
    }

    // ------------------------------------------------------------------ handshake

    private boolean tokenMatches(String t) {
        if (t == null) return false;
        byte[] a = token.getBytes(StandardCharsets.UTF_8);
        byte[] b = t.getBytes(StandardCharsets.UTF_8);
        if (a.length == 0 || a.length != b.length) return false;
        int diff = 0;
        for (int i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
        return diff == 0;
    }

    /** Bridge handshake: only a caller presenting the per-launch fragment token may use the host. */
    public String handshake(String t) {
        if (tokenMatches(t)) {
            authorized = true;
            return "ok";
        }
        return "bad-token";
    }

    public boolean isAuthorized() { return authorized; }

    // ------------------------------------------------------------------ bridge entry points

    public void invokeAsync(final String token, final String method, final String paramsJson, final String callbackId) {
        // Per-call token check: an injected @JavascriptInterface is visible inside sandboxed
        // preview / plugin iframes too, and they must not inherit the top page's authorization.
        if (!tokenMatches(token)) {
            replyError(callbackId, "EAUTH", "尚未完成宿主握手或令牌无效");
            return;
        }
        if (method == null || method.length() > 128) {
            replyError(callbackId, "EARG", "非法方法名");
            return;
        }
        pool.submit(new Runnable() {
            @Override public void run() {
                try {
                    JSONObject params = parseParams(paramsJson);
                    Object result = dispatch(method, params);
                    reply(callbackId, Json.okEnvelope(result));
                } catch (Json.HostError e) {
                    replyError(callbackId, e.code, e.getMessage());
                } catch (Throwable t) {
                    replyError(callbackId, "EINTERNAL", String.valueOf(t.getMessage()));
                }
            }
        });
    }

    public String callSync(String token, String method, String paramsJson) {
        if (!tokenMatches(token)) return Json.errEnvelope("EAUTH", "尚未完成宿主握手或令牌无效").toString();
        if (method == null || !isSyncMethod(method)) {
            return Json.errEnvelope("ENOTSYNC", "该方法不支持同步调用：" + method).toString();
        }
        try {
            JSONObject params = parseParams(paramsJson);
            Object result = dispatch(method, params);
            return Json.okEnvelope(result).toString();
        } catch (Json.HostError e) {
            return Json.errEnvelope(e.code, e.getMessage()).toString();
        } catch (Throwable t) {
            return Json.errEnvelope("EINTERNAL", String.valueOf(t.getMessage())).toString();
        }
    }

    private static boolean isSyncMethod(String method) {
        for (String m : SYNC_METHODS) if (m.equals(method)) return true;
        return false;
    }

    private JSONObject parseParams(String paramsJson) {
        if (paramsJson == null || paramsJson.trim().isEmpty() || "null".equals(paramsJson)) return new JSONObject();
        try { return new JSONObject(paramsJson); }
        catch (Exception e) { throw Json.error("EARG", "参数不是合法的 JSON"); }
    }

    private void reply(final String callbackId, JSONObject envelope) {
        if (callbackId == null) return;
        final String js = "window.__webneoBridgeReply && window.__webneoBridgeReply("
                + JSONObject.quote(callbackId) + "," + envelope.optBoolean("ok") + ","
                + JSONObject.quote(envelope.toString()) + ")";
        evalOnMain(js);
    }

    private void replyError(String callbackId, String code, String message) {
        reply(callbackId, Json.errEnvelope(code, message));
    }

    /** Native → web event, wrapped for the shared queue dispatcher in index.html. */
    public void emitEvent(String type, JSONObject payload) {
        if (payload == null) payload = new JSONObject();
        try {
            payload.put("type", type);
            payload.put("ts", System.currentTimeMillis());
        } catch (Exception ignored) { }
        final String js = "window.__webneoHostEmit && window.__webneoHostEmit(" + JSONObject.quote(payload.toString()) + ")";
        evalOnMain(js);
    }

    private void evalOnMain(final String js) {
        main.post(new Runnable() {
            @Override public void run() {
                JsBridge b = js_();
                if (b != null && !destroyed) {
                    try { b.evalJs(js); } catch (Throwable ignored) { }
                }
            }
        });
    }

    private JsBridge js_() { return js; }

    // ------------------------------------------------------------------ dispatch

    private static boolean isValidSettingsJson(String raw) {
        if (raw == null) return false;
        String t = raw.trim();
        if (!t.startsWith("{") || !t.endsWith("}")) return false;
        try { new JSONObject(t); return true; } catch (Throwable e) { return false; }
    }

    private Object dispatch(String method, JSONObject p) throws Exception {
        if ("system.info".equals(method)) return info();
        if ("capabilities".equals(method)) return capabilities();
        if ("system.setTheme".equals(method)) {
            final boolean dark = "dark".equalsIgnoreCase(Json.str(p, "theme", "light"));
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (activity instanceof MainActivity) ((MainActivity) activity).applyBars(dark);
                }
            });
            return new JSONObject().put("dark", dark);
        }
        if ("ui.toast".equals(method)) {
            toast(Json.str(p, "message", ""));
            return new JSONObject().put("shown", true);
        }
        if ("clipboard.read".equals(method)) {
            final String[] holder = new String[]{""};
            final CountDownLatch latch = new CountDownLatch(1);
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null && cm.hasPrimaryClip()) {
                            ClipData clip = cm.getPrimaryClip();
                            if (clip != null && clip.getItemCount() > 0) {
                                CharSequence cs = clip.getItemAt(0).coerceToText(activity);
                                holder[0] = cs == null ? "" : cs.toString();
                            }
                        }
                    } catch (Throwable ignored) { }
                    latch.countDown();
                }
            });
            try { latch.await(1500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
            return new JSONObject().put("text", holder[0] == null ? "" : holder[0]);
        }
        if ("clipboard.write".equals(method)) {
            final String text = Json.str(p, "text", "");
            final boolean[] ok = new boolean[]{false};
            final CountDownLatch latch = new CountDownLatch(1);
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) {
                            cm.setPrimaryClip(ClipData.newPlainText("WebNeo", text));
                            ok[0] = true;
                        }
                    } catch (Throwable ignored) { }
                    latch.countDown();
                }
            });
            try { latch.await(1500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
            if (!ok[0]) throw Json.error("ECLIPBOARD", "写入系统剪贴板失败");
            return new JSONObject().put("ok", true);
        }

        // ---------------- settings (plain JSON file) ----------------
        if ("settings.load".equals(method)) {
            String raw = settingsFile.isFile() ? Json.readText(settingsFile, 2 * 1024 * 1024) : "";
            if (isValidSettingsJson(raw)) return raw;
            // Main file missing/truncated (e.g. process killed mid-write in an older build): fall back to .bak
            String bak = settingsBackupFile.isFile() ? Json.readText(settingsBackupFile, 2 * 1024 * 1024) : "";
            if (isValidSettingsJson(bak)) return bak;
            return JSONObject.NULL;
        }
        if ("settings.save".equals(method)) {
            String json = Json.str(p, "json", "");
            if (json.isEmpty()) throw Json.error("EARG", "缺少 json");
            if (json.length() > 2 * 1024 * 1024) throw Json.error("ETOOBIG", "设置数据过大");
            Json.writeText(settingsFile, json);
            try { Json.writeText(settingsBackupFile, json); } catch (Throwable ignored) { }
            return new JSONObject().put("saved", true).put("bytes", json.getBytes(StandardCharsets.UTF_8).length);
        }

        // ---------------- storage (projects + kv/plugins) ----------------
        if (method.startsWith("store.")) {
            String store = Json.str(p, "store", "");
            if ("store.getAll".equals(method)) {
                if ("projects".equals(store)) return projects.getAll();
                return kv.getAll(store);
            }
            if ("store.get".equals(method)) {
                String key = Json.str(p, "key", "");
                if ("projects".equals(store)) {
                    JSONObject prj = projects.get(key);
                    return prj == null ? JSONObject.NULL : prj;
                }
                JSONObject rec = kv.get(store, key);
                return rec == null ? JSONObject.NULL : rec;
            }
            if ("store.put".equals(method)) {
                JSONObject value = p.optJSONObject("value");
                if (value == null) throw Json.error("EARG", "缺少 value");
                if ("projects".equals(store)) return projects.put(value);
                return kv.put(store, value);
            }
            if ("store.delete".equals(method)) {
                String key = Json.str(p, "key", "");
                if ("projects".equals(store)) projects.delete(key);
                else kv.delete(store, key);
                return new JSONObject().put("deleted", true);
            }
            if ("store.clear".equals(method)) {
                if ("projects".equals(store)) projects.clear();
                else kv.clear(store);
                return new JSONObject().put("cleared", true);
            }
            throw Json.error("ENOTSUP", "未知的存储方法：" + method);
        }

        // ---------------- file system (sandboxed workspace) ----------------
        if (method.startsWith("fs.")) {
            String op = method.substring(3);
            if ("list".equals(op)) return fs.list(p);
            if ("stat".equals(op)) return fs.stat(p);
            if ("exists".equals(op)) return fs.exists(p);
            if ("readText".equals(op)) return fs.readText(p);
            if ("writeText".equals(op)) return fs.writeText(p);
            if ("readBase64".equals(op)) return fs.readBase64(p);
            if ("writeBase64".equals(op)) return fs.writeBase64(p);
            if ("mkdir".equals(op)) return fs.mkdir(p);
            if ("rename".equals(op)) return fs.rename(p);
            if ("copy".equals(op)) return fs.copy(p);
            if ("remove".equals(op)) return fs.remove(p);
            if ("tree".equals(op)) return fs.tree(p);
            if ("usage".equals(op)) return fs.usage();
            throw Json.error("ENOTSUP", "未知的文件方法：" + method);
        }

        // ---------------- process runtime ----------------
        if (method.startsWith("proc.")) {
            String op = method.substring(5);
            if ("exec".equals(op)) return proc.exec(p);
            if ("spawn".equals(op)) return proc.spawn(p);
            if ("list".equals(op)) return proc.list();
            if ("get".equals(op)) return proc.get(Json.str(p, "id", ""));
            if ("kill".equals(op)) return proc.kill(Json.str(p, "id", ""));
            throw Json.error("ENOTSUP", "未知的进程方法：" + method);
        }

        // ---------------- terminal ----------------
        if (method.startsWith("term.")) {
            String op = method.substring(5);
            if ("create".equals(op)) return term.create(p);
            if ("write".equals(op)) return term.write(p);
            if ("resize".equals(op)) return term.resize(p);
            if ("kill".equals(op)) return term.kill(p);
            if ("list".equals(op)) return term.list();
            throw Json.error("ENOTSUP", "未知的终端方法：" + method);
        }

        // ---------------- port forwarding ----------------
        if (method.startsWith("port.")) {
            String op = method.substring(5);
            if ("forward".equals(op)) return ports.forward(p);
            if ("list".equals(op)) return ports.list();
            if ("remove".equals(op)) return ports.remove(Json.str(p, "id", ""));
            throw Json.error("ENOTSUP", "未知的端口方法：" + method);
        }

        // ---------------- storage (where projects live) ----------------
        if ("storage.info".equals(method)) return storageInfo();

        // ---------------- permissions ----------------
        if (method.startsWith("perm.")) {
            String op = method.substring(5);
            if ("status".equals(op)) return permissions.status();
            if ("request".equals(op)) return permissions.requestBlocking(Json.str(p, "name", ""));
            if ("openSettings".equals(op)) return permissions.openSettings(Json.str(p, "kind", "app"));
            throw Json.error("ENOTSUP", "未知的权限方法：" + method);
        }

        // ---------------- lifecycle ----------------
        if ("lifecycle.state".equals(method)) {
            return new JSONObject().put("state", lastLifecycle).put("keepAlive", keepAlive);
        }
        if ("lifecycle.keepAlive".equals(method)) {
            boolean enabled = Json.bool(p, "enabled", false);
            keepAlive = enabled;
            if (enabled) {
                String title = Json.str(p, "title", "WebNeo 宿主运行中");
                if (!permissions.notificationsGranted()) {
                    // notification permission is optional: FGS still starts, notification just stays silent
                }
                HostService.start(activity, title);
            } else {
                HostService.stop(activity);
            }
            return new JSONObject().put("enabled", enabled);
        }

        // ---------------- secret vault (Android Keystore) ----------------
        if (method.startsWith("crypto.")) {
            String op = method.substring(7);
            if ("available".equals(op)) return new JSONObject().put("available", vault.available()).put("vault", SecretVault.vaultId());
            if ("seal".equals(op)) {
                String plain = Json.str(p, "plain", "");
                if (plain.length() > 8192) throw Json.error("ETOOBIG", "密钥过长");
                return vault.seal(plain);
            }
            if ("open".equals(op)) {
                String iv = Json.str(p, "iv", "");
                String ct = Json.str(p, "ct", "");
                return vault.open(iv, ct);
            }
            if ("fingerprint".equals(op)) return vault.fingerprint(Json.str(p, "plain", ""));
            throw Json.error("ENOTSUP", "未知的加密方法：" + method);
        }

        // ---------------- network (Neo Assistant visit_url / http_* tools) ----------------
        if ("net.request".equals(method)) return httpRequest(p);

        // ---------------- app / file / intent ----------------
        if ("file.saveDownload".equals(method)) return saveDownload(p);
        if ("app.installApk".equals(method)) { launchInstaller(Json.str(p, "name", "")); return new JSONObject().put("started", true); }
        if ("intent.open".equals(method)) {
            String uri = Json.str(p, "uri", "").trim();
            if (uri.isEmpty()) throw Json.error("EARG", "缺少 uri");
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(intent);
            } catch (Exception e) {
                throw Json.error("EINTENT", "无法打开：" + e.getMessage());
            }
            return new JSONObject().put("opened", true);
        }

        throw Json.error("ENOTSUP", "未实现的宿主方法：" + method);
    }

    // ------------------------------------------------------------------ network

    private static boolean isBinaryContentType(String ct) {
        String c = ct == null ? "" : ct.toLowerCase(Locale.ROOT);
        return c.startsWith("image/") || c.startsWith("audio/") || c.startsWith("video/") || c.startsWith("font/")
                || c.contains("application/octet-stream") || c.contains("application/pdf") || c.contains("application/zip")
                || c.contains("application/gzip") || c.contains("application/x-rar")
                || c.contains("application/java-archive") || c.contains("application/wasm");
    }

    /** Native HTTP request used by Neo Assistant network tools (no browser CORS restrictions). */
    private Object httpRequest(JSONObject p) throws Exception {
        String rawUrl = Json.str(p, "url", "").trim();
        if (rawUrl.isEmpty()) throw Json.error("EARG", "缺少 url");
        URL url;
        try { url = new URL(rawUrl); }
        catch (Exception e) { throw Json.error("EARG", "URL 不合法"); }
        String proto = url.getProtocol() == null ? "" : url.getProtocol().toLowerCase(Locale.ROOT);
        if (!"http".equals(proto) && !"https".equals(proto)) throw Json.error("EARG", "只支持 http/https URL");
        String method = Json.str(p, "method", "GET").toUpperCase(Locale.ROOT);
        if (!"GET".equals(method) && !"POST".equals(method) && !"PUT".equals(method) && !"DELETE".equals(method)) {
            throw Json.error("EARG", "不支持的方法：" + method);
        }
        int timeoutMs = Math.max(3000, Math.min(60000, p.optInt("timeoutMs", 30000)));
        int maxBytes = Math.max(1024, Math.min(1024 * 1024, p.optInt("maxBytes", 512 * 1024)));
        String body = Json.str(p, "body", "");
        long t0 = System.currentTimeMillis();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "WebNeo/4.0 NeoAssistant");
            conn.setRequestProperty("Accept", "*/*");
            JSONObject inHeaders = p.optJSONObject("headers");
            boolean hasContentType = false;
            if (inHeaders != null) {
                Iterator<String> it = inHeaders.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    if (k == null) continue;
                    String key = k.trim();
                    if (key.isEmpty() || "host".equalsIgnoreCase(key) || "content-length".equalsIgnoreCase(key) || "connection".equalsIgnoreCase(key)) continue;
                    String v = inHeaders.optString(k, "");
                    if (v == null) continue;
                    conn.setRequestProperty(key, v);
                    if ("content-type".equalsIgnoreCase(key)) hasContentType = true;
                }
            }
            if (!"GET".equals(method) && body != null && !body.isEmpty()) {
                if (!hasContentType) {
                    String trimmed = body.trim();
                    conn.setRequestProperty("Content-Type",
                            (trimmed.startsWith("{") || trimmed.startsWith("[")) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8");
                }
                byte[] outBytes = body.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(outBytes.length);
                OutputStream os = conn.getOutputStream();
                try { os.write(outBytes); os.flush(); } finally { os.close(); }
            } else if ("POST".equals(method) || "PUT".equals(method)) {
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(0);
            }
            int status = conn.getResponseCode();
            String finalUrl = conn.getURL() == null ? rawUrl : conn.getURL().toString();
            String contentType = conn.getContentType() == null ? "" : conn.getContentType();
            JSONObject outHeaders = new JSONObject();
            Map<String, List<String>> headerFields = conn.getHeaderFields();
            if (headerFields != null) {
                for (Map.Entry<String, List<String>> e : headerFields.entrySet()) {
                    if (e.getKey() == null) continue;
                    List<String> vals = e.getValue();
                    if (vals == null || vals.isEmpty()) continue;
                    StringBuilder sb = new StringBuilder();
                    for (int i = 0; i < vals.size(); i++) {
                        if (i > 0) sb.append(", ");
                        sb.append(vals.get(i));
                    }
                    outHeaders.put(e.getKey(), sb.toString());
                }
            }
            boolean binary = isBinaryContentType(contentType);
            boolean truncated = false;
            long bytesRead = 0;
            String respBody = "";
            if (binary) {
                String cl = conn.getHeaderField("Content-Length");
                try { bytesRead = cl == null ? 0 : Long.parseLong(cl.trim()); } catch (Exception ignored) { }
            } else {
                InputStream is = null;
                try { is = status >= 400 ? conn.getErrorStream() : conn.getInputStream(); }
                catch (Exception e) { is = conn.getErrorStream(); }
                if (is != null) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        bytesRead += n;
                        int space = maxBytes - baos.size();
                        if (space > 0) baos.write(buf, 0, Math.min(n, space));
                        if (baos.size() >= maxBytes) { truncated = true; break; }
                    }
                    try { is.close(); } catch (Exception ignored) { }
                    respBody = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                }
            }
            JSONObject out = new JSONObject();
            out.put("url", finalUrl);
            out.put("status", status);
            out.put("ok", status >= 200 && status < 400);
            out.put("headers", outHeaders);
            out.put("contentType", contentType);
            out.put("body", respBody);
            out.put("truncated", truncated);
            out.put("binary", binary);
            out.put("bytes", bytesRead);
            out.put("elapsedMs", System.currentTimeMillis() - t0);
            return out;
        } catch (Json.HostError he) {
            throw he;
        } catch (Exception e) {
            String msg = e.getMessage();
            if (msg == null || msg.isEmpty()) msg = e.getClass().getSimpleName();
            throw Json.error("ENET", "网络请求失败：" + msg);
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Throwable ignored) { } }
        }
    }

    // ------------------------------------------------------------------ info

    private JSONObject info() {
        JSONObject o = new JSONObject();
        try {
            String versionName = "Beta 4";
            int versionCode = 0;
            try {
                android.content.pm.PackageInfo pi = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
                versionName = pi.versionName == null ? versionName : pi.versionName;
                versionCode = Build.VERSION.SDK_INT >= 28 ? (int) pi.getLongVersionCode() : pi.versionCode;
            } catch (Exception ignored) { }
            String abi = "";
            if (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0) abi = Build.SUPPORTED_ABIS[0];
            o.put("shell", "native");
            o.put("platform", "android");
            o.put("shellVersion", "Beta 4-native");
            o.put("versionName", versionName);
            o.put("versionCode", versionCode);
            o.put("packageName", activity.getPackageName());
            o.put("sdkInt", Build.VERSION.SDK_INT);
            o.put("release", Build.VERSION.RELEASE);
            o.put("model", Build.MODEL);
            o.put("manufacturer", Build.MANUFACTURER);
            o.put("abi", abi);
            o.put("workspace", workspaceDir.getAbsolutePath());
            o.put("projectsRoot", projects.dir().getAbsolutePath());
            o.put("storageShared", StorageRoots.sharedWritable(activity));
            o.put("filesDir", filesDir.getAbsolutePath());
            o.put("settingsFile", settingsFile.getAbsolutePath());
            o.put("pty", false);
        } catch (Exception ignored) { }
        return o;
    }

    private JSONObject capabilities() {
        JSONArray methods = new JSONArray();
        String[] list = new String[]{
                "system.info", "system.setTheme", "ui.toast", "capabilities",
                "settings.load", "settings.save",
                "store.getAll", "store.get", "store.put", "store.delete", "store.clear",
                "fs.list", "fs.stat", "fs.exists", "fs.readText", "fs.writeText", "fs.readBase64", "fs.writeBase64",
                "fs.mkdir", "fs.rename", "fs.copy", "fs.remove", "fs.tree", "fs.usage",
                "proc.exec", "proc.spawn", "proc.list", "proc.get", "proc.kill",
                "term.create", "term.write", "term.resize", "term.kill", "term.list",
                "port.forward", "port.list", "port.remove",
                "perm.status", "perm.request", "perm.openSettings",
                "lifecycle.state", "lifecycle.keepAlive", "storage.info",
                "crypto.available", "crypto.seal", "crypto.open", "crypto.fingerprint",
                "file.saveDownload", "app.installApk", "intent.open", "net.request"
        };
        for (String m : list) methods.put(m);
        JSONObject features = new JSONObject();
        JSONObject o = new JSONObject();
        try {
            features.put("fs", true);
            features.put("storage", true);
            features.put("process", true);
            features.put("terminal", true);
            features.put("pty", false);
            features.put("portForward", true);
            features.put("permissions", true);
            features.put("lifecycle", true);
            features.put("keystore", true);
            features.put("foregroundService", true);
            o.put("native", true);
            o.put("shell", "WebNeo native host");
            o.put("bridgeVersion", 2);
            o.put("methods", methods);
            o.put("features", features);
        } catch (Exception ignored) { }
        return o;
    }

    // ------------------------------------------------------------------ lifecycle

    public void onLifecycle(final String state) {
        lastLifecycle = state;
        JSONObject p = new JSONObject();
        try { p.put("state", state); p.put("keepAlive", keepAlive); } catch (Exception ignored) { }
        emitEvent("lifecycle", p);
        if ("destroy".equals(state)) shutdown();
    }

    /** Tear down everything the host owns (called when the Activity is destroyed). */
    public void shutdown() {
        if (destroyed) return;
        destroyed = true;
        try { proc.killAll(); } catch (Throwable ignored) { }
        try { term.killAll(); } catch (Throwable ignored) { }
        try { ports.clear(); } catch (Throwable ignored) { }
        try { HostService.stop(activity); } catch (Throwable ignored) { }
        try { pool.shutdownNow(); } catch (Throwable ignored) { }
    }

    // ------------------------------------------------------------------ downloads / install / toast

    public void toast(final String msg) {
        if (msg == null || msg.isEmpty()) return;
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                try { Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show(); } catch (Throwable ignored) { }
            }
        });
    }

    private JSONObject saveDownload(JSONObject p) {
        String name = Json.str(p, "name", "webneo-file").trim();
        if (name.isEmpty()) name = "webneo-file";
        name = name.replace('/', '_').replace('\\', '_').replace(':', '_');
        if (name.length() > 120) name = name.substring(0, 120);
        String mime = Json.str(p, "mime", "application/octet-stream").trim();
        if (mime.isEmpty()) mime = "application/octet-stream";
        byte[] bytes;
        try { bytes = Base64.decode(Json.str(p, "base64", ""), Base64.DEFAULT); }
        catch (IllegalArgumentException e) { throw Json.error("EARG", "文件数据无效"); }
        if (bytes.length > 64 * 1024 * 1024) throw Json.error("ETOOBIG", "文件超过 64MB 上限");
        try {
            String location = writeDownload(name, mime, bytes);
            lastSavedName = name;
            JSONObject o = new JSONObject();
            o.put("name", name);
            o.put("location", location);
            o.put("bytes", bytes.length);
            return o;
        } catch (Exception e) {
            throw Json.error("EIO", "保存失败：" + e.getMessage());
        }
    }

    private void launchInstaller(String name) {
        final String target = (name == null || name.trim().isEmpty()) ? lastSavedName : name.trim();
        if (target == null || target.isEmpty()) throw Json.error("ENOENT", "还没有可安装的 APK");
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    Uri apkUri = findLatestDownload(target);
                    if (apkUri == null) {
                        File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                        File sub = dir == null ? null : new File(dir, "WebNeo");
                        File f = sub == null ? null : new File(sub, target);
                        if (f != null && f.exists()) {
                            StrictMode.setVmPolicy(new StrictMode.VmPolicy.Builder().build());
                            apkUri = Uri.fromFile(f);
                        }
                    }
                    if (apkUri == null) { toast("找不到安装包，请重新编译"); return; }
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(intent);
                } catch (Exception e) {
                    toast("无法启动安装：请在系统设置里允许「安装未知应用」");
                }
            }
        });
    }

    /**
     * Latest MediaStore row for Downloads/WebNeo/&lt;name&gt;. Same-name files leave multiple rows;
     * the old shell picked the first one and could install a stale build.
     */
    private Uri findLatestDownload(String name) {
        if (Build.VERSION.SDK_INT < 29) return null;
        String[] projection = new String[]{MediaStore.MediaColumns._ID};
        String relPath = Environment.DIRECTORY_DOWNLOADS + "/WebNeo";
        String[][] queries = new String[][]{
                {MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?", name, relPath + "%"},
                {MediaStore.MediaColumns.DISPLAY_NAME + "=?", name}
        };
        for (String[] q : queries) {
            Cursor cursor = null;
            try {
                String[] args = q.length > 2 ? new String[]{q[1], q[2]} : new String[]{q[1]};
                cursor = activity.getContentResolver().query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, q[0], args,
                        MediaStore.MediaColumns._ID + " DESC");
                if (cursor != null && cursor.moveToFirst()) {
                    return ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(0));
                }
            } catch (Exception ignored) {
            } finally {
                if (cursor != null) cursor.close();
            }
        }
        return null;
    }

    private String writeDownload(String name, String mime, byte[] bytes) throws IOException {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/WebNeo");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver resolver = activity.getContentResolver();
            // remove same-name rows first so the installer always resolves the newest build
            try {
                resolver.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                        new String[]{name, Environment.DIRECTORY_DOWNLOADS + "/WebNeo%"});
            } catch (Exception ignored) {
            }
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException("无法创建下载文件");
            OutputStream out = null;
            try {
                out = resolver.openOutputStream(uri);
                if (out == null) throw new IOException("无法写入下载文件");
                out.write(bytes);
                out.flush();
            } finally {
                if (out != null) try { out.close(); } catch (IOException ignored) { }
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return "下载/WebNeo/" + name;
        }
        File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = new File(filesDir, "Downloads");
        File sub = new File(dir, "WebNeo");
        if (!sub.exists() && !sub.mkdirs()) throw new IOException("无法创建目录");
        File target = new File(sub, name);
        FileOutputStream fos = new FileOutputStream(target);
        try {
            fos.write(bytes);
            fos.flush();
        } finally {
            try { fos.close(); } catch (IOException ignored) { }
        }
        return target.getAbsolutePath();
    }

    /** Used by MainActivity for wire-up checks only. */
    public static boolean looksLikeNativeWebView(WebView v) { return v != null; }
}