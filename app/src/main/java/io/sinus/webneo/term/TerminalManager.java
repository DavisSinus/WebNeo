package io.sinus.webneo.term;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Interactive terminal sessions for the native shell. Android has no public PTY API, so a
 * session is an interactive `/system/bin/sh -i` driven through pipes: output is streamed to
 * the web layer as `term.data` events and keystrokes go back through `term.write`.
 * Consequence: no job control / full-screen TUI (vim, top) — line-oriented commands, REPLs
 * and build scripts work fine. This limitation is surfaced as `pty: false`.
 */
public final class TerminalManager {
    private static final int MAX_SESSIONS = 8;
    private static final int MAX_WRITE_BYTES = 64 * 1024;
    private static final int MAX_EVENT_BYTES = 64 * 1024;
    private static final String DEFAULT_SHELL = "/system/bin/sh";

    public interface Listener {
        void onTermData(String id, String data);
        void onTermExit(String id, int exitCode);
    }

    private final File defaultCwd;
    private final Map<String, Session> sessions = new ConcurrentHashMap<String, Session>();
    private volatile Listener listener;

    private static final class Session {
        String id;
        Process proc;
        OutputStream stdin;
        volatile boolean alive = true;
        int cols = 80;
        int rows = 24;
        long startedAt;
        String cwd;
    }

    public TerminalManager(File defaultCwd) {
        this.defaultCwd = defaultCwd;
    }

    public void setListener(Listener l) { this.listener = l; }

    public synchronized JSONObject create(JSONObject p) {
        if (sessions.size() >= MAX_SESSIONS) throw Json.error("ELIMIT", "终端会话数量已达上限（" + MAX_SESSIONS + "）");
        final Session s = new Session();
        s.id = newSessionId();
        File cwd = resolveCwd(Json.str(p, "cwd", ""));
        s.cwd = cwd.getAbsolutePath();
        s.cols = clamp(Json.integer(p, "cols", 80), 20, 300);
        s.rows = clamp(Json.integer(p, "rows", 24), 5, 120);
        s.startedAt = System.currentTimeMillis();

        // Never accept a caller-supplied executable: /system/bin/../... could point anywhere.
        // The terminal only ever runs the platform shell.
        String shell = DEFAULT_SHELL;
        if (!new File(shell).canExecute() && new File("/system/xbin/sh").canExecute()) {
            shell = "/system/xbin/sh";
        }
        ProcessBuilder pb = new ProcessBuilder(shell, "-i");
        pb.directory(cwd);
        pb.redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        env.put("TERM", "dumb");
        env.put("HOME", defaultCwd.getAbsolutePath());
        env.put("TMPDIR", defaultCwd.getAbsolutePath());
        env.put("PS1", "webneo:\\W$ ");
        env.put("COLUMNS", String.valueOf(s.cols));
        env.put("LINES", String.valueOf(s.rows));
        String path = env.get("PATH");
        // Never prepend/append the workspace to PATH: a project file named `ls` / `sh`
        // must not hijack commands typed in the terminal.
        env.put("PATH", (path == null || path.isEmpty()) ? "/system/bin:/system/xbin" : path);
        try {
            s.proc = pb.start();
            s.stdin = s.proc.getOutputStream();
        } catch (IOException e) {
            throw Json.error("EEXEC", "无法启动终端：" + e.getMessage());
        }
        sessions.put(s.id, s);

        final InputStream out = s.proc.getInputStream();
        Thread reader = new Thread(new Runnable() {
            @Override public void run() {
                byte[] buf = new byte[4096];
                ByteArrayOutputStream pending = new ByteArrayOutputStream();
                long lastEmit = 0L;
                try {
                    int n;
                    while ((n = out.read(buf)) > 0) {
                        pending.write(buf, 0, n);
                        long now = System.currentTimeMillis();
                        int avail = out.available();
                        // Coalesce bursts (e.g. `yes` / build logs): bounded events, backpressure
                        // through the pipe instead of flooding the WebView with callbacks.
                        if (pending.size() >= 16 * 1024
                                || (pending.size() > 0 && avail == 0)
                                || (pending.size() > 0 && now - lastEmit >= 50L)) {
                            byte[] chunk = pending.toByteArray();
                            pending.reset();
                            if (chunk.length > MAX_EVENT_BYTES) {
                                byte[] tail = new byte[MAX_EVENT_BYTES];
                                System.arraycopy(chunk, chunk.length - MAX_EVENT_BYTES, tail, 0, MAX_EVENT_BYTES);
                                chunk = tail;
                            }
                            final Listener l = listener;
                            if (l != null) {
                                try { l.onTermData(s.id, new String(chunk, StandardCharsets.UTF_8)); } catch (Exception ignored) { }
                            }
                            lastEmit = now;
                            if (avail > 0) {
                                try { Thread.sleep(12L); } catch (InterruptedException ie) { break; }
                            }
                        }
                    }
                    if (pending.size() > 0) {
                        final Listener l = listener;
                        if (l != null) {
                            try { l.onTermData(s.id, new String(pending.toByteArray(), StandardCharsets.UTF_8)); } catch (Exception ignored) { }
                        }
                    }
                } catch (IOException ignored) {
                } finally { try { out.close(); } catch (IOException ignored) { } }
            }
        }, "webneo-term-out-" + s.id);
        Thread waiter = new Thread(new Runnable() {
            @Override public void run() {
                int code = -1;
                while (true) {
                    try { code = s.proc.exitValue(); break; }
                    catch (IllegalThreadStateException e) {
                        try { Thread.sleep(60); } catch (InterruptedException ie) { break; }
                    }
                }
                s.alive = false;
                sessions.remove(s.id);
                final Listener l = listener;
                if (l != null) {
                    try { l.onTermExit(s.id, code); } catch (Exception ignored) { }
                }
            }
        }, "webneo-term-wait-" + s.id);
        reader.setDaemon(true);
        waiter.setDaemon(true);
        reader.start();
        waiter.start();

        JSONObject o = new JSONObject();
        try {
            o.put("id", s.id);
            o.put("cwd", s.cwd);
            o.put("pty", false);
            o.put("cols", s.cols);
            o.put("rows", s.rows);
            o.put("note", "无 PTY：行模式 shell，支持 REPL/构建脚本，不支持全屏 TUI");
        } catch (Exception ignored) { }
        return o;
    }

