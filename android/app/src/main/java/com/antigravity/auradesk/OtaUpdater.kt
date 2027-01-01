package com.antigravity.auradesk

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object OtaUpdater {
    @Volatile var state: String = "idle"
        private set
    @Volatile var progress: Int = 0
        private set
    @Volatile var message: String = ""
        private set

    @Volatile private var activityRef: WeakReference<Activity>? = null
    @Volatile private var lastDownloadedUrl: String = ""
    @Volatile private var lastDownloadedSize: Long = 0L

    private val executor = Executors.newSingleThreadExecutor()
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    fun attachForegroundActivity(activity: Activity?) {
        activityRef = if (activity != null) WeakReference(activity) else null
    }

    fun cleanupOldApks(context: Context, keepFileName: String? = null) {
        val dirs = listOf(
            File(context.cacheDir, "ota"),
            context.cacheDir,
            context.filesDir
        )
        for (dir in dirs) {
            if (!dir.exists() || !dir.isDirectory) continue
            dir.listFiles()?.forEach { file ->
                if (!file.isFile) return@forEach
                val name = file.name
                val isApk = name.endsWith(".apk", ignoreCase = true) ||
                    name.endsWith(".apk.tmp", ignoreCase = true)
                if (isApk && (keepFileName == null || !name.equals(keepFileName, ignoreCase = true))) {
                    try { file.delete() } catch (_: Exception) {}
                }
            }
        }
        if (keepFileName == null) {
            lastDownloadedUrl = ""
            lastDownloadedSize = 0L
        }
    }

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

    fun startFromUrl(context: Context, apkUrl: String, authToken: String = "", expectedSize: Long = 0L) {
        if (state == "downloading" || state == "installing") return
        val appCtx = context.applicationContext
        val otaDir = File(appCtx.cacheDir, "ota").apply { mkdirs() }
        val outFile = File(otaDir, "AuraDesk-update.apk")

        if (apkUrl == lastDownloadedUrl &&
            outFile.exists() &&
            outFile.length() >= 100_000L &&
            (expectedSize <= 0L || outFile.length() == expectedSize)
        ) {
            installApkFile(appCtx, outFile)
            return
        }

        updateState("downloading", 1, "Загрузка APK…")
        executor.execute {
            val tmpFile = File(otaDir, "AuraDesk-update.apk.tmp")
            try {
                cleanupOldApks(appCtx)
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
                    val contentLen = body.contentLength()
                    val total = if (contentLen > 0L) contentLen else expectedSize
                    body.byteStream().use { input ->
                        FileOutputStream(tmpFile).use { output ->
                            val buf = ByteArray(32768)
                            var downloaded = 0L
                            var lastUiMs = 0L
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                output.write(buf, 0, n)
                                downloaded += n
                                val now = System.currentTimeMillis()
                                if (now - lastUiMs >= 250L || (total > 0L && downloaded >= total)) {
                                    lastUiMs = now
                                    val mbDone = String.format(java.util.Locale.US, "%.1f", downloaded / (1024.0 * 1024.0))
                                    val pct = if (total > 0L) {
                                        ((downloaded * 96) / total).toInt().coerceIn(1, 96)
                                    } else {
                                        minOf(95, 5 + (downloaded / (1024L * 1024L)).toInt())
                                    }
                                    val label = if (total > 0L) {
                                        val mbTotal = String.format(java.util.Locale.US, "%.1f", total / (1024.0 * 1024.0))
                                        "Скачано $mbDone / $mbTotal МБ ($pct%)"
                                    } else {
                                        "Скачано $mbDone МБ…"
                                    }
                                    updateState("downloading", pct, label)
                                }
                            }
                            output.flush()
                        }
                    }
                }
                if (!tmpFile.exists() || tmpFile.length() < 100_000L) {
                    throw IllegalStateException("Скачанный APK повреждён или пуст")
                }
                if (outFile.exists()) outFile.delete()
                if (!tmpFile.renameTo(outFile)) {
                    tmpFile.copyTo(outFile, overwrite = true)
                    tmpFile.delete()
                }
                lastDownloadedUrl = apkUrl
                lastDownloadedSize = outFile.length()
                installApkFile(appCtx, outFile)
            } catch (e: Exception) {
                try { tmpFile.delete() } catch (_: Exception) {}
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
        val fgAct = activityRef?.get()?.takeIf { !it.isFinishing && !it.isDestroyed && MainActivity.isForeground }
        if (fgAct != null) {
            fgAct.runOnUiThread {
                launchInstallerDirect(fgAct, apkFile, fromActivity = true)
            }
            return
        }
        launchInstallerDirect(context, apkFile, fromActivity = false)
    }

    private fun launchInstallerDirect(ctx: Context, apkFile: File, fromActivity: Boolean) {
        try {
            val apkUri = OtaApkProvider.getApkUri(apkFile.name)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                if (!fromActivity) {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            }
            ctx.startActivity(installIntent)
        } catch (e: Exception) {
            updateState("error", 0, e.message ?: "Ошибка запуска установщика")
        }
    }
}
