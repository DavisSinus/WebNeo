package io.sinus.webneo.fs;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;

import java.io.File;

/**
 * Where WebNeo keeps its data on the device.
 *
 *   preferred:  /sdcard/WebNeo/Projects/&lt;project folder&gt;/…   shared storage, visible in any file manager
 *   fallback:   &lt;external app files&gt;/WebNeo/Projects/…          (or &lt;filesDir&gt;/WebNeo when no external volume)
 *
 * Shared storage needs "all files access" (MANAGE_EXTERNAL_STORAGE) on Android 11+, and the legacy
 * WRITE_EXTERNAL_STORAGE runtime permission on Android 6–10. When it is missing the app keeps
 * working in the app-specific fallback folder; once access is granted {@link #activeRoot} flips to
 * the shared folder and ProjectStore.relocate() moves existing projects over.
 */
public final class StorageRoots {
    public static final String ROOT_NAME = "WebNeo";
    public static final String PROJECTS_NAME = "Projects";

    private StorageRoots() {}

    /** /sdcard/WebNeo (null when no shared volume is mounted). */
    public static File sharedRoot() {
        try {
            File ext = Environment.getExternalStorageDirectory();
            if (ext == null) return null;
            return new File(ext, ROOT_NAME);
        } catch (Throwable t) {
            return null;
        }
    }

    /** App-specific external folder WebNeo — always writable, no runtime permission needed. */
    public static File fallbackRoot(Activity a) {
        File ext = null;
        try { ext = a.getExternalFilesDir(null); } catch (Throwable ignored) { }
        File base = ext != null ? ext : a.getFilesDir();
        return new File(base, ROOT_NAME);
    }

    /** True when /sdcard/WebNeo/Projects can actually be created and written right now. */
    public static boolean sharedWritable(Activity a) {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                if (!Environment.isExternalStorageManager()) return false;
            } catch (Throwable t) {
                return false;
            }
        } else if (Build.VERSION.SDK_INT >= 23) {
            if (a.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        } else if (Build.VERSION.SDK_INT >= 19) {
            // API 24+ is the minimum, but keep the branch explicit for clarity.
        }
        File root = sharedRoot();
        if (root == null) return false;
        try {
            File projects = new File(root, PROJECTS_NAME);
            if (!projects.isDirectory() && !projects.mkdirs() && !projects.isDirectory()) return false;
            File probe = new File(projects, ".webneo-probe");
            if (!probe.exists() && !probe.createNewFile()) return false;
            //noinspection ResultOfMethodCallIgnored
            probe.delete();
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    /** Active data root: /sdcard/WebNeo when writable, otherwise the app-specific fallback. */
    public static File activeRoot(Activity a) {
        File shared = sharedRoot();
        if (shared != null && sharedWritable(a)) return shared;
        return fallbackRoot(a);
    }

    public static File activeProjectsDir(Activity a) {
        return new File(activeRoot(a), PROJECTS_NAME);
    }

    /** True when the app still lacks the permission needed for /sdcard/WebNeo. */
    public static boolean needsSharedAccess(Activity a) {
        if (Build.VERSION.SDK_INT >= 30) {
            try { return !Environment.isExternalStorageManager(); } catch (Throwable t) { return false; }
        }
        if (Build.VERSION.SDK_INT >= 23) {
            return a.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED;
        }
        return false;
    }

    /** Intent that opens the system screen where shared-storage access is granted. */
    public static Intent sharedAccessIntent(Activity a) {
        if (Build.VERSION.SDK_INT >= 30) {
            Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
            i.setData(Uri.parse("package:" + a.getPackageName()));
            try {
                if (i.resolveActivity(a.getPackageManager()) != null) return i;
            } catch (Throwable ignored) { }
            return new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
        }
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + a.getPackageName()));
    }
}