package io.sinus.webneo.fs;

import android.util.Base64;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;

/**
 * File-system capability of the native shell: a sandboxed workspace directory living in the app's
 * private storage (filesDir/workspace). Every path is relative to that root and validated by
 * {@link PathGuard}; nothing outside the workspace can be read or written through fs.*.
 */
public final class WorkspaceFs {
    public static final int MAX_TEXT_BYTES = 16 * 1024 * 1024;
    public static final int MAX_BINARY_BYTES = 48 * 1024 * 1024;
    private static final int MAX_TREE_ENTRIES = 5000;

    private final File root;

    public WorkspaceFs(File root) {
        this.root = root;
        if (!root.exists()) //noinspection ResultOfMethodCallIgnored
            root.mkdirs();
    }

    public File root() { return root; }

    public JSONObject stat(JSONObject p) {
        File f = PathGuard.resolve(root, Json.str(p, "path", ""));
        JSONObject o = new JSONObject();
        try {
            o.put("path", Json.str(p, "path", ""));
            o.put("exists", f.exists());
            o.put("dir", f.isDirectory());
            o.put("size", f.isFile() ? f.length() : 0);
            o.put("mtime", f.exists() ? f.lastModified() : 0);
        } catch (Exception ignored) { }
        return o;
    }

    public boolean exists(JSONObject p) {
        return PathGuard.resolve(root, Json.str(p, "path", "")).exists();
    }

    public JSONArray list(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        File dir = PathGuard.resolve(root, rel);
        if (!dir.exists()) throw Json.error("ENOENT", "目录不存在：" + rel);
        if (!dir.isDirectory()) throw Json.error("ENOTDIR", "不是目录：" + rel);
        File[] kids = dir.listFiles();
        JSONArray arr = new JSONArray();
        if (kids == null) return arr;
        java.util.Arrays.sort(kids, new java.util.Comparator<File>() {
            @Override public int compare(File a, File b) { return a.getName().compareToIgnoreCase(b.getName()); }
        });
        for (File k : kids) {
            if (k.getName().endsWith(".tmp")) continue;
            JSONObject o = new JSONObject();
            try {
                o.put("name", k.getName());
                o.put("path", rel.isEmpty() ? k.getName() : rel + "/" + k.getName());
                o.put("dir", k.isDirectory());
                o.put("size", k.isFile() ? k.length() : 0);
                o.put("mtime", k.lastModified());
            } catch (Exception ignored) { }
            arr.put(o);
        }
        return arr;
    }

    public String readText(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        File f = PathGuard.resolve(root, rel);
        try { return Json.readText(f, MAX_TEXT_BYTES); }
        catch (IOException e) { throw Json.error("EIO", e.getMessage()); }
    }

    public JSONObject writeText(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        if (rel.isEmpty()) throw Json.error("EARG", "需要文件路径");
        String content = Json.str(p, "content", "");
        if (content.length() > MAX_TEXT_BYTES) throw Json.error("ETOOBIG", "文本超过上限");
        File f = PathGuard.resolve(root, rel);
        try { Json.writeText(f, content); }
        catch (IOException e) { throw Json.error("EIO", e.getMessage()); }
        JSONObject o = new JSONObject();
        try { o.put("path", rel); o.put("bytes", f.length()); } catch (Exception ignored) { }
        return o;
    }

