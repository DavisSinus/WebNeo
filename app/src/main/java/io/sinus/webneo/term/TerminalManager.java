package io.sinus.webneo.term;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Interactive terminal sessions for the native shell. Android has no public PTY API, so a
 * session is an interactive `/system/bin/sh -i` driven through pipes: output is streamed to
 * the web layer as `term.data` events and keystrokes go back through `term.write`.
 * Consequence: no job control / full-screen TUI (vim, top) — line-oriented commands, REPLs
 * and build scripts work fine. This limitation is surfaced as `pty: false`.
 */
public final class TerminalManager {
    private static final int MAX_SESSIONS = 8;

    public interface Listener {
        void onTermData(String id, String data);
        void onTermExit(String id, int exitCode);
    }

    private final File defaultCwd;
    private final Map<String, Session> sessions = new ConcurrentHashMap<String, Session>();
    private final AtomicInteger seq = new AtomicInteger(1);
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
        s.id = "term_" + seq.getAndIncrement();
        String rel = io.sinus.webneo.fs.PathGuard.cleanRelative(Json.str(p, "cwd", ""));
        File cwd = (rel == null || rel.isEmpty()) ? defaultCwd : new File(defaultCwd, rel);
        if (!cwd.isDirectory()) cwd = defaultCwd;
        s.cwd = cwd.getAbsolutePath();
        s.cols = clamp(Json.integer(p, "cols", 80), 20, 300);
        s.rows = clamp(Json.integer(p, "rows", 24), 5, 120);
        s.startedAt = System.currentTimeMillis();

        String shell = Json.str(p, "shell", "/system/bin/sh");
        if (!shell.startsWith("/system/bin/") && !shell.startsWith("/system/xbin/")) shell = "/system/bin/sh";
        ProcessBuilder pb = new ProcessBuilder(shell, "-i");
        pb.directory(cwd);
        pb.redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        env.put("TERM", "dumb");
        env.put("HOME", defaultCwd.getAbsolutePath());
        env.put("PS1", "webneo:\\W$ ");
        env.put("COLUMNS", String.valueOf(s.cols));
        env.put("LINES", String.valueOf(s.rows));
        String path = env.get("PATH");
        env.put("PATH", (path == null || path.isEmpty() ? "/system/bin:/system/xbin" : path) + ":" + defaultCwd.getAbsolutePath());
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
                try {
                    int n;
                    while ((n = out.read(buf)) > 0) {
                        String data = new String(buf, 0, n, StandardCharsets.UTF_8);
                        final Listener l = listener;
                        if (l != null) {
                            try { l.onTermData(s.id, data); } catch (Exception ignored) { }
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
        if (data.length() > 64 * 1024) throw Json.error("ETOOBIG", "单次写入过长");
        try {
            synchronized (s) {
                s.stdin.write(data.getBytes(StandardCharsets.UTF_8));
                s.stdin.flush();
            }
        } catch (IOException e) {
            throw Json.error("EIO", "终端已关闭");
        }
        JSONObject o = new JSONObject();
        try { o.put("id", s.id); o.put("bytes", data.getBytes(StandardCharsets.UTF_8).length); } catch (Exception ignored) { }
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
        try { if (s.proc != null) s.proc.destroy(); } catch (Exception ignored) { }
        try { s.stdin.close(); } catch (Exception ignored) { }
        s.alive = false;
        sessions.remove(s.id);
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
        for (Session s : sessions.values()) {
            try { if (s.proc != null) s.proc.destroy(); } catch (Exception ignored) { }
            try { s.stdin.close(); } catch (Exception ignored) { }
        }
        sessions.clear();
    }

    private Session need(String id) {
        Session s = sessions.get(id);
        if (s == null) throw Json.error("ENOENT", "终端会话不存在：" + id);
        return s;
    }

    private static int clamp(int v, int lo, int hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }
}