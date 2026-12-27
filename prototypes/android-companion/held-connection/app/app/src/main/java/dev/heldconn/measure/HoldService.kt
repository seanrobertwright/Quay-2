package dev.heldconn.measure

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock

/** The foreground service that keeps the process alive so [Link] can hold its connection. */
class HoldService : Service() {
    companion object {
        const val ACTION_BOOT = "dev.heldconn.measure.BOOT"
        const val ACTION_WATCHDOG = "dev.heldconn.measure.WATCHDOG"
        private const val CHANNEL_STATUS = "status"
        private const val CHANNEL_ALERTS = "alerts"
        private const val NOTE_STATUS = 1
        private const val NOTE_ALERT = 2
        private const val WATCHDOG_MS = 10 * 60_000L
    }

    private lateinit var notifications: NotificationManager
    private var lastTransports: String? = null

    private val stateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            EventLog.add("state", mapOf("action" to intent.action?.substringAfterLast('.'), "s" to Device.snapshot(context)))
        }
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            EventLog.add("net_available", mapOf("net" to Device.transports(this@HoldService)))
            Main.handler.post { Link.kick("network") }
        }

        override fun onLost(network: Network) {
            lastTransports = null
            EventLog.add("net_lost")
        }

        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
            val now = Device.describe(caps)
            if (now == lastTransports) return
            lastTransports = now
            EventLog.add("net_changed", mapOf("net" to now))
            Main.handler.post { Link.kick("network") }
        }

        // Android tells the app here when Doze or a data setting cuts its network off.
        override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
            EventLog.add("net_blocked", mapOf("blocked" to blocked, "s" to Device.snapshot(this@HoldService)))
        }
    }

    override fun onCreate() {
        super.onCreate()
        EventLog.init(this)
        notifications = getSystemService(NotificationManager::class.java)
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL_STATUS, "Connection status", NotificationManager.IMPORTANCE_LOW),
        )
        // Silent on purpose: about eight of these arrive each night of the measurement.
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL_ALERTS, "Test alerts", NotificationManager.IMPORTANCE_LOW),
        )
        goForeground()

        val filter = IntentFilter().apply {
            addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
            addAction(PowerManager.ACTION_DEVICE_LIGHT_IDLE_MODE_CHANGED)
            addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
        }
        registerReceiver(stateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networkCallback)

        Link.onChange = { notifications.notify(NOTE_STATUS, statusNotification()) }
        Link.onAlert = { id, sentAt, arrivedAt -> postAlert(id, sentAt, arrivedAt) }
        Link.start(this)
        scheduleWatchdog()
        EventLog.add("service_created", mapOf("s" to Device.snapshot(this)))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (intent == null) {
            // The system restarted the service after killing the process.
            EventLog.add("service_restarted", mapOf("s" to Device.snapshot(this)))
            return START_STICKY
        }
        when (intent.action) {
            ACTION_BOOT -> EventLog.add("started_at_boot", mapOf("s" to Device.snapshot(this)))
            ACTION_WATCHDOG -> {
                Link.kick("watchdog")
                scheduleWatchdog()
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        EventLog.add("service_destroyed", mapOf("s" to Device.snapshot(this)))
        unregisterReceiver(stateReceiver)
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun goForeground() {
        try {
            startForeground(NOTE_STATUS, statusNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } catch (e: Exception) {
            EventLog.add("foreground_refused", mapOf("error" to "${e.javaClass.simpleName}: ${e.message}"))
        }
    }

    // A backstop for a link that died while the phone slept: timers on the main
    // thread stop in deep sleep, and this alarm does not.
    private fun scheduleWatchdog() {
        val intent = Intent(this, HoldService::class.java).setAction(ACTION_WATCHDOG)
        val pending = PendingIntent.getForegroundService(
            this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + WATCHDOG_MS, pending,
        )
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
    )

    private fun statusNotification(): Notification {
        val up = Link.connectedSince
        val down = Link.downSince
        val text = when {
            up != null -> "Connected to your PC since ${Device.clock(up)}"
            down != null -> "Can't reach your PC since ${Device.clock(down)}"
            else -> "Starting"
        }
        return Notification.Builder(this, CHANNEL_STATUS)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Held connection test")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(openApp())
            .build()
    }

    /** Returns whether Android will show it. */
    private fun postAlert(id: Int, sentAt: Long, arrivedAt: Long): Boolean {
        val note = Notification.Builder(this, CHANNEL_ALERTS)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Test alert $id arrived")
            .setContentText("Sent ${Device.clock(sentAt)}, arrived ${Device.clock(arrivedAt)}. ${Link.alertsReceived} so far.")
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .build()
        notifications.notify(NOTE_ALERT, note)
        return notifications.areNotificationsEnabled()
    }
}
