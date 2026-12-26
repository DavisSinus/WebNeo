package io.sinus.webneo.service;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import io.sinus.webneo.MainActivity;
import io.sinus.webneo.R;

/**
 * Optional foreground service ("keep alive") owned by the native host shell: keeps the IDE
 * and any terminal/background processes alive while the user switches to another app.
 * Started on demand via lifecycle.keepAlive({enabled:true}); uses the "specialUse" FGS type
 * on Android 14+ (declared in the manifest with PROPERTY_SPECIAL_USE_FGS_SUBTYPE).
 */
public final class HostService extends Service {
    public static final String CHANNEL_ID = "webneo_host";
    public static final int NOTIF_ID = 0x5745;
    public static final String ACTION_STOP = "io.sinus.webneo.action.STOP_HOST";
    private static final String EXTRA_TITLE = "title";

    public static void start(Context ctx, String title) {
        try {
            Intent i = new Intent(ctx, HostService.class);
            if (title != null) i.putExtra(EXTRA_TITLE, title);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable ignored) { }
    }

    public static void stop(Context ctx) {
        try { ctx.stopService(new Intent(ctx, HostService.class)); } catch (Throwable ignored) { }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        String title = intent != null ? intent.getStringExtra(EXTRA_TITLE) : null;
        Notification n = buildNotification(title == null ? "WebNeo 宿主运行中" : title);
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            // e.g. missing permission or background-start restriction: stop quietly
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        try { stopForeground(true); } catch (Throwable ignored) { }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private Notification buildNotification(String title) {
        ensureChannel();
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CHANNEL_ID);
        else b = new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_host);
        b.setContentTitle(title);
        b.setContentText("终端 / 后台进程 / 端口转发保持运行");
        b.setContentIntent(pi);
        b.setOngoing(true);
        b.setOnlyAlertOnce(true);
        return b.build();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "WebNeo 宿主", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("前台保活通知（保持终端和后台进程运行）");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }
}