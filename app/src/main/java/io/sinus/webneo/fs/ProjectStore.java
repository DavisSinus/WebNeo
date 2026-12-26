package io.sinus.webneo.fs;

import android.util.Base64;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Comparator;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Native project store. Replaces the old IndexedDB "projects" object store.
 *
 * Projects live directly in the shared folder the user asked for:
 *
 *   &lt;root&gt;/Projects/&lt;项目文件夹&gt;/index.html …        ← the project's own text files (real, editable files)
 *   &lt;root&gt;/Projects/&lt;项目文件夹&gt;/.webneo/project.json  ← metadata (id, name, dirs, binary metadata …)
 *   &lt;root&gt;/Projects/&lt;项目文件夹&gt;/.webneo/binaries/…    ← binary payloads (PNG, APK …)
 *
 * where &lt;root&gt; is /sdcard/WebNeo (shared storage) or the app-specific fallback (see StorageRoots).
 * The folder name follows the project name, so a project is recognisable from a file manager.
 *
 * The web layer still speaks the same project objects (files / binaries maps); this class
 * decomposes them into real files and reassembles them on read.
 *
 * Older builds stored one folder per project id under filesDir/store/projects/&lt;id&gt;/{project.json,files,binaries};
 * {@link #importLegacy(File)} copies those into the new layout once.
 */
public final class ProjectStore {
    private static final long MAX_BINARY = 48L * 1024 * 1024;
    private static final int MAX_FILES = 4000;
    private static final String META_DIR = ".webneo";
    private static final String META_FILE = "project.json";
    /** Binary assets that may sit directly in the project folder (images / icon fonts / media). */
    private static final String BINARY_EXTS = "|png|apng|jpg|jpeg|jfif|gif|webp|bmp|avif|ico|woff2|woff|ttf|otf|eot|mp3|wav|ogg|mp4|webm|pdf|zip|apk|aab|jar|wasm|";

    private File dir;
    private final Map<String, File> index = new HashMap<String, File>();
    private boolean indexed = false;

    public ProjectStore(File dir) {
        this.dir = dir;
        ensureDir();
    }

    private void ensureDir() {
        if (!dir.exists()) //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
    }

    public synchronized File dir() { return dir; }

    private static File metaDir(File projectDir) { return new File(projectDir, META_DIR); }
    private static File metaFile(File projectDir) { return new File(metaDir(projectDir), META_FILE); }
    private static File binDir(File projectDir) { return new File(metaDir(projectDir), "binaries"); }

    /** Rebuild the id→folder index by reading every project's metadata. */
    private void ensureIndex(boolean force) {
        if (indexed && !force) return;
        index.clear();
        File[] kids = dir.listFiles();
        if (kids != null) {
            for (File k : kids) {
                if (!k.isDirectory() || k.getName().startsWith(".")) continue;
                File mf = metaFile(k);
                if (!mf.isFile()) continue;
                try {
                    JSONObject m = new JSONObject(Json.readText(mf, 8 * 1024 * 1024));
                    String id = Json.str(m, "id", k.getName());
                    if (id.isEmpty()) continue;
                    File prev = index.get(id);
                    if (prev == null) { index.put(id, k); continue; }
                    // two folders claim the same project id (an interrupted save / old bug): keep the
                    // newer one and park the other under .trash so it is not mistaken for a second project
                    File keep = k, drop = prev;
                    try {
                        JSONObject pm = new JSONObject(Json.readText(metaFile(prev), 8 * 1024 * 1024));
                        if (Json.lng(pm, "updatedAt", 0) > Json.lng(m, "updatedAt", 0)) { keep = prev; drop = k; }
                    } catch (Exception ignored) { }
                    index.put(id, keep);
                    moveToTrash(drop);
                } catch (Exception ignored) { }
            }
        }
        indexed = true;
    }

    private File folderForId(String id, boolean forceRescan) {
        ensureIndex(forceRescan);
        File d = index.get(id);
        if ((d == null || !d.isDirectory()) && !forceRescan) {
            ensureIndex(true);
            d = index.get(id);
        }
        if (d != null && !d.isDirectory()) return null;
        return d;
    }

    public synchronized JSONArray getAll() {
        ensureIndex(true);
        List<JSONObject> out = new ArrayList<JSONObject>();
        for (File k : index.values()) {
            try {
                JSONObject p = readProject(k);
                if (p != null) out.add(p);
            } catch (Exception e) {
                // skip a corrupted project folder instead of failing the whole listing
            }
        }
        JSONArray arr = new JSONArray();
        for (int i = 0; i < out.size(); i++) arr.put(out.get(i));
        return arr;
    }

    public synchronized JSONObject get(String id) {
        String sid = PathGuard.safeId(id, "项目 id");
        File d = folderForId(sid, false);
        if (d == null) return null;
        try { return readProject(d); } catch (Exception e) { return null; }
    }

    public synchronized JSONObject put(JSONObject project) {
        String id = PathGuard.safeId(Json.str(project, "id", ""), "项目 id");
        String name = Json.str(project, "name", "未命名项目");
        File d = folderForId(id, false);
        try {
            if (d == null) {
                ensureDir();
                if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory())
                    throw Json.error("EIO", "无法创建项目目录：" + dir.getAbsolutePath());
                File base = new File(dir, folderName(name));
                d = uniqueDir(base);
                if (!d.isDirectory() && !d.mkdirs() && !d.isDirectory())
                    throw Json.error("EIO", "无法创建项目文件夹：" + d.getAbsolutePath());
            } else {
                // keep the folder in step with the project name when the target name is free
                String wantName = folderName(name);
                if (!wantName.equals(d.getName())) {
                    File want = new File(dir, wantName);
                    if (!want.exists()) {
                        File renamed = want;
                        if (d.renameTo(renamed)) {
                            d = renamed;
                        }
                    }
                }
            }
            index.put(id, d);

            File metaDir = metaDir(d);
            File binDir = binDir(d);
            if (!metaDir.exists()) //noinspection ResultOfMethodCallIgnored
                metaDir.mkdirs();
            if (!binDir.exists()) //noinspection ResultOfMethodCallIgnored
                binDir.mkdirs();

            JSONObject files = project.optJSONObject("files");
            JSONObject binaries = project.optJSONObject("binaries");

            // metadata copy: everything except files/binaries
            JSONObject meta = new JSONObject();
            Iterator<String> keys = project.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if ("files".equals(k) || "binaries".equals(k)) continue;
                meta.put(k, project.opt(k));
            }

            // ---- text files live right in the project folder: write new/changed, prune removed ----
            List<String> keep = new ArrayList<String>();
            if (files != null) {
                Iterator<String> it = files.keys();
                int count = 0;
                while (it.hasNext() && count < MAX_FILES) {
                    String relRaw = it.next();
                    String rel = cleanRel(relRaw);
                    if (rel == null || rel.isEmpty()) continue;
                    Object v = files.opt(relRaw);
                    if (v == null || v == JSONObject.NULL) continue;
                    File target = safeChild(d, rel);
                    if (target == null) continue;
                    String text = String.valueOf(v);
                    try {
                        if (!target.isFile() || target.length() != text.getBytes("UTF-8").length
                                || !text.equals(Json.readText(target, WorkspaceFs.MAX_TEXT_BYTES))) {
                            Json.writeText(target, text);
                        }
                    } catch (IOException e) {
                        Json.writeText(target, text);
                    }
                    keep.add(rel);
                    count++;
                }
            }
            prune(d, keep);

            // ---- binaries: { path: { mime, size, b64 } } under .webneo/binaries ----
            JSONObject binMeta = new JSONObject();
            List<String> keepBin = new ArrayList<String>();
            if (binaries != null) {
                Iterator<String> it = binaries.keys();
                while (it.hasNext()) {
                    String relRaw = it.next();
                    String rel = cleanRel(relRaw);
                    if (rel == null || rel.isEmpty()) continue;
                    JSONObject b = binaries.optJSONObject(relRaw);
                    if (b == null) continue;
                    String b64 = Json.str(b, "b64", "");
                    if (b64.isEmpty()) continue;
                    File target = safeChild(binDir, rel);
                    if (target == null) continue;
                    byte[] bytes;
                    try { bytes = Base64.decode(b64, Base64.DEFAULT); } catch (IllegalArgumentException e) { continue; }
                    if (bytes.length > MAX_BINARY) continue;
                    try {
                        if (!target.isFile() || target.length() != bytes.length) Json.writeBytes(target, bytes);
                        File mainDup = safeChild(d, rel);
                        if (mainDup != null && mainDup.isFile() && isBinaryName(mainDup.getName())) {
                            //noinspection ResultOfMethodCallIgnored
                            mainDup.delete();
                        }
                    } catch (IOException e) { continue; }
                    JSONObject m = new JSONObject();
                    m.put("mime", Json.str(b, "mime", "application/octet-stream"));
                    m.put("size", bytes.length);
                    binMeta.put(rel, m);
                    keepBin.add(rel);
                }
            }
            prune(binDir, keepBin);
            meta.put("binaryMeta", binMeta);

            Json.writeText(metaFile(d), meta.toString());
            return project;
        } catch (Json.HostError e) {
            throw e;
        } catch (Exception e) {
            throw Json.error("EIO", "保存项目失败：" + e.getMessage());
        }
    }

    public synchronized void delete(String id) {
        String sid = PathGuard.safeId(id, "项目 id");
        File d = folderForId(sid, false);
        if (d != null) Json.deleteRecursive(d);
        ensureIndex(true);
    }

    public synchronized void clear() {
        File[] kids = dir.listFiles();
        if (kids != null) for (File k : kids) Json.deleteRecursive(k);
        index.clear();
        indexed = false;
    }

    /**
     * Move the whole store to another directory (e.g. app fallback → /sdcard/WebNeo/Projects once the
     * user grants storage access). Projects already present in the target (same id) are kept as-is;
     * anything missing there is copied over. When the target is not usable the old directory stays.
     */
    public synchronized boolean relocate(File newDir) {
        if (newDir == null) return false;
        try {
            File target = newDir.getCanonicalFile();
            File current = dir.getCanonicalFile();
            if (target.equals(current)) return true;
            if (!newDir.exists() && !newDir.mkdirs() && !newDir.isDirectory()) return false;
            if (!newDir.isDirectory() || !newDir.canWrite()) return false;

            ProjectStore dest = new ProjectStore(newDir);
            dest.ensureIndex(true);
            for (Map.Entry<String, File> e : new HashMap<String, File>(index).entrySet()) {
                if (dest.folderForId(e.getKey(), false) != null) continue;
                try {
                    JSONObject p = readProject(e.getValue());
                    if (p != null) dest.put(p);
                } catch (Exception ignored) { }
            }
            // also make sure every project on disk (not just indexed ones) made it across
            JSONArray all = getAll();
            for (int i = 0; i < all.length(); i++) {
                JSONObject p = all.optJSONObject(i);
                if (p == null) continue;
                String id = Json.str(p, "id", "");
                if (id.isEmpty() || dest.folderForId(id, false) != null) continue;
                try { dest.put(p); } catch (Exception ignored) { }
            }
            // drop the source copies once the target holds the same project id (no leftovers that could
            // come back as duplicates if the store ever switches back)
            for (Map.Entry<String, File> e : new HashMap<String, File>(index).entrySet()) {
                try {
                    if (dest.folderForId(e.getKey(), false) != null) Json.deleteRecursive(e.getValue());
                } catch (Exception ignored) { }
            }
            this.dir = newDir;
            index.clear();
            indexed = false;
            ensureDir();
            ensureIndex(true);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * One-time import of the legacy internal layout (filesDir/store/projects/&lt;id&gt;/{project.json,files,binaries}).
     * Projects whose id is already present are skipped, so calling this repeatedly is harmless.
     */
    public synchronized int importLegacy(File legacyDir) {
        JSONObject r = importLegacyReport(legacyDir);
        return r == null ? 0 : Json.integer(r, "imported", 0);
    }

    /** One-time import of the legacy layout. Returns { imported, failed } (failed = unreadable folders). */
    public synchronized JSONObject importLegacyReport(File legacyDir) {
        JSONObject report = new JSONObject();
        int imported = 0, failed = 0;
        try {
            report.put("imported", 0);
            report.put("failed", 0);
        } catch (Exception ignored) { }
        if (legacyDir == null || !legacyDir.isDirectory()) return report;
        File[] kids = legacyDir.listFiles();
        if (kids == null) return report;
        for (File k : kids) {
            if (!k.isDirectory()) continue;
            File oldMeta = new File(k, "project.json");
            if (!oldMeta.isFile()) continue;
            try {
                JSONObject meta = new JSONObject(Json.readText(oldMeta, 8 * 1024 * 1024));
                String id = Json.str(meta, "id", k.getName());
                if (id.isEmpty()) continue;
                if (folderForId(id, false) != null) continue;

                JSONObject files = new JSONObject();
                collectLegacyFiles(files, new File(k, "files"), "", 0);

                JSONObject binaryMeta = meta.optJSONObject("binaryMeta");
                if (binaryMeta == null) binaryMeta = new JSONObject();
                meta.remove("binaryMeta");

                JSONObject binaries = new JSONObject();
                File oldBins = new File(k, "binaries");
                if (oldBins.isDirectory()) {
                    List<File> bins = new ArrayList<File>();
                    listFiles(bins, oldBins, 0);
                    for (File f : bins) {
                        if (f.length() > MAX_BINARY) continue;
                        String rel = relative(oldBins, f);
                        JSONObject m = binaryMeta.optJSONObject(rel);
                        JSONObject b = new JSONObject();
                        b.put("mime", m != null ? Json.str(m, "mime", "application/octet-stream") : guessMime(rel));
                        b.put("size", f.length());
                        b.put("b64", Base64.encodeToString(Json.readBytes(f, (int) MAX_BINARY), Base64.NO_WRAP));
                        binaries.put(rel, b);
                    }
                }
                meta.put("files", files);
                meta.put("binaries", binaries);
                put(meta);
                imported++;
            } catch (Exception ignored) {
                failed++;
            }
        }
        try { report.put("imported", imported).put("failed", failed); } catch (Exception ignored) { }
        return report;
    }

    /**
     * Accidental copies arise when old builds re-migrated / re-seeded projects: several entries end up
     * with the exact same name and the exact same file content (only id / timestamps differ). Move the
     * extras into Projects/.trash (hidden, recoverable) and keep the earliest one. Projects the user
     * duplicated on purpose are named "… 副本", so they are never grouped together.
     */
    public synchronized int quarantineDuplicates() {
        ensureIndex(true);
        JSONArray all = getAll();
        final Map<String, JSONObject> byId = new HashMap<String, JSONObject>();
        Map<String, List<JSONObject>> groups = new HashMap<String, List<JSONObject>>();
        for (int i = 0; i < all.length(); i++) {
            JSONObject p = all.optJSONObject(i);
            if (p == null) continue;
            String id = Json.str(p, "id", "");
            if (id.isEmpty()) continue;
            byId.put(id, p);
            String key = Json.str(p, "name", "") + "|" + contentDigest(p);
            List<JSONObject> g = groups.get(key);
            if (g == null) { g = new ArrayList<JSONObject>(); groups.put(key, g); }
            g.add(p);
        }
        int moved = 0;
        for (List<JSONObject> g : groups.values()) {
            if (g.size() < 2) continue;
            Collections.sort(g, new Comparator<JSONObject>() {
                @Override public int compare(JSONObject a, JSONObject b) {
                    long ca = Json.lng(a, "createdAt", Long.MAX_VALUE);
                    long cb = Json.lng(b, "createdAt", Long.MAX_VALUE);
                    if (ca != cb) return ca < cb ? -1 : 1;
                    return Json.str(a, "id", "").compareTo(Json.str(b, "id", ""));
                }
            });
            for (int i = 1; i < g.size(); i++) {
                String id = Json.str(g.get(i), "id", "");
                File src = folderForId(id, false);
                if (src != null && moveToTrash(src)) moved++;
            }
        }
        if (moved > 0) ensureIndex(true);
        return moved;
    }

    /** Move a project folder into the hidden Projects/.trash folder (recoverable, never listed). */
    private boolean moveToTrash(File src) {
        if (src == null || !src.exists()) return false;
        try {
            File trashDir = new File(dir, ".trash");
            if (!trashDir.isDirectory() && !trashDir.mkdirs() && !trashDir.isDirectory()) return false;
            File trash = new File(trashDir, src.getName());
            int n = 2;
            while (trash.exists() && n < 1000) trash = new File(trashDir, src.getName() + " (" + (n++) + ")");
            return src.renameTo(trash);
        } catch (Exception e) {
            return false;
        }
    }

    /** Stable fingerprint of a project's name-independent content (text files + binary metadata). */
    private static String contentDigest(JSONObject p) {
        StringBuilder sb = new StringBuilder();
        JSONObject files = p.optJSONObject("files");
        if (files != null) {
            List<String> keys = new ArrayList<String>();
            Iterator<String> it = files.keys();
            while (it.hasNext()) keys.add(it.next());
            Collections.sort(keys);
            for (String k : keys) {
                sb.append("F:").append(k).append('=').append(String.valueOf(files.opt(k))).append('\n');
            }
        }
        JSONObject bins = p.optJSONObject("binaries");
        if (bins != null) {
            List<String> keys = new ArrayList<String>();
            Iterator<String> it = bins.keys();
            while (it.hasNext()) keys.add(it.next());
            Collections.sort(keys);
            for (String k : keys) {
                JSONObject b = bins.optJSONObject(k);
                sb.append("B:").append(k).append('=').append(b == null ? "" : Json.str(b, "b64", "")).append('\n');
            }
        }
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(sb.toString().getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte x : d) hex.append(String.format("%02x", x & 0xff));
            return hex.toString();
        } catch (Exception e) {
            return Integer.toHexString(sb.toString().hashCode());
        }
    }

    // ------------------------------------------------------------------

    private JSONObject readProject(File d) throws Exception {
        File mf = metaFile(d);
        if (!mf.isFile()) return null;
        JSONObject meta = new JSONObject(Json.readText(mf, 8 * 1024 * 1024));
        if (!meta.has("id")) meta.put("id", d.getName());

        JSONObject files = new JSONObject();
        collect(files, d, "", 0);

        JSONObject binMeta = meta.optJSONObject("binaryMeta");
        if (binMeta == null) binMeta = new JSONObject();
        meta.remove("binaryMeta");

        JSONObject binaries = new JSONObject();
        File bd = binDir(d);
        if (bd.isDirectory()) {
            List<File> bins = new ArrayList<File>();
            listFiles(bins, bd, 0);
            for (File f : bins) {
                if (bins.size() > MAX_FILES) break;
                if (f.length() > MAX_BINARY) continue;
                String rel = relative(bd, f);
                JSONObject m = binMeta.optJSONObject(rel);
                JSONObject b = new JSONObject();
                b.put("mime", m != null ? Json.str(m, "mime", "application/octet-stream") : guessMime(rel));
                b.put("size", f.length());
                b.put("b64", Base64.encodeToString(Json.readBytes(f, (int) MAX_BINARY), Base64.NO_WRAP));
                binaries.put(rel, b);
            }
        }
        collectExternalBinaries(binaries, d, "", 0);
        meta.put("files", files);
        meta.put("binaries", binaries);
        return meta;
    }

    /** Pick up image / font / media files dropped into the project folder by a file manager. */
    private static boolean isBinaryName(String name) {
        String n = String.valueOf(name).toLowerCase(Locale.ROOT);
        int dot = n.lastIndexOf('.');
        if (dot < 0) return false;
        String ext = n.substring(dot + 1);
        return BINARY_EXTS.contains("|" + ext + "|");
    }

    private void collectExternalBinaries(JSONObject binaries, File base, String relPrefix, int depth) throws Exception {
        if (depth > 16 || binaries.length() >= MAX_FILES) return;
        File[] kids = base.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            String n = k.getName();
            if (n.startsWith(".") || n.endsWith(".tmp")) continue;
            String rel = relPrefix.isEmpty() ? n : relPrefix + "/" + n;
            if (k.isDirectory()) {
                collectExternalBinaries(binaries, k, rel, depth + 1);
            } else if (k.isFile() && isBinaryName(n) && !binaries.has(rel) && k.length() <= MAX_BINARY) {
                JSONObject b = new JSONObject();
                b.put("mime", guessMime(rel));
                b.put("size", k.length());
                b.put("b64", Base64.encodeToString(Json.readBytes(k, (int) k.length()), Base64.NO_WRAP));
                binaries.put(rel, b);
            }
        }
    }

    /** Recursively assemble the text-file map (path → string); hidden entries (.webneo …) are skipped. */
    private void collect(JSONObject files, File base, String relPrefix, int depth) throws Exception {
        if (depth > 16 || files.length() >= MAX_FILES) return;
        File[] kids = base.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            String n = k.getName();
            if (n.startsWith(".") || n.endsWith(".tmp")) continue;
            String rel = relPrefix.isEmpty() ? n : relPrefix + "/" + n;
            if (k.isDirectory()) collect(files, k, rel, depth + 1);
            else if (k.isFile() && k.length() <= WorkspaceFs.MAX_TEXT_BYTES && !isBinaryName(n)) {
                files.put(rel, Json.readText(k, WorkspaceFs.MAX_TEXT_BYTES));
            }
        }
    }

    /** Same as {@link #collect} but rooted at the legacy "files/" directory. */
    private void collectLegacyFiles(JSONObject files, File base, String relPrefix, int depth) throws Exception {
        if (depth > 16 || files.length() >= MAX_FILES) return;
        File[] kids = base.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            String n = k.getName();
            if (n.endsWith(".tmp")) continue;
            String rel = relPrefix.isEmpty() ? n : relPrefix + "/" + n;
            if (k.isDirectory()) collectLegacyFiles(files, k, rel, depth + 1);
            else if (k.isFile() && k.length() <= WorkspaceFs.MAX_TEXT_BYTES) {
                files.put(rel, Json.readText(k, WorkspaceFs.MAX_TEXT_BYTES));
            }
        }
    }

    private void listFiles(List<File> out, File base, int depth) {
        if (depth > 16 || out.size() > MAX_FILES) return;
        File[] kids = base.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            if (k.isDirectory()) listFiles(out, k, depth + 1);
            else if (k.isFile()) out.add(k);
        }
    }

    /** Remove files no longer in the project; never touches the hidden .webneo metadata folder. */
    private void prune(File base, List<String> keep) {
        pruneRec(base, "", keep, 0);
    }

    private void pruneRec(File current, String relPrefix, List<String> keep, int depth) {
        if (depth > 16) return;
        File[] kids = current.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            String n = k.getName();
            if (n.startsWith(".")) continue;
            String rel = relPrefix.isEmpty() ? n : relPrefix + "/" + n;
            if (k.isDirectory()) {
                pruneRec(k, rel, keep, depth + 1);
                String[] rest = k.list();
                if ((rest == null || rest.length == 0) && !"".equals(rel)) //noinspection ResultOfMethodCallIgnored
                    k.delete();
            } else if (!keep.contains(rel) && !isBinaryName(n)) {
                // external image/font assets are moved into .webneo/binaries by save(); never prune them here.
                //noinspection ResultOfMethodCallIgnored
                k.delete();
            }
        }
    }

    /** A relative file path is OK for the project folder unless it hides inside a dot-folder. */
    private String cleanRel(String raw) {
        String rel = PathGuard.cleanRelative(raw);
        if (rel == null || rel.isEmpty()) return null;
        String[] segs = rel.split("/");
        for (String s : segs) {
            if (s.isEmpty() || s.startsWith(".")) return null;
        }
        return rel;
    }

    private File safeChild(File base, String rel) {
        String clean = cleanRel(rel);
        if (clean == null || clean.isEmpty()) return null;
        try {
            File b = base.getCanonicalFile();
            File t = new File(b, clean).getCanonicalFile();
            if (!t.getPath().startsWith(b.getPath() + File.separator)) return null;
            return t;
        } catch (IOException e) { return null; }
    }

    private String relative(File base, File f) {
        String bp = base.getAbsolutePath();
        String fp = f.getAbsolutePath();
        if (fp.startsWith(bp)) {
            String r = fp.substring(bp.length());
            if (r.startsWith(File.separator)) r = r.substring(1);
            return r.replace(File.separatorChar, '/');
        }
        return f.getName();
    }

    /** Unique folder for a brand-new project: the project name, or "name (2)", "name (3)" … on clash. */
    private File uniqueDir(File base) {
        File cand = base;
        int n = 2;
        while (cand.exists() && n < 1000) {
            cand = new File(dir, base.getName() + " (" + n + ")");
            n++;
        }
        return cand;
    }

    /** Turn a project name into a friendly folder name that is safe on FAT/exFAT/sdcardfs. */
    static String folderName(String name) {
        String raw = name == null ? "" : name.trim();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            boolean bad = c < 0x20 || c == 0x7f || c == '\\' || c == '/' || c == ':' || c == '*'
                    || c == '?' || c == '"' || c == '<' || c == '>' || c == '|';
            if (bad) sb.append('_'); else sb.append(c);
        }
        String s = sb.toString().trim();
        while (s.startsWith(".")) s = s.substring(1).trim();
        while (s.endsWith(".") || s.endsWith(" ")) s = s.substring(0, s.length() - 1);
        if (s.length() > 40) s = s.substring(0, 40).trim();
        if (s.isEmpty()) s = "未命名项目";
        return s;
    }

    private static String guessMime(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".apng")) return "image/apng";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg") || p.endsWith(".jfif")) return "image/jpeg";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".bmp")) return "image/bmp";
        if (p.endsWith(".avif")) return "image/avif";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".otf")) return "font/otf";
        if (p.endsWith(".eot")) return "application/vnd.ms-fontobject";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".wav")) return "audio/wav";
        if (p.endsWith(".ogg")) return "audio/ogg";
        if (p.endsWith(".mp4")) return "video/mp4";
        if (p.endsWith(".webm")) return "video/webm";
        if (p.endsWith(".pdf")) return "application/pdf";
        if (p.endsWith(".apk")) return "application/vnd.android.package-archive";
        if (p.endsWith(".zip")) return "application/zip";
        if (p.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }
}