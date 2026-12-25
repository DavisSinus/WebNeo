package sbzy.sinus.webneo.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.List;

/**
 * Minimal FileProvider-style ContentProvider for files the web app exports
 * (APKs and other downloads). Everything lives in the app-private directory
 * {@code filesDir/build/} — nothing is written to shared storage.
 *
 * URI shape: content://&lt;authority&gt;/build/&lt;file name&gt;
 *
 * 注意：authority 绝不能硬编码。打包器会把清单里的 authorities 改写成
 * {@code <本 APK 的包名>.apkprovider}，因为 Android 要求 provider authority
 * 在整个系统里唯一——写死一个固定值的话，编出来的包一装就会和 WebNeo 本体
 * 撞车，报 INSTALL_FAILED_CONFLICTING_PROVIDER。这里从 ProviderInfo 读实际值。
 */
public class ApkProvider extends ContentProvider {
    /** 清单里 authorities 的固定后缀；完整值 = 包名 + 这个后缀。 */
    public static final String SUFFIX = ".apkprovider";
    public static final String DIR = "build";

    /** App-private directory that holds every exported file. */
    public static File dirOf(Context context) {
        File dir = new File(context.getFilesDir(), DIR);
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    /**
     * authority 以「包名 + .apkprovider」为准，而不是读清单里的原值。
     * Info 只在 ProviderInfo 缺失（理论上不会发生）时兜底。
     */
    private static String authorityOf(Context context) {
        String pkg = context.getPackageName();
        if (pkg != null && !pkg.isEmpty()) return pkg + SUFFIX;
        try {
            ProviderInfo info = context.getPackageManager().resolveContentProvider(
                    context.getPackageName() + SUFFIX, 0);
            if (info != null && info.authority != null) return info.authority;
        } catch (Exception ignored) { }
        return "sbzy.sinus.webneo" + SUFFIX;
    }

    public static Uri uriFor(Context context, String name) {
        return new Uri.Builder()
                .scheme("content")
                .authority(authorityOf(context))
                .appendPath(DIR)
                .appendPath(name)
                .build();
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    private File resolve(Uri uri) {
        if (uri == null) return null;
        List<String> segments = uri.getPathSegments();
        if (segments == null || segments.size() < 2) return null;
        if (!DIR.equals(segments.get(0))) return null;
        String name = segments.get(1);
        if (name == null || name.isEmpty() || name.contains("/") || name.contains("..")) return null;
        return new File(dirOf(getContext()), name);
    }

    @Override
    public String getType(Uri uri) {
        String name = uri == null ? null : uri.getLastPathSegment();
        if (name != null && name.toLowerCase().endsWith(".apk")) {
            return "application/vnd.android.package-archive";
        }
        return "application/octet-stream";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File f = resolve(uri);
        if (f == null || !f.exists()) throw new FileNotFoundException("no such file");
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File f = resolve(uri);
        if (f == null || !f.exists()) return null;
        String[] cols = (projection == null || projection.length == 0)
                ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}
                : projection;
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            String col = cols[i];
            if (OpenableColumns.DISPLAY_NAME.equals(col)) row[i] = f.getName();
            else if (OpenableColumns.SIZE.equals(col)) row[i] = f.length();
            else row[i] = null;
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
