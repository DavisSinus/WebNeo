package io.sinus.webneo.bridge;

import android.webkit.JavascriptInterface;

import io.sinus.webneo.shell.WebNeoShell;
import io.sinus.webneo.util.Json;

/**
 * The single JS bridge object exposed to the WebView as `window.WebNeoHost`.
 *
 *   init(token) → "ok" | "bad-token"                 handshake with the per-launch fragment token
 *   invoke(method, paramsJson, callbackId) → void    async call; reply via window.__webneoBridgeReply
 *   callSync(method, paramsJson) → JSON envelope     for a small whitelist (settings, info…)
 *   getPlatform() / getVersion()                     legacy-compatible convenience
 */
public final class NativeBridge {
    public static final String JS_NAME = "WebNeoHost";
    private final WebNeoShell shell;

    public NativeBridge(WebNeoShell shell) {
        this.shell = shell;
    }

    @JavascriptInterface
    public String init(String token) {
        return shell.handshake(token);
    }

    @JavascriptInterface
    public void invoke(String method, String paramsJson, String callbackId) {
        shell.invokeAsync(method, paramsJson, callbackId);
    }

    @JavascriptInterface
    public String callSync(String method, String paramsJson) {
        try {
            return shell.callSync(method, paramsJson);
        } catch (Throwable t) {
            return Json.errEnvelope("EINTERNAL", String.valueOf(t.getMessage())).toString();
        }
    }

    @JavascriptInterface
    public String getPlatform() {
        return "android";
    }

    @JavascriptInterface
    public String getVersion() {
        return "Beta 3.1";
    }
}