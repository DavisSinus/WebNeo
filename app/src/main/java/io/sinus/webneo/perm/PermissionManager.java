package io.sinus.webneo.perm;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import io.sinus.webneo.fs.StorageRoots;
import io.sinus.webneo.util.Json;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runtime-permission broker exposed to the web layer as perm.*.
 * Supported: notifications (POST_NOTIFICATIONS, API 33+), installPackages
 * (REQUEST_INSTALL_PACKAGES → "install unknown apps" settings screen).
 */
public final class PermissionManager {
    public static final int REQ_CODE = 0x5745; // "WE"

    public interface Listener { void onPermissionResult(String name, boolean granted); }

    private final Activity activity;
    private final Map<String, CountDownLatch> latches = new ConcurrentHashMap<String, CountDownLatch>();
    private final Map<String, AtomicBoolean> results = new ConcurrentHashMap<String, AtomicBoolean>();
    private volatile Listener listener;

    public PermissionManager(Activity activity) {
        this.activity = activity;
    }

    public void setListener(Listener l) { this.listener = l; }

    public JSONObject status() {
        JSONObject o = new JSONObject();
        try {
            o.put("notifications", notificationsGranted());
            o.put("installPackages", installPackagesGranted());
            boolean shared = StorageRoots.sharedWritable(activity);
            o.put("storage", shared); // true when /sdcard/WebNeo can be written (all-files access / legacy WRITE)
            o.put("storageShared", shared);
            o.put("storageFallback", shared ? "" : StorageRoots.fallbackRoot(activity).getAbsolutePath());
            o.put("allGranted", notificationsGranted() && installPackagesGranted());
            JSONArray names = new JSONArray();
            names.put("notifications");
            names.put("installPackages");
            names.put("storage");
            o.put("supported", names);
            o.put("sdk", Build.VERSION.SDK_INT);
        } catch (Exception ignored) { }
        return o;
    }

    public boolean notificationsGranted() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    public boolean installPackagesGranted() {
        if (Build.VERSION.SDK_INT < 26) return true;
        try { return activity.getPackageManager().canRequestPackageInstalls(); }
        catch (Throwable t) { return false; }
    }

    /** Ask (blocking the bridge worker thread, never the UI thread) until the user answers or times out. */
    public JSONObject requestBlocking(String name) {
        final String n = name == null ? "" : name.trim();
        if ("notifications".equals(n)) {
            if (notificationsGranted()) return result(n, true, false);
            final CountDownLatch latch = new CountDownLatch(1);
            final AtomicBoolean res = new AtomicBoolean(false);
            latches.put(n, latch);
            results.put(n, res);
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_CODE);
                }
            });
            boolean answered = false;
            try { answered = latch.await(90000, TimeUnit.MILLISECONDS); }
            catch (InterruptedException ignored) { }
            latches.remove(n);
            results.remove(n);
            return result(n, res.get(), !answered);
        }
        if ("installPackages".equals(n)) {
            boolean already = installPackagesGranted();
            if (!already) openSettings("install");
            return result(n, already, !already);
        }
        if ("storage".equals(n)) {
            if (StorageRoots.sharedWritable(activity)) return result(n, true, false);
            if (Build.VERSION.SDK_INT >= 30) {
                // Android 11+: all-files access is granted on a dedicated system settings screen;
                // the result arrives when the activity resumes (WebNeoShell.refreshStorage).
                openSettings("storage");
                return result(n, false, true);
            }
            final CountDownLatch latch = new CountDownLatch(1);
            final AtomicBoolean res = new AtomicBoolean(false);
            latches.put(n, latch);
            results.put(n, res);
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    activity.requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_CODE);
                }
            });
            boolean answered = false;
            try { answered = latch.await(90000, TimeUnit.MILLISECONDS); }
            catch (InterruptedException ignored) { }
            latches.remove(n);
            results.remove(n);
            return result(n, res.get(), !answered);
        }
        throw Json.error("EARG", "不支持的权限：" + name);
    }

    /** Called from Activity.onRequestPermissionsResult on the UI thread. */
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != REQ_CODE) return;
        boolean granted = false;
        boolean sawNotification = false;
        boolean sawStorage = false;
        if (permissions != null && grantResults != null) {
            for (int i = 0; i < permissions.length && i < grantResults.length; i++) {
                if (Manifest.permission.POST_NOTIFICATIONS.equals(permissions[i])) {
                    sawNotification = true;
                    granted = grantResults[i] == PackageManager.PERMISSION_GRANTED;
                }
                if (Manifest.permission.WRITE_EXTERNAL_STORAGE.equals(permissions[i])) {
                    sawStorage = true;
                    AtomicBoolean r = results.get("storage");
                    if (r != null) r.set(grantResults[i] == PackageManager.PERMISSION_GRANTED);
                    CountDownLatch sl = latches.get("storage");
                    if (sl != null) sl.countDown();
                    Listener Ls = listener;
                    if (Ls != null) {
                        try { Ls.onPermissionResult("storage", grantResults[i] == PackageManager.PERMISSION_GRANTED); } catch (Exception ignored) { }
                    }
                }
            }
        }
        if (sawStorage && !sawNotification) return;
        if (!sawNotification) return;
        AtomicBoolean res = results.get("notifications");
        if (res != null) res.set(granted);
        CountDownLatch latch = latches.get("notifications");
        if (latch != null) latch.countDown();
        Listener l = listener;
        if (l != null) {
            try { l.onPermissionResult("notifications", granted); } catch (Exception ignored) { }
        }
    }

    public JSONObject openSettings(String kind) {
        String k = kind == null ? "app" : kind.trim();
        final Intent intent;
        if ("install".equals(k)) {
            intent = new Intent(Build.VERSION.SDK_INT >= 26
                    ? Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES
                    : Settings.ACTION_SECURITY_SETTINGS);
            intent.setData(Uri.parse("package:" + activity.getPackageName()));
        } else if ("notifications".equals(k)) {
            intent = new Intent();
            if (Build.VERSION.SDK_INT >= 26) {
                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName());
            } else {
                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + activity.getPackageName()));
            }
        } else if ("storage".equals(k)) {
            intent = StorageRoots.sharedAccessIntent(activity);
        } else if ("app".equals(k)) {
            intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + activity.getPackageName()));
        } else {
            throw Json.error("EARG", "不支持的设置页：" + kind);
        }
        try {
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(intent);
                    } catch (Exception ignored) { }
                }
            });
        } catch (Exception e) {
            throw Json.error("EINTENT", "无法打开系统设置：" + e.getMessage());
        }
        JSONObject o = new JSONObject();
        try { o.put("opened", true); o.put("kind", k); } catch (Exception ignored) { }
        return o;
    }

    private JSONObject result(String name, boolean granted, boolean pending) {
        JSONObject o = new JSONObject();
        try {
            o.put("name", name);
            o.put("granted", granted);
            o.put("pending", pending);
        } catch (Exception ignored) { }
        return o;
    }

    public static JSONObject describeAll(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            JSONArray arr = new JSONArray();
            JSONObject a = new JSONObject(); a.put("name", "notifications"); a.put("android", "POST_NOTIFICATIONS"); arr.put(a);
            JSONObject b = new JSONObject(); b.put("name", "installPackages"); b.put("android", "REQUEST_INSTALL_PACKAGES"); arr.put(b);
            JSONObject c = new JSONObject(); c.put("name", "storage"); c.put("android", "MANAGE_EXTERNAL_STORAGE / WRITE_EXTERNAL_STORAGE"); arr.put(c);
            o.put("permissions", arr);
        } catch (Exception ignored) { }
        return o;
    }
}