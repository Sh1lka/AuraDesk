package com.antigravity.auradesk

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object OtaUpdater {
    @Volatile var state: String = "idle"
        private set
    @Volatile var progress: Int = 0
        private set
    @Volatile var message: String = ""
        private set

    private val executor = Executors.newSingleThreadExecutor()
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    fun updateState(newState: String, newProgress: Int, newMessage: String) {
        state = newState
        progress = newProgress
        message = newMessage
    }

    fun getStatusJson(): JSONObject = JSONObject()
        .put("ok", true)
        .put("state", state)
        .put("progress", progress)
        .put("message", message)

    fun startFromUrl(context: Context, apkUrl: String, authToken: String = "") {
        if (state == "downloading" || state == "installing") return
        updateState("downloading", 1, "Загрузка APK…")
        executor.execute {
            try {
                val otaDir = File(context.cacheDir, "ota").apply { mkdirs() }
                val outFile = File(otaDir, "AuraDesk-update.apk")
                val reqBuilder = Request.Builder()
                    .url(apkUrl)
                    .header("User-Agent", "AuraDesk/${AuraWebServer.APP_VERSION}")
                if (authToken.isNotBlank()) {
                    reqBuilder
                        .header("Authorization", "Bearer $authToken")
                        .header("Accept", "application/octet-stream")
                }
                val req = reqBuilder.build()

                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        throw IllegalStateException("HTTP ${resp.code} при скачивании APK")
                    }
                    val body = resp.body ?: throw IllegalStateException("Пустой ответ сервера")
                    val total = body.contentLength()
                    body.byteStream().use { input ->
                        FileOutputStream(outFile).use { output ->
                            val buf = ByteArray(16384)
                            var downloaded = 0L
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                output.write(buf, 0, n)
                                downloaded += n
                                if (total > 0) {
                                    val pct = ((downloaded * 95) / total).toInt().coerceIn(1, 95)
                                    updateState("downloading", pct, "Скачано ${(downloaded / 1024)} КБ…")
                                }
                            }
                        }
                    }
                }
                installApkFile(context.applicationContext, outFile)
            } catch (e: Exception) {
                updateState("error", 0, e.message ?: "Ошибка загрузки")
            }
        }
    }

    fun installApkFile(context: Context, apkFile: File) {
        if (!apkFile.exists() || apkFile.length() < 100_000L) {
            updateState("error", 0, "Файл APK повреждён или слишком мал")
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            updateState("permission_required", 100, "Разрешите установку из неизвестных источников для AuraDesk")
            val permIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(permIntent)
            return
        }

        updateState("confirm_required", 100, "Открытие окна установки на смартфоне…")
        try {
            val apkUri = OtaApkProvider.getApkUri(apkFile.name)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            // Ask foreground MainActivity to launch the installer (avoids MIUI background-start block)
            context.sendBroadcast(
                Intent("com.antigravity.auradesk.LAUNCH_OTA_INTENT")
                    .setPackage(context.packageName)
                    .putExtra("installIntent", installIntent)
            )
            // Also try direct launch as fallback if MainActivity isn't currently resumed
            try {
                context.startActivity(installIntent)
            } catch (_: Exception) {}
        } catch (e: Exception) {
            updateState("error", 0, e.message ?: "Ошибка запуска установщика")
        }
    }
}