    public String readBase64(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        File f = PathGuard.resolve(root, rel);
        try {
            byte[] bytes = Json.readBytes(f, MAX_BINARY_BYTES);
            return Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (IOException e) { throw Json.error("EIO", e.getMessage()); }
    }

    public JSONObject writeBase64(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        if (rel.isEmpty()) throw Json.error("EARG", "需要文件路径");
        byte[] bytes;
        try { bytes = Base64.decode(Json.str(p, "base64", ""), Base64.DEFAULT); }
        catch (IllegalArgumentException e) { throw Json.error("EARG", "base64 数据无效"); }
        if (bytes.length > MAX_BINARY_BYTES) throw Json.error("ETOOBIG", "二进制超过上限");
        File f = PathGuard.resolve(root, rel);
        try { Json.writeBytes(f, bytes); }
        catch (IOException e) { throw Json.error("EIO", e.getMessage()); }
        JSONObject o = new JSONObject();
        try { o.put("path", rel); o.put("bytes", bytes.length); } catch (Exception ignored) { }
        return o;
    }

    public JSONObject mkdir(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        File f = PathGuard.resolve(root, rel);
        if (!f.exists() && !f.mkdirs() && !f.exists()) throw Json.error("EIO", "无法创建目录");
        JSONObject o = new JSONObject();
        try { o.put("path", rel); o.put("dir", true); } catch (Exception ignored) { }
        return o;
    }

    public JSONObject rename(JSONObject p) {
        return moveOrCopy(p, false);
    }

    public JSONObject copy(JSONObject p) {
        return moveOrCopy(p, true);
    }

    private JSONObject moveOrCopy(JSONObject p, boolean copy) {
        String fromRel = PathGuard.requireRelative(Json.str(p, "from", ""));
        String toRel = PathGuard.requireRelative(Json.str(p, "to", ""));
        if (fromRel.isEmpty() || toRel.isEmpty()) throw Json.error("EARG", "需要源路径和目标路径");
        File from = PathGuard.resolve(root, fromRel);
        File to = PathGuard.resolve(root, toRel);
        if (!from.exists()) throw Json.error("ENOENT", "源不存在：" + fromRel);
        try {
            if (copy) copyRecursive(from, to);
            else {
                File parent = to.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs() && !parent.exists()) throw Json.error("EIO", "无法创建目标目录");
                if (to.exists()) Json.deleteRecursive(to);
                if (!from.renameTo(to)) {
                    copyRecursive(from, to);
                    Json.deleteRecursive(from);
                }
            }
        } catch (IOException e) { throw Json.error("EIO", e.getMessage()); }
        JSONObject o = new JSONObject();
        try { o.put("from", fromRel); o.put("to", toRel); } catch (Exception ignored) { }
        return o;
    }

    private void copyRecursive(File from, File to) throws IOException {
        if (from.isDirectory()) {
            if (!to.exists() && !to.mkdirs() && !to.exists()) throw new IOException("无法创建目录");
            File[] kids = from.listFiles();
            if (kids != null) for (File k : kids) copyRecursive(k, new File(to, k.getName()));
            return;
        }
        File parent = to.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs() && !parent.exists()) throw new IOException("无法创建目录");
        byte[] data = Json.readBytes(from, MAX_BINARY_BYTES);
        Json.writeBytes(to, data);
    }

    public JSONObject remove(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        if (rel.isEmpty()) throw Json.error("EARG", "拒绝删除工作区根目录");
        File f = PathGuard.resolve(root, rel);
        boolean existed = f.exists();
        Json.deleteRecursive(f);
        JSONObject o = new JSONObject();
        try { o.put("path", rel); o.put("removed", existed); } catch (Exception ignored) { }
        return o;
    }

    public JSONObject tree(JSONObject p) {
        String rel = PathGuard.requireRelative(Json.str(p, "path", ""));
        File start = PathGuard.resolve(root, rel);
        JSONArray entries = new JSONArray();
        walk(start, rel, entries);
        JSONObject o = new JSONObject();
        try { o.put("path", rel); o.put("entries", entries); o.put("truncated", entries.length() >= MAX_TREE_ENTRIES); } catch (Exception ignored) { }
        return o;
    }

    private void walk(File f, String rel, JSONArray out) {
        if (out.length() >= MAX_TREE_ENTRIES || f == null || !f.exists()) return;
        JSONObject o = new JSONObject();
        try {
            o.put("path", rel);
            o.put("name", f.getName());
            o.put("dir", f.isDirectory());
            o.put("size", f.isFile() ? f.length() : 0);
            o.put("mtime", f.lastModified());
        } catch (Exception ignored) { }
        out.put(o);
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                java.util.Arrays.sort(kids, new java.util.Comparator<File>() {
                    @Override public int compare(File a, File b) { return a.getName().compareToIgnoreCase(b.getName()); }
                });
                for (File k : kids) {
                    if (k.getName().endsWith(".tmp")) continue;
                    walk(k, rel.isEmpty() ? k.getName() : rel + "/" + k.getName(), out);
                }
            }
        }
    }

    public JSONObject usage() {
        final long[] acc = new long[]{0, 0}; // files, bytes
        count(root, acc);
        JSONObject o = new JSONObject();
        try {
            o.put("root", root.getAbsolutePath());
            o.put("files", acc[0]);
            o.put("bytes", acc[1]);
        } catch (Exception ignored) { }
        return o;
    }

    private void count(File f, long[] acc) {
        if (f == null || !f.exists()) return;
        if (f.isFile()) { acc[0]++; acc[1] += f.length(); return; }
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) count(k, acc);
    }
}