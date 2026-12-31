package com.antigravity.auradesk

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log

class OtaInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
        Log.i("AuraOta", "Install status=$status msg=$message")

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirmIntent != null) {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    OtaUpdater.updateState("confirm_required", 100, "Подтвердите установку на экране смартфона")
                    context.startActivity(confirmIntent)
                } else {
                    OtaUpdater.updateState("error", 0, "Не удалось открыть окно подтверждения установки")
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                OtaUpdater.updateState("installed", 100, "Обновление успешно установлено")
            }
            else -> {
                val err = message.ifBlank { "Код ошибки установки: $status" }
                OtaUpdater.updateState("error", 0, err)
            }
        }
    }
}
