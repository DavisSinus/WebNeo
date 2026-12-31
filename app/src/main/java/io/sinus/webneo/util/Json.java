package io.sinus.webneo.util;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Small JSON / IO helpers shared by the native host shell. */
public final class Json {
    private Json() {}

    /** Unchecked bridge error carrying a stable error code. */
    public static class HostError extends RuntimeException {
        public final String code;
        public HostError(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    public static HostError error(String code, String message) {
        return new HostError(code, message);
    }

    public static JSONObject okEnvelope(Object result) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("result", result == null ? JSONObject.NULL : result);
        } catch (JSONException ignored) { }
        return o;
    }

    public static JSONObject errEnvelope(String code, String message) {
        JSONObject o = new JSONObject();
        try {
            JSONObject e = new JSONObject();
            e.put("code", code == null ? "EHOST" : code);
            e.put("message", message == null ? "host error" : message);
            o.put("ok", false);
            o.put("error", e);
        } catch (JSONException ignored) { }
        return o;
    }

    public static String str(JSONObject o, String key, String def) {
        if (o == null || !o.has(key) || o.isNull(key)) return def;
        Object v = o.opt(key);
        return v == null ? def : String.valueOf(v);
    }

    public static int integer(JSONObject o, String key, int def) {
        if (o == null || !o.has(key) || o.isNull(key)) return def;
        Object v = o.opt(key);
        if (v instanceof Number) return ((Number) v).intValue();
        try { return Integer.parseInt(String.valueOf(v)); } catch (Exception e) { return def; }
    }

    public static long lng(JSONObject o, String key, long def) {
        if (o == null || !o.has(key) || o.isNull(key)) return def;
        Object v = o.opt(key);
        if (v instanceof Number) return ((Number) v).longValue();
        try { return Long.parseLong(String.valueOf(v)); } catch (Exception e) { return def; }
    }

    public static boolean bool(JSONObject o, String key, boolean def) {
        if (o == null || !o.has(key) || o.isNull(key)) return def;
        Object v = o.opt(key);
        if (v instanceof Boolean) return (Boolean) v;
        return "true".equalsIgnoreCase(String.valueOf(v));
    }

    public static JSONObject obj(JSONObject o, String key) {
        return o == null ? null : o.optJSONObject(key);
    }

    public static String readStream(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    public static String readText(File f, int maxBytes) throws IOException {
        if (f == null || !f.isFile()) throw new IOException("文件不存在");
        long len = f.length();
        if (len > maxBytes) throw new IOException("文件过大（" + len + " 字节，上限 " + maxBytes + "）");
        FileInputStream in = new FileInputStream(f);
        try { return readStream(in); } finally { try { in.close(); } catch (IOException ignored) { } }
    }

    public static byte[] readBytes(File f, int maxBytes) throws IOException {
        if (f == null || !f.isFile()) throw new IOException("文件不存在");
        long len = f.length();
        if (len > maxBytes) throw new IOException("文件过大（" + len + " 字节，上限 " + maxBytes + "）");
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        FileInputStream in = new FileInputStream(f);
        try {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        } finally { try { in.close(); } catch (IOException ignored) { } }
        return bos.toByteArray();
    }

    /** Atomic-ish text write: write to a sibling .tmp file first, then rename over the target. */
    public static void writeText(File f, String text) throws IOException {
        File parent = f.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs() && !parent.exists()) throw new IOException("无法创建目录");
        File tmp = new File(f.getPath() + ".tmp");
        FileOutputStream out = new FileOutputStream(tmp);
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } finally { try { out.close(); } catch (IOException ignored) { } }
        // POSIX rename(2) atomically replaces an existing target, so try the direct rename first.
        // Deleting the target first opened a window where a kill/update could leave no settings file.
        if (tmp.renameTo(f)) return;
        if (f.exists() && f.delete() && tmp.renameTo(f)) return;
        if (!tmp.renameTo(f)) {
            // fallback: direct copy
            FileInputStream in = new FileInputStream(tmp);
            OutputStream o2 = new FileOutputStream(f);
            try {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                o2.flush();
            } finally {
                try { in.close(); } catch (IOException ignored) { }
                try { o2.close(); } catch (IOException ignored) { }
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
        }
    }

    public static void writeBytes(File f, byte[] bytes) throws IOException {
        File parent = f.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs() && !parent.exists()) throw new IOException("无法创建目录");
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(bytes);
            out.flush();
        } finally { try { out.close(); } catch (IOException ignored) { } }
    }

    public static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}