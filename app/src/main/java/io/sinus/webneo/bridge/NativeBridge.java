package io.sinus.webneo.bridge;

import android.webkit.JavascriptInterface;

import io.sinus.webneo.shell.WebNeoShell;
import io.sinus.webneo.util.Json;

/**
 * The single JS bridge object exposed to the WebView as `window.WebNeoHost`.
 *
 *   init(token) → "ok" | "bad-token"                           handshake with the per-launch fragment token
 *   invoke(token, method, paramsJson, callbackId) → void       async call; token checked on EVERY call
 *   callSync(token, method, paramsJson) → JSON envelope        small whitelist; token checked on EVERY call
 *
 * Every call carries the launch token because Android injects @JavascriptInterface objects into
 * every frame: sandboxed preview / plugin iframes can see window.WebNeoHost, but cannot read the
 * top-level page's token, so per-call validation keeps them away from terminal / process / fs.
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
    public void invoke(String token, String method, String paramsJson, String callbackId) {
        shell.invokeAsync(token, method, paramsJson, callbackId);
    }

    @JavascriptInterface
    public String callSync(String token, String method, String paramsJson) {
        try {
            return shell.callSync(token, method, paramsJson);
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
        return "Beta 4";
    }
}