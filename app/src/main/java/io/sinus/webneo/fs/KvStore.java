package io.sinus.webneo.fs;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;

/** JSON-file key/value collections ("plugins", "kv") that replace the old IndexedDB stores. */
public final class KvStore {
    private static final String[] ALLOWED = new String[]{"plugins", "kv"};

    private final File root;

    public KvStore(File root) {
        this.root = root;
        if (!root.exists()) //noinspection ResultOfMethodCallIgnored
            root.mkdirs();
    }

    private File dirFor(String store) {
        String s = store == null ? "" : store.trim();
        for (String a : ALLOWED) if (a.equals(s)) {
            File d = new File(root, a);
            if (!d.exists()) //noinspection ResultOfMethodCallIgnored
                d.mkdirs();
            return d;
        }
        throw Json.error("EARG", "未知的存储：" + store);
    }

    public JSONArray getAll(String store) {
        File d = dirFor(store);
        File[] kids = d.listFiles();
        JSONArray arr = new JSONArray();
        if (kids == null) return arr;
        for (File k : kids) {
            if (!k.isFile() || !k.getName().endsWith(".json")) continue;
            try { arr.put(new JSONObject(Json.readText(k, 8 * 1024 * 1024))); }
            catch (Exception ignored) { }
        }
        return arr;
    }

    public JSONObject get(String store, String key) {
        String k = PathGuard.safeId(key, "键");
        File f = new File(dirFor(store), k + ".json");
        if (!f.isFile()) return null;
        try { return new JSONObject(Json.readText(f, 8 * 1024 * 1024)); }
        catch (Exception e) { return null; }
    }

    public synchronized JSONObject put(String store, JSONObject value) {
        if (value == null) throw Json.error("EARG", "缺少 value");
        String key = "kv".equals(store) ? Json.str(value, "k", "") : Json.str(value, "id", "");
        String k = PathGuard.safeId(key, "键");
        File f = new File(dirFor(store), k + ".json");
        try { Json.writeText(f, value.toString()); }
        catch (IOException e) { throw Json.error("EIO", "写入失败：" + e.getMessage()); }
        return value;
    }

    public void delete(String store, String key) {
        String k = PathGuard.safeId(key, "键");
        File f = new File(dirFor(store), k + ".json");
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    public void clear(String store) {
        File d = dirFor(store);
        File[] kids = d.listFiles();
        if (kids != null) for (File k : kids) Json.deleteRecursive(k);
    }
}