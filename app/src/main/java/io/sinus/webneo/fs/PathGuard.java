package io.sinus.webneo.fs;

import io.sinus.webneo.util.Json;

import java.io.File;
import java.io.IOException;

/** Path safety helpers: every relative path that comes from the web layer is normalised and
 *  confined to a root directory (workspace / store / project). */
public final class PathGuard {
    private PathGuard() {}

    /**
     * Normalise a web-supplied relative path into a clean "a/b/c" form, or return null when it is
     * unsafe (absolute path, "..", control characters, over-long). An empty path maps to "".
     */
    public static String cleanRelative(String raw) {
        if (raw == null) return null;
        String p = raw.replace('\\', '/').trim();
        if (p.isEmpty()) return "";
        if (p.length() > 512) return null;
        if (p.startsWith("/")) return null;
        for (int i = 0; i < p.length(); i++) {
            char c = p.charAt(i);
            if (c < 0x20 || c == 0x7f) return null;
        }
        StringBuilder out = new StringBuilder();
        String[] segs = p.split("/");
        for (String seg : segs) {
            if (seg.isEmpty() || ".".equals(seg)) continue;
            if ("..".equals(seg)) return null;
            if (out.length() > 0) out.append('/');
            out.append(seg);
        }
        return out.toString();
    }

    /** Same as cleanRelative but throws a bridge error instead of returning null. */
    public static String requireRelative(String raw) {
        String p = cleanRelative(raw);
        if (p == null) throw Json.error("EPATH", "路径不合法（不允许绝对路径、.. 或控制字符）");
        return p;
    }

    /** Resolve a relative path inside root, guaranteeing the canonical result stays under root. */
    public static File resolve(File root, String raw) {
        String rel = requireRelative(raw);
        try {
            File base = root.getCanonicalFile();
            File target = rel.isEmpty() ? base : new File(base, rel).getCanonicalFile();
            String basePath = base.getPath();
            String targetPath = target.getPath();
            if (!targetPath.equals(basePath) && !targetPath.startsWith(basePath + File.separator)) {
                throw Json.error("EPATH", "路径越界");
            }
            return target;
        } catch (IOException e) {
            throw Json.error("EPATH", "路径解析失败：" + e.getMessage());
        }
    }

    /** Storage ids (project ids, kv keys) become file names, so keep them to a tame alphabet. */
    public static String safeId(String id, String what) {
        if (id == null) throw Json.error("EARG", what + " 不能为空");
        String v = id.trim();
        if (v.isEmpty() || v.length() > 96) throw Json.error("EARG", what + " 长度不合法");
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == ':';
            if (!ok) throw Json.error("EARG", what + " 含非法字符");
        }
        if (".".equals(v) || "..".equals(v) || v.startsWith(".")) throw Json.error("EARG", what + " 不合法");
        return v;
    }
}