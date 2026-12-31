package io.sinus.webneo.net;

import android.webkit.WebResourceResponse;

import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Port forwarding for the native shell.
 *
 *  1. TCP: a loopback-only listener (127.0.0.1:localPort) forwards every connection to a
 *     target port (usually a dev server started from the built-in terminal).
 *  2. HTTP: the WebView cannot reach arbitrary http://127.0.0.1 ports from the app origin
 *     (mixed content / CORS), so WebView requests to
 *     https://webneo.local/__port/&lt;localPort&gt;/...  are intercepted in shouldInterceptRequest
 *     and proxied to the forwarded loopback port (GET/HEAD only).
 */
public final class PortForwardManager {
    private static final int MAX_FORWARDS = 8;
    private static final int MAX_BODY = 32 * 1024 * 1024;
    private static final int MAX_CLIENTS = 64;

    private final Map<Integer, Fwd> forwards = new ConcurrentHashMap<Integer, Fwd>();
    private final AtomicInteger seq = new AtomicInteger(1);

    private static final class Fwd {
        int id;
        String targetHost;
        int targetPort;
        int localPort;
        ServerSocket server;
        Thread acceptThread;
        final List<Socket> clients = new ArrayList<Socket>();
        volatile boolean running = true;
    }

    public synchronized JSONObject forward(JSONObject p) {
        if (forwards.size() >= MAX_FORWARDS) throw Json.error("ELIMIT", "端口转发数量已达上限（" + MAX_FORWARDS + "）");
        int targetPort = Json.integer(p, "targetPort", 0);
        if (targetPort < 1 || targetPort > 65535) throw Json.error("EARG", "targetPort 不合法");
        String targetHost = Json.str(p, "targetHost", "127.0.0.1").trim();
        if (!"127.0.0.1".equals(targetHost) && !"localhost".equals(targetHost) && !"::1".equals(targetHost)) {
            throw Json.error("EARG", "只允许转发到本机回环地址（127.0.0.1）");
        }
        int want = Json.integer(p, "localPort", 0);
        if (want < 0 || want > 65535) throw Json.error("EARG", "localPort 不合法");
        ServerSocket ss = null;
        int localPort = 0;
        // try the requested port first (if any and different from target), then fall back to ephemeral
        if (want > 0 && want != targetPort) {
            try {
                ss = new ServerSocket(want, 32, InetAddress.getByName("127.0.0.1"));
                localPort = want;
            } catch (IOException ignored) { ss = null; }
        }
        if (ss == null) {
            try {
                ss = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
                localPort = ss.getLocalPort();
            } catch (IOException e) {
                throw Json.error("ENET", "无法绑定本地端口：" + e.getMessage());
            }
        }
        final Fwd f = new Fwd();
        f.id = seq.getAndIncrement();
        f.targetHost = "localhost".equals(targetHost) ? "127.0.0.1" : targetHost;
        f.targetPort = targetPort;
        f.localPort = localPort;
        f.server = ss;
        forwards.put(localPort, f);
        f.acceptThread = new Thread(new Runnable() {
            @Override public void run() { acceptLoop(f); }
        }, "webneo-fwd-" + localPort);
        f.acceptThread.setDaemon(true);
        f.acceptThread.start();
        return describe(f);
    }

    private void acceptLoop(Fwd f) {
        while (f.running) {
            final Socket client;
            try { client = f.server.accept(); }
            catch (IOException e) { break; }
            synchronized (f.clients) {
                if (f.clients.size() >= MAX_CLIENTS) {
                    try { client.close(); } catch (IOException ignored) { }
                    continue;
                }
                f.clients.add(client);
            }
            Thread t = new Thread(new Runnable() {
                @Override public void run() { bridge(f, client); }
            }, "webneo-fwd-conn");
            t.setDaemon(true);
            t.start();
        }
    }

    private void bridge(Fwd f, Socket client) {
        Socket upstream = null;
        try {
            upstream = new Socket(f.targetHost, f.targetPort);
            final Socket up = upstream;
            final InputStream cin = client.getInputStream();
            final OutputStream uout = up.getOutputStream();
            final InputStream uin = up.getInputStream();
            final OutputStream cout = client.getOutputStream();
            Thread a = pipe(cin, uout, client, up);
            Thread b = pipe(uin, cout, up, client);
            a.start();
            b.start();
            try { a.join(); } catch (InterruptedException ignored) { }
            try { b.join(); } catch (InterruptedException ignored) { }
        } catch (IOException e) {
            // handled in finally
        } finally {
            closeQuietly(client);
            closeQuietly(upstream);
            // Always release the client slot; otherwise 64 lifetime connections permanently
            // exhaust the forward.
            synchronized (f.clients) { f.clients.remove(client); }
        }
    }

    private Thread pipe(final InputStream in, final OutputStream out, final Socket s1, final Socket s2) {
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                byte[] buf = new byte[8192];
                try {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        out.flush();
                    }
                } catch (IOException ignored) {
                } finally {
                    closeQuietly(s1);
                    closeQuietly(s2);
                }
            }
        });
        t.setDaemon(true);
        return t;
    }

    public JSONArray list() {
        JSONArray arr = new JSONArray();
        for (Fwd f : forwards.values()) arr.put(describe(f));
        return arr;
    }

    public synchronized JSONObject remove(String id) {
        int idNum;
        try { idNum = Integer.parseInt(id); } catch (Exception e) { throw Json.error("EARG", "转发 id 不合法"); }
        Fwd hit = null;
        int key = -1;
        for (Map.Entry<Integer, Fwd> e : forwards.entrySet()) {
            if (e.getValue().id == idNum) { hit = e.getValue(); key = e.getKey(); break; }
        }
        if (hit == null) throw Json.error("ENOENT", "转发不存在：" + id);
        stop(hit);
        forwards.remove(key);
        JSONObject o = new JSONObject();
        try { o.put("id", idNum); o.put("removed", true); } catch (Exception ignored) { }
        return o;
    }

    public void clear() {
        for (Fwd f : forwards.values()) stop(f);
        forwards.clear();
    }

    private void stop(Fwd f) {
        f.running = false;
        try { f.server.close(); } catch (IOException ignored) { }
        synchronized (f.clients) {
            for (Socket c : f.clients) closeQuietly(c);
            f.clients.clear();
        }
    }

    /** Is a loopback forward registered for this local port? */
    public boolean hasForward(int localPort) {
        return forwards.containsKey(localPort);
    }

    /**
     * Proxy an intercepted WebView request (pathAndQuery = "/foo/bar?x=1") to the forwarded port.
     * Returns null when there is no forward for that port (caller falls through).
     */
    public WebResourceResponse proxyHttp(int localPort, String method, String pathAndQuery, Map<String, String> reqHeaders) {
        Fwd f = forwards.get(localPort);
        if (f == null) return null;
        String m = method == null ? "GET" : method.toUpperCase(Locale.ROOT);
        if (!"GET".equals(m) && !"HEAD".equals(m)) {
            return textError(405, "Method Not Allowed", "端口转发代理只支持 GET / HEAD");
        }
        String path = pathAndQuery == null || pathAndQuery.isEmpty() ? "/" : pathAndQuery;
        if (!path.startsWith("/")) path = "/" + path;
        // Never let whitespace / CRLF / backslashes / control chars sneak into the request line.
        if (path.length() > 8192) return textError(414, "URI Too Long", "路径过长");
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (c < 0x20 || c == 0x7f || c == '\\' || c == ' ') {
                return textError(400, "Bad Request", "非法路径");
            }
        }
        HttpURLConnection conn = null;
        try {
            String hostForUrl = f.targetHost.indexOf(':') >= 0 ? "[" + f.targetHost + "]" : f.targetHost;
            URL url = new URL("http://" + hostForUrl + ":" + f.targetPort + path);
            // Defence in depth: the constructed URL must still point at the forwarded loopback target.
            String urlHost = url.getHost() == null ? "" : url.getHost().replace("[", "").replace("]", "");
            if (!"http".equalsIgnoreCase(url.getProtocol()) || url.getPort() != f.targetPort || !f.targetHost.equals(urlHost)) {
                return textError(400, "Bad Request", "非法路径");
            }
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(m);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(20000);
            // forward a small, safe subset of headers
            if (reqHeaders != null) {
                String accept = reqHeaders.get("Accept");
                if (accept != null) conn.setRequestProperty("Accept", accept);
                String lang = reqHeaders.get("Accept-Language");
                if (lang != null) conn.setRequestProperty("Accept-Language", lang);
            }
            conn.setRequestProperty("User-Agent", "WebNeo-Host/1.0");
            int code = conn.getResponseCode();
            String ct = conn.getContentType();
            if (ct == null) ct = "application/octet-stream";
            // strip charset from mime for WebResourceResponse, pass it separately
            String mime = ct;
            String charset = null;
            int semi = ct.indexOf(';');
            if (semi >= 0) {
                mime = ct.substring(0, semi).trim();
                String rest = ct.substring(semi + 1).trim();
                int ci = rest.toLowerCase(Locale.ROOT).indexOf("charset=");
                if (ci >= 0) {
                    charset = rest.substring(ci + 8).trim();
                    if (charset.startsWith("\"") && charset.endsWith("\"") && charset.length() > 1) charset = charset.substring(1, charset.length() - 1);
                }
            }
            Map<String, String> headers = new HashMap<String, String>();
            String location = conn.getHeaderField("Location");
            if (location != null) {
                location = rewriteLoopbackLocation(location, f);
                headers.put("Location", location);
            }
            copyHeader(conn, headers, "Cache-Control");
            copyHeader(conn, headers, "ETag");
            headers.put("Access-Control-Allow-Origin", "*");
            InputStream body;
            if ("HEAD".equals(m)) body = new ByteArrayInputStream(new byte[0]);
            else {
                InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                if (in == null) body = new ByteArrayInputStream(new byte[0]);
                else {
                    byte[] bytes = readLimited(in, MAX_BODY);
                    body = new ByteArrayInputStream(bytes);
                }
            }
            WebResourceResponse resp = new WebResourceResponse(mime, charset, code, reasonPhrase(code), headers, body);
            return resp;
        } catch (IOException e) {
            return textError(502, "Bad Gateway", "无法连接 127.0.0.1:" + f.targetPort + "（" + e.getMessage() + "）");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Keep redirects inside the virtual per-port host instead of leaking http://127.0.0.1:<port>. */
    private static String rewriteLoopbackLocation(String location, Fwd f) {
        String virtualBase = "https://p" + f.localPort + ".webneo.local";
        String[] prefixes = new String[]{
                "http://" + f.targetHost + ":" + f.targetPort,
                "http://localhost:" + f.targetPort,
                "http://127.0.0.1:" + f.targetPort,
                "http://[::1]:" + f.targetPort
        };
        for (String prefix : prefixes) {
            if (location.equalsIgnoreCase(prefix) || (location.length() > prefix.length() && location.regionMatches(true, 0, prefix, 0, prefix.length())
                    && (location.charAt(prefix.length()) == '/' || location.charAt(prefix.length()) == '?' || location.charAt(prefix.length()) == '#'))) {
                return virtualBase + location.substring(prefix.length());
            }
        }
        return location;
    }

    private static void copyHeader(HttpURLConnection conn, Map<String, String> out, String name) {
        String v = conn.getHeaderField(name);
        if (v != null) out.put(name, v);
    }

    private static byte[] readLimited(InputStream in, int max) throws IOException {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = in.read(buf)) > 0) {
                int room = max - bos.size();
                if (room <= 0) break;
                bos.write(buf, 0, Math.min(room, n));
            }
        } finally { try { in.close(); } catch (IOException ignored) { } }
        return bos.toByteArray();
    }

    private static WebResourceResponse textError(int status, String reason, String msg) {
        Map<String, String> h = new HashMap<String, String>();
        h.put("Content-Type", "text/plain; charset=utf-8");
        h.put("Cache-Control", "no-store");
        byte[] b = msg.getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse("text/plain", "utf-8", status, reason, h, new ByteArrayInputStream(b));
    }

    private static String reasonPhrase(int code) {
        switch (code) {
            case 200: return "OK";
            case 201: return "Created";
            case 204: return "No Content";
            case 206: return "Partial Content";
            case 301: return "Moved Permanently";
            case 302: return "Found";
            case 303: return "See Other";
            case 304: return "Not Modified";
            case 307: return "Temporary Redirect";
            case 308: return "Permanent Redirect";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 414: return "URI Too Long";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            case 503: return "Service Unavailable";
            default: return "OK";
        }
    }

    private static void closeQuietly(Socket s) {
        if (s == null) return;
        try { s.close(); } catch (IOException ignored) { }
    }

    private JSONObject describe(Fwd f) {
        JSONObject o = new JSONObject();
        try {
            o.put("id", f.id);
            o.put("targetHost", f.targetHost);
            o.put("targetPort", f.targetPort);
            o.put("localPort", f.localPort);
            o.put("tcpHost", "127.0.0.1");
            o.put("base", "/__port/" + f.localPort + "/");
            o.put("url", "https://p" + f.localPort + ".webneo.local/");
            o.put("legacyUrl", "https://webneo.local/__port/" + f.localPort + "/");
        } catch (Exception ignored) { }
        return o;
    }
}