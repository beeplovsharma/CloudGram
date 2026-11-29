// Keeps uploads and downloads at full speed while CloudGram is in the
// background (scripts/android-patch.mjs copies it in, under the app's package).
//
// Android slows a backgrounded app down, and after a while freezes it. While
// transfers run, this foreground service shows a notification, which keeps
// the app running as if it were open, and holds a CPU wake lock and a
// high-performance Wi-Fi lock so the screen turning off doesn't slow it
// either. MainActivity starts it when the web app reports transfers, and
// stops it when they're done.
package __PACKAGE__

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

class TransferService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(this, intent?.getStringExtra(EXTRA_TEXT)), type)
    hold()
    // Not restarted if Android stops it: the web app, gone with it, couldn't carry on anyway.
    return START_NOT_STICKY
  }

  private fun hold() {
    if (wakeLock == null) {
      wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CloudGram:transfers")
        .apply { setReferenceCounted(false); acquire(LOCK_TIMEOUT_MS) }
    }
    if (wifiLock == null) {
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WifiManager.WIFI_MODE_FULL_LOW_LATENCY
      else @Suppress("DEPRECATION") WifiManager.WIFI_MODE_FULL_HIGH_PERF
      wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
        .createWifiLock(mode, "CloudGram:transfers")
        .apply { setReferenceCounted(false); acquire() }
    }
  }

  // Android 15+ limits how long a data-sync service runs in a day: stop when told to.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    wakeLock?.takeIf { it.isHeld }?.release()
    wifiLock?.takeIf { it.isHeld }?.release()
    wakeLock = null
    wifiLock = null
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL_ID = "transfers"
    private const val NOTIFICATION_ID = 1
    private const val EXTRA_TEXT = "text"
    /** A safety net: the lock lets go by itself after this, should the service never be stopped. */
    private const val LOCK_TIMEOUT_MS = 6L * 60 * 60 * 1000

    @Volatile var running = false
      private set

    /** Starts the service, or updates its notification while it runs. Only while the app is in front for the start. */
    fun show(context: Context, text: String) {
      if (running) {
        try {
          NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification(context, text))
        } catch (_: SecurityException) {
          // Notifications not allowed: the service runs all the same.
        }
        return
      }
      val intent = Intent(context, TransferService::class.java).putExtra(EXTRA_TEXT, text)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
        running = true
      } catch (_: Exception) {
        // Android refused (started from the background): transfers run at the usual background speed.
      }
    }

    fun hide(context: Context) {
      if (!running) return
      running = false
      context.stopService(Intent(context, TransferService::class.java))
    }

    private fun notification(context: Context, text: String?): Notification {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL_ID) == null) {
        manager.createNotificationChannel(
          NotificationChannel(CHANNEL_ID, "Uploads and downloads", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while files upload or download, so they keep going with CloudGram in the background."
            setShowBadge(false)
          }
        )
      }
      val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
      return NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_upload)
        .setContentTitle("CloudGram")
        .setContentText(text ?: "Transferring files")
        .setContentIntent(open)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .build()
    }
  }
}
