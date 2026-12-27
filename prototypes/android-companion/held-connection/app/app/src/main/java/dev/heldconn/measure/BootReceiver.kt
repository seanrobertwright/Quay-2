package dev.heldconn.measure

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the service after a reboot or an update of the app. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        EventLog.init(context)
        EventLog.add("boot_receiver", mapOf("action" to action.substringAfterLast('.')))
        try {
            context.startForegroundService(Intent(context, HoldService::class.java).setAction(HoldService.ACTION_BOOT))
        } catch (e: Exception) {
            EventLog.add("boot_start_refused", mapOf("error" to "${e.javaClass.simpleName}: ${e.message}"))
        }
    }
}