    public JSONObject write(JSONObject p) {
        Session s = need(Json.str(p, "id", ""));
        String data = Json.str(p, "data", "");
        byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_WRITE_BYTES) throw Json.error("ETOOBIG", "单次写入过长");
        if (!s.alive || s.stdin == null) throw Json.error("EIO", "终端已关闭");
        try {
            synchronized (s) {
                s.stdin.write(bytes);
                s.stdin.flush();
            }
        } catch (IOException e) {
            throw Json.error("EIO", "终端已关闭");
        }
        JSONObject o = new JSONObject();
        try { o.put("id", s.id); o.put("bytes", bytes.length); } catch (Exception ignored) { }
        return o;
    }

    public JSONObject resize(JSONObject p) {
        Session s = need(Json.str(p, "id", ""));
        s.cols = clamp(Json.integer(p, "cols", s.cols), 20, 300);
        s.rows = clamp(Json.integer(p, "rows", s.rows), 5, 120);
        JSONObject o = new JSONObject();
        try { o.put("id", s.id); o.put("cols", s.cols); o.put("rows", s.rows); o.put("pty", false); } catch (Exception ignored) { }
        return o;
    }

    public JSONObject kill(JSONObject p) {
        Session s = need(Json.str(p, "id", ""));
        destroy(s);
        sessions.remove(s.id, s);
        JSONObject o = new JSONObject();
        try { o.put("id", s.id); o.put("killed", true); } catch (Exception ignored) { }
        return o;
    }

    public JSONArray list() {
        JSONArray arr = new JSONArray();
        for (Session s : sessions.values()) {
            JSONObject o = new JSONObject();
            try {
                o.put("id", s.id);
                o.put("cwd", s.cwd);
                o.put("alive", s.alive);
                o.put("cols", s.cols);
                o.put("rows", s.rows);
                o.put("startedAt", s.startedAt);
                o.put("pty", false);
            } catch (Exception ignored) { }
            arr.put(o);
        }
        return arr;
    }

    public void killAll() {
        for (Session s : sessions.values()) destroy(s);
        sessions.clear();
    }

    private static void destroy(Session s) {
        s.alive = false;
        try { if (s.stdin != null) s.stdin.close(); } catch (Exception ignored) { }
        try {
            if (s.proc != null) {
                if (android.os.Build.VERSION.SDK_INT >= 26) s.proc.destroyForcibly();
                else s.proc.destroy();
            }
        } catch (Exception ignored) { }
    }

    private Session need(String id) {
        Session s = sessions.get(id);
        if (s == null) throw Json.error("ENOENT", "终端会话不存在：" + id);
        return s;
    }

    private String newSessionId() {
        while (true) {
            String id = "term_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            if (!sessions.containsKey(id)) return id;
        }
    }

    /** cwd must resolve canonically inside the workspace root (symlinks included). */
    private File resolveCwd(String raw) {
        try {
            File f = io.sinus.webneo.fs.PathGuard.resolve(defaultCwd, raw == null ? "" : raw);
            if (f.isDirectory()) return f;
        } catch (Throwable ignored) { }
        return defaultCwd;
    }

    private static int clamp(int v, int lo, int hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }
}