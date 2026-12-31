package io.sinus.webneo.proc;

import android.os.Build;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Process/runtime capability of the native shell. Runs commands through /system/bin/sh
 * (Toybox on modern Android) inside the app sandbox — same uid as the app, so the shell can
 * only touch app-private storage and whatever the app uid itself may access.
 */
public final class ProcessManager {
    public static final int MAX_OUTPUT = 512 * 1024;   // per stream for one-shot exec
    private static final int RING_LIMIT = 64 * 1024;    // retained output per spawned process
    private static final int MAX_SPAWNED = 16;
    private static final int MAX_CMD_CHARS = 8192;
    private static final int MAX_ENV_VALUE = 4096;
    private static final int MAX_ENV_COUNT = 64;
    private static final String SHELL = "/system/bin/sh";
    private static final Set<String> BLOCKED_ENV = new HashSet<String>(Arrays.asList(
            "PATH", "HOME", "TMPDIR", "SHELL", "ENV", "BASH_ENV", "IFS", "PS1", "PS2", "PS3", "PS4",
            "PROMPT_COMMAND", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "LD_DEBUG", "LD_DEBUG_OUTPUT",
            "LD_ORIGIN_PATH", "LD_DYNAMIC_WEAK", "LD_USE_LOAD_BIAS"
    ));

    public interface Listener {
        void onProcOutput(String id, String stream, String data);
        void onProcExit(String id, int exitCode);
    }

    private final File defaultCwd;
    private final Map<String, Rec> running = new ConcurrentHashMap<String, Rec>();
    private final AtomicInteger seq = new AtomicInteger(1);
    private volatile Listener listener;

    private static final class Rec {
        String id;
        String cmd;
        Process proc;
        long startedAt;
        StringBuilder out = new StringBuilder();
        StringBuilder err = new StringBuilder();
        volatile boolean alive = true;
        volatile int exitCode = Integer.MIN_VALUE;
        volatile boolean truncated = false;
    }

    public ProcessManager(File defaultCwd) {
        this.defaultCwd = defaultCwd;
    }

    public void setListener(Listener l) { this.listener = l; }

    private File cwd(JSONObject p) {
        String c = Json.str(p, "cwd", "");
        try {
            // Canonical resolution: rejects .., absolute paths and symlink escapes.
            File f = io.sinus.webneo.fs.PathGuard.resolve(defaultCwd, c);
            return f.isDirectory() ? f : defaultCwd;
        } catch (Json.HostError e) {
            throw Json.error("EARG", "cwd 不合法");
        }
    }

    private String[] commandOf(JSONObject p) {
        String cmd = Json.str(p, "cmd", "").trim();
        if (cmd.isEmpty()) throw Json.error("EARG", "需要 cmd");
        if (cmd.length() > MAX_CMD_CHARS) throw Json.error("EARG", "命令过长");
        if (cmd.indexOf('\0') >= 0) throw Json.error("EARG", "命令含非法字符");
        // Always run through the platform shell; never accept a caller-supplied argv/executable.
        return new String[]{SHELL, "-c", cmd};
    }

    private static boolean isBlockedEnv(String k) {
        if (k == null) return true;
        String up = k.toUpperCase(java.util.Locale.ROOT);
        if (BLOCKED_ENV.contains(up)) return true;
        return up.startsWith("LD_") || up.startsWith("DYLD_") || up.startsWith("BASH_FUNC_");
    }

    private static boolean validEnvName(String k) {
        if (k == null || k.isEmpty() || k.length() > 128) return false;
        char c0 = k.charAt(0);
        if (!((c0 >= 'A' && c0 <= 'Z') || (c0 >= 'a' && c0 <= 'z') || c0 == '_')) return false;
        for (int i = 1; i < k.length(); i++) {
            char c = k.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_';
            if (!ok) return false;
        }
        return true;
    }

    private ProcessBuilder builder(JSONObject p, String[] command) {
        ProcessBuilder pb = new ProcessBuilder(command);
        pb.directory(cwd(p));
        Map<String, String> env = pb.environment();
        env.put("HOME", defaultCwd.getAbsolutePath());
        env.put("TMPDIR", defaultCwd.getAbsolutePath());
        String path = env.get("PATH");
        // Keep the workspace out of PATH so project files cannot shadow system commands.
        env.put("PATH", (path == null || path.isEmpty()) ? "/system/bin:/system/xbin" : path);
        JSONObject extra = p == null ? null : p.optJSONObject("env");
        if (extra != null) {
            java.util.Iterator<String> it = extra.keys();
            int count = 0;
            while (it.hasNext() && count < MAX_ENV_COUNT) {
                String k = it.next();
                count++;
                // Block interpreter/loader hijack variables (LD_PRELOAD, PATH, BASH_ENV, …);
                // only allow plain custom variables with safe names and bounded values.
                if (!validEnvName(k) || isBlockedEnv(k)) continue;
                String v = Json.str(extra, k, "");
                if (v == null || v.length() > MAX_ENV_VALUE || v.indexOf('\0') >= 0) continue;
                env.put(k, v);
            }
        }
        return pb;
    }

    /** One-shot command: run, wait (bounded), return stdout/stderr/exit code. */
    public JSONObject exec(JSONObject p) {
        long timeoutMs = Json.lng(p, "timeoutMs", 30000L);
        if (timeoutMs < 100) timeoutMs = 100;
        if (timeoutMs > 300000L) timeoutMs = 300000L;
        String[] command = commandOf(p);
        long t0 = System.currentTimeMillis();
        Process proc;
        try { proc = builder(p, command).start(); }
        catch (IOException e) { throw Json.error("EEXEC", "无法启动进程：" + e.getMessage()); }

        Drain outDrain = new Drain(proc.getInputStream(), MAX_OUTPUT);
        Drain errDrain = new Drain(proc.getErrorStream(), MAX_OUTPUT);
        outDrain.start();
        errDrain.start();
        boolean finished = waitBounded(proc, timeoutMs);
        if (!finished) kill(proc);
        try { outDrain.join(1500); } catch (InterruptedException ignored) { }
        try { errDrain.join(1500); } catch (InterruptedException ignored) { }
        int code = exitCodeOf(proc);
        JSONObject o = new JSONObject();
        try {
            o.put("exitCode", code);
            o.put("stdout", outDrain.text());
            o.put("stderr", errDrain.text());
            o.put("stdoutTruncated", outDrain.truncated);
            o.put("stderrTruncated", errDrain.truncated);
            o.put("timedOut", !finished);
            o.put("durationMs", System.currentTimeMillis() - t0);
        } catch (Exception ignored) { }
        return o;
    }

    /** Long-running background process with streaming output events. */
    public synchronized JSONObject spawn(JSONObject p) {
        pruneFinished();
        int active = 0;
        for (Rec r : running.values()) if (r.alive) active++;
        if (active >= MAX_SPAWNED) throw Json.error("ELIMIT", "后台进程数量已达上限（" + MAX_SPAWNED + "）");
        String[] command = commandOf(p);
        final Rec rec = new Rec();
        rec.id = "proc_" + seq.getAndIncrement();
        rec.cmd = command.length >= 3 && SHELL.equals(command[0]) && "-c".equals(command[1]) ? command[2] : joinCmd(command);
        rec.startedAt = System.currentTimeMillis();
        try { rec.proc = builder(p, command).start(); }
        catch (IOException e) { throw Json.error("EEXEC", "无法启动进程：" + e.getMessage()); }
        running.put(rec.id, rec);
        final Process proc = rec.proc;
        Thread t1 = new Thread(new Runnable() {
            @Override public void run() { pumpStream(rec, proc.getInputStream(), "stdout", rec.out); }
        }, "webneo-proc-out-" + rec.id);
        Thread t2 = new Thread(new Runnable() {
            @Override public void run() { pumpStream(rec, proc.getErrorStream(), "stderr", rec.err); }
        }, "webneo-proc-err-" + rec.id);
        Thread t3 = new Thread(new Runnable() {
            @Override public void run() {
                int code = waitForever(proc);
                rec.alive = false;
                rec.exitCode = code;
                final Listener l = listener;
                if (l != null) {
                    try { l.onProcExit(rec.id, code); } catch (Exception ignored) { }
                }
            }
        }, "webneo-proc-wait-" + rec.id);
        t1.setDaemon(true); t2.setDaemon(true); t3.setDaemon(true);
        t1.start(); t2.start(); t3.start();
        JSONObject o = new JSONObject();
        try { o.put("id", rec.id); o.put("pid", pidOf(proc)); o.put("cmd", rec.cmd); o.put("alive", true); } catch (Exception ignored) { }
        return o;
    }

    private void pumpStream(Rec rec, InputStream in, String stream, StringBuilder ring) {
        byte[] buf = new byte[4096];
        try {
            int n;
            while ((n = in.read(buf)) > 0) {
                String data = new String(buf, 0, n, StandardCharsets.UTF_8);
                synchronized (ring) {
                    ring.append(data);
                    if (ring.length() > RING_LIMIT) {
                        ring.delete(0, ring.length() - RING_LIMIT);
                        rec.truncated = true;
                    }
                }
                final Listener l = listener;
                if (l != null) {
                    try { l.onProcOutput(rec.id, stream, data); } catch (Exception ignored) { }
                }
            }
        } catch (IOException ignored) {
        } finally { try { in.close(); } catch (IOException ignored) { } }
    }

    public JSONArray list() {
        JSONArray arr = new JSONArray();
        for (Rec r : running.values()) {
            JSONObject o = new JSONObject();
            try {
                o.put("id", r.id);
                o.put("cmd", r.cmd);
                o.put("pid", r.proc != null ? pidOf(r.proc) : -1);
                o.put("alive", r.alive);
                o.put("exitCode", r.exitCode == Integer.MIN_VALUE ? JSONObject.NULL : r.exitCode);
                o.put("startedAt", r.startedAt);
                o.put("truncated", r.truncated);
            } catch (Exception ignored) { }
            arr.put(o);
        }
        return arr;
    }

    public JSONObject get(String id) {
        Rec r = running.get(id);
        if (r == null) throw Json.error("ENOENT", "进程不存在：" + id);
        JSONObject o = new JSONObject();
        try {
            o.put("id", r.id);
            o.put("cmd", r.cmd);
            o.put("alive", r.alive);
            o.put("exitCode", r.exitCode == Integer.MIN_VALUE ? JSONObject.NULL : r.exitCode);
            synchronized (r.out) { o.put("stdout", r.out.toString()); }
            synchronized (r.err) { o.put("stderr", r.err.toString()); }
            o.put("truncated", r.truncated);
        } catch (Exception ignored) { }
        return o;
    }

    public JSONObject kill(String id) {
        Rec r = running.get(id);
        if (r == null) throw Json.error("ENOENT", "进程不存在：" + id);
        kill(r.proc);
        JSONObject o = new JSONObject();
        try { o.put("id", r.id); o.put("killed", true); } catch (Exception ignored) { }
        return o;
    }

    public void killAll() {
        for (Rec r : running.values()) kill(r.proc);
        running.clear();
    }

    /** Keep completed records bounded so repeated runs cannot exhaust memory or the spawn quota. */
    private void pruneFinished() {
        if (running.size() < MAX_SPAWNED * 4) return;
        int dead = 0;
        for (Rec r : running.values()) if (!r.alive) dead++;
        int toDrop = Math.max(dead, running.size() - MAX_SPAWNED * 2);
        for (Rec r : running.values()) {
            if (toDrop <= 0) break;
            if (!r.alive && running.remove(r.id, r)) toDrop--;
        }
    }

    // ------------------------------------------------------------------

    private static final class Drain extends Thread {
        final InputStream in;
        final int limit;
        final ByteArrayOutputStream bos = new ByteArrayOutputStream();
        volatile boolean truncated = false;
        Drain(InputStream in, int limit) { this.in = in; this.limit = limit; setDaemon(true); }
        @Override public void run() {
            byte[] buf = new byte[4096];
            try {
                int n;
                while ((n = in.read(buf)) > 0) {
                    synchronized (bos) {
                        int room = limit - bos.size();
                        if (room > 0) bos.write(buf, 0, Math.min(room, n));
                        if (n > room) truncated = true;
                    }
                }
            } catch (IOException ignored) {
            } finally { try { in.close(); } catch (IOException ignored) { } }
        }
        String text() {
            synchronized (bos) {
                try { return bos.toString("UTF-8"); } catch (Exception e) { return ""; }
            }
        }
    }

    private static boolean waitBounded(Process proc, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (true) {
            try { proc.exitValue(); return true; } catch (IllegalThreadStateException e) { /* still running */ }
            if (System.currentTimeMillis() >= deadline) return false;
            try { Thread.sleep(40); } catch (InterruptedException e) { return false; }
        }
    }

    private static int waitForever(Process proc) {
        while (true) {
            try { return proc.exitValue(); }
            catch (IllegalThreadStateException e) {
                try { Thread.sleep(60); } catch (InterruptedException ie) { try { proc.destroy(); } catch (Exception ignored) { } }
            }
        }
    }

    private static int exitCodeOf(Process proc) {
        try { return proc.exitValue(); } catch (IllegalThreadStateException e) { return -1; }
    }

    @SuppressWarnings("deprecation")
    private static void kill(Process proc) {
        if (proc == null) return;
        try {
            int pid = pidOf(proc);
            if (pid > 0) {
                try { android.system.Os.kill(-pid, android.system.OsConstants.SIGKILL); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(pid, 9); } catch (Throwable ignored) { }
            }
        } catch (Throwable ignored) { }
        try {
            if (Build.VERSION.SDK_INT >= 26) proc.destroyForcibly();
            else proc.destroy();
        } catch (Throwable ignored) { }
    }

    @SuppressWarnings("deprecation")
    private static int pidOf(Process proc) {
        try {
            java.lang.reflect.Field f = proc.getClass().getDeclaredField("pid");
            f.setAccessible(true);
            Object v = f.get(proc);
            if (v instanceof Integer) return (Integer) v;
        } catch (Throwable ignored) { }
        return -1;
    }

    private static String joinCmd(String[] arr) {
        StringBuilder sb = new StringBuilder();
        for (String a : arr) {
            if (sb.length() > 0) sb.append(' ');
            sb.append(a);
        }
        return sb.toString();
    }

}