package com.antigravity.auradesk

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.zip.CRC32
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class AuraWebServer(private val context: Context, private val port: Int = 8787) {
    companion object {
        const val APP_VERSION = "1.0.23"
        const val GITHUB_REPO = "Sh1lka/AuraDesk"
        private const val TUYA_CLIENT_ID = "HA_3y9q4ak7g4ephrvke"
        private const val TUYA_LOGIN_BASE = "https://apigw.iotbing.com"
        private const val NONCE_CHARS = "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678"
    }

    private fun getInstalledVersion(): String = try {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName
            ?.takeIf { it.isNotBlank() } ?: APP_VERSION
    } catch (_: Exception) {
        APP_VERSION
    }

    private val executor = Executors.newCachedThreadPool()
    @Volatile private var running = false
    private var serverSocket: ServerSocket? = null
    private val configFile = File(context.filesDir, "config.json")
    private val tuyaSessionFile = File(context.filesDir, "tuya_session.json")
    private val secureRandom = SecureRandom()

    @Volatile private var tuyaCacheAt = 0L
    @Volatile private var tuyaCacheJson: String? = null

    fun start() {
        if (running) return
        OtaUpdater.cleanupOldApks(context)
        ensureSeedConfig()
        running = true
        executor.execute {
            try {
                val ss = ServerSocket()
                ss.reuseAddress = true
                ss.bind(InetSocketAddress("0.0.0.0", port))
                serverSocket = ss
                while (running) {
                    val client = ss.accept()
                    executor.execute {
                        try {
                            handleClient(client)
                        } catch (_: Throwable) {
                        }
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) {}
        executor.shutdownNow()
    }

    private fun ensureSeedConfig() {
        if (!configFile.exists()) {
            try {
                context.assets.open("config.seed.json").use { input ->
                    configFile.writeBytes(input.readBytes())
                }
            } catch (_: Exception) {
                configFile.writeText("{}")
            }
        }
    }

    private fun readConfig(): JSONObject {
        ensureSeedConfig()
        return try {
            JSONObject(configFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            try {
                sock.soTimeout = 20000
                val input = BufferedInputStream(sock.getInputStream())
                val reqLine = readLine(input) ?: return
                val parts = reqLine.split(" ")
                if (parts.size < 2) return
                val method = parts[0].uppercase()
                val fullTarget = parts[1]
                val qIdx = fullTarget.indexOf('?')
                val path = if (qIdx >= 0) fullTarget.substring(0, qIdx) else fullTarget
                val queryStr = if (qIdx >= 0) fullTarget.substring(qIdx + 1) else ""

                var contentLength = 0
                while (true) {
                    val h = readLine(input) ?: break
                    if (h.isEmpty()) break
                    val colon = h.indexOf(':')
                    if (colon > 0 && h.substring(0, colon).trim().equals("Content-Length", true)) {
                        contentLength = h.substring(colon + 1).trim().toIntOrNull() ?: 0
                    }
                }

                val out = sock.getOutputStream()

                if (method == "OPTIONS") {
                    sendResponse(out, 204, "text/plain", ByteArray(0))
                    return
                }

                if (path == "/api/update-upload" && method == "POST") {
                    handleUpdateUpload(out, input, contentLength)
                    return
                }

                val bodyBytes = if (contentLength > 0) {
                    val buf = ByteArray(contentLength)
                    var read = 0
                    while (read < contentLength) {
                        val n = input.read(buf, read, contentLength - read)
                        if (n <= 0) break
                        read += n
                    }
                    buf
                } else ByteArray(0)

                when (path) {
                    "/api/version" -> sendJson(out, 200, JSONObject().put("version", getInstalledVersion()).put("repo", getUpdateRepo()))
                    "/api/network" -> sendJson(out, 200, getNetworkInfo())
                    "/api/update-check" -> sendJson(out, 200, checkGithubUpdate(parseQuery(queryStr)))
                    "/api/update-status" -> sendJson(out, 200, OtaUpdater.getStatusJson())
                    "/api/update-install" -> handleUpdateInstall(out, String(bodyBytes, Charsets.UTF_8))
                    "/api/config" -> {
                        if (method == "POST") {
                            val rawBody = String(bodyBytes, Charsets.UTF_8)
                            val obj = JSONObject(rawBody)
                            val formatted = obj.toString(2)
                            configFile.writeText(formatted, Charsets.UTF_8)
                            context.sendBroadcast(
                                android.content.Intent("com.antigravity.auradesk.CONFIG_UPDATED")
                                    .setPackage(context.packageName)
                                    .putExtra("config", obj.toString())
                            )
                            sendJson(out, 200, JSONObject().put("ok", true))
                        } else {
                            sendJsonRaw(out, 200, readConfig().toString())
                        }
                    }
                    "/api/radar" -> {
                        val resp = httpRequest(
                            "https://radar-russia.ru/api/state?protocol=3",
                            "GET",
                            mapOf(
                                "User-Agent" to "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36",
                                "Referer" to "https://radar-russia.ru/",
                                "Origin" to "https://radar-russia.ru"
                            ),
                            null
                        )
                        sendJsonRaw(out, 200, resp)
                    }
                    "/api/gemini/models" -> handleGeminiModels(out, parseQuery(queryStr))
                    "/api/gemini/tts" -> handleGeminiTts(out, String(bodyBytes, Charsets.UTF_8))
                    "/api/gemini" -> handleGemini(out, String(bodyBytes, Charsets.UTF_8))
                    "/api/tuya/status" -> handleTuyaStatus(out)
                    "/api/tuya/logout" -> {
                        if (tuyaSessionFile.exists()) tuyaSessionFile.delete()
                        tuyaCacheJson = null
                        sendJson(out, 200, JSONObject().put("ok", true))
                    }
                    "/api/tuya/qr" -> handleTuyaQr(out, parseQuery(queryStr))
                    "/api/tuya/poll" -> handleTuyaPoll(out, parseQuery(queryStr))
                    "/api/sensor" -> handleSensor(out, parseQuery(queryStr))
                    "/api/light" -> sendJson(
                        out,
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("available", MainActivity.hasLightSensor)
                            .put("lux", MainActivity.ambientLux.toDouble())
                    )
                    "/api/location" -> handleLocation(out)
                    "/api/unihome/test" -> handleUniHomeTest(out, parseQuery(queryStr))
                    else -> serveStatic(out, path)
                }
            } catch (_: java.net.SocketTimeoutException) {
                // Idle keep-alive / speculative connection timed out; ignore safely
            } catch (_: java.io.EOFException) {
            } catch (e: Exception) {
                try {
                    sendJson(sock.getOutputStream(), 500, JSONObject().put("ok", false).put("error", e.message ?: "Server error"))
                } catch (_: Throwable) {}
            } catch (_: Throwable) {
            }
        }
    }

    private fun serveStatic(out: java.io.OutputStream, rawPath: String) {
        var p = when (rawPath) {
            "/", "" -> "index.html"
            "/settings" -> "settings.html"
            else -> rawPath.trimStart('/')
        }
        if (p.contains("..")) {
            sendResponse(out, 403, "text/plain", "Forbidden".toByteArray())
            return
        }
        try {
            val bytes = context.assets.open("web/$p").use { it.readBytes() }
            sendResponse(out, 200, mimeType(p), bytes)
        } catch (_: Exception) {
            sendResponse(out, 404, "text/plain", "Not Found".toByteArray())
        }
    }

    private fun getNetworkInfo(): JSONObject {
        val ip = getLocalIpv4() ?: "127.0.0.1"
        return JSONObject()
            .put("ok", true)
            .put("lanIp", ip)
            .put("port", port)
            .put("widgetUrl", "http://$ip:$port/")
            .put("settingsUrl", "http://$ip:$port/settings.html")
            .put("lanEnabled", true)
    }

    private fun getLocalIpv4(): String? {
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return null
            for (iface in ifaces) {
                if (!iface.isUp || iface.isLoopback) continue
                for (addr in iface.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val s = addr.hostAddress ?: continue
                        if (!s.startsWith("169.254.")) return s
                    }
                }
            }
        } catch (_: Exception) {}
        return null
    }

    @SuppressLint("MissingPermission")
    private fun handleLocation(out: java.io.OutputStream) {
        var bestLoc: Location? = null
        try {
            val hasFine = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            val hasCoarse = context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
            if (hasFine || hasCoarse) {
                val lm = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                val providers = listOf(
                    LocationManager.GPS_PROVIDER,
                    LocationManager.NETWORK_PROVIDER,
                    LocationManager.PASSIVE_PROVIDER
                )
                for (p in providers) {
                    val loc = try { lm.getLastKnownLocation(p) } catch (_: Exception) { null } ?: continue
                    if (bestLoc == null || loc.time > bestLoc!!.time) {
                        bestLoc = loc
                    }
                }
            }
        } catch (_: Exception) {}

        if (bestLoc != null) {
            val lat = bestLoc!!.latitude
            val lon = bestLoc!!.longitude
            var city = ""
            var region = ""

            // 1. Reverse-geocode with Android Geocoder
            try {
                @Suppress("DEPRECATION")
                val addrs = Geocoder(context, Locale("ru", "RU")).getFromLocation(lat, lon, 1)
                val a = addrs?.firstOrNull()
                if (a != null) {
                    city = (a.locality ?: a.subAdminArea ?: "").trim()
                    region = (a.adminArea ?: "").trim()
                    if (city.isBlank()) city = region
                }
            } catch (_: Exception) {}

            // 2. Fallback to OpenStreetMap Nominatim in Russian if Geocoder missed
            if (city.isBlank()) {
                try {
                    val nomUrl = "https://nominatim.openstreetmap.org/reverse?format=json&lat=$lat&lon=$lon&accept-language=ru&zoom=10"
                    val raw = httpRequest(nomUrl, "GET", mapOf("User-Agent" to "AuraDesk/$APP_VERSION"), null, 4000)
                    val addr = JSONObject(raw).optJSONObject("address")
                    if (addr != null) {
                        city = addr.optString("city", "")
                            .ifBlank { addr.optString("town", "") }
                            .ifBlank { addr.optString("village", "") }
                            .ifBlank { addr.optString("state", "") }
                            .trim()
                        region = addr.optString("state", "").trim()
                    }
                } catch (_: Exception) {}
            }

            sendJson(
                out,
                200,
                JSONObject()
                    .put("ok", true)
                    .put("latitude", Math.round(lat * 10000.0) / 10000.0)
                    .put("longitude", Math.round(lon * 10000.0) / 10000.0)
                    .put("city", city.ifBlank { "Моё местоположение" })
                    .put("region", region)
                    .put("source", "android-location")
            )
            return
        }

        // 3. Fallback to IP geolocation on the phone itself
        try {
            val raw = httpRequest("https://ipwho.is/?lang=ru", "GET", mapOf("User-Agent" to "AuraDesk/$APP_VERSION"), null, 5000)
            val obj = JSONObject(raw)
            if (obj.optBoolean("success", false)) {
                sendJson(
                    out,
                    200,
                    JSONObject()
                        .put("ok", true)
                        .put("latitude", Math.round(obj.optDouble("latitude") * 10000.0) / 10000.0)
                        .put("longitude", Math.round(obj.optDouble("longitude") * 10000.0) / 10000.0)
                        .put("city", obj.optString("city", "Моё местоположение"))
                        .put("region", obj.optString("region", ""))
                        .put("source", "ip")
                )
                return
            }
        } catch (_: Exception) {}

        sendJson(out, 200, JSONObject().put("ok", false).put("error", "Не удалось определить координаты. Включите Геолокацию в шторке смартфона."))
    }

    private fun handleUniHomeTest(out: java.io.OutputStream, qs: Map<String, String>) {
        val uhCfg = readConfig().optJSONObject("unihome") ?: JSONObject()
        val baseUrl = (qs["url"] ?: uhCfg.optString("url", "http://127.0.0.1:8788")).trim().trimEnd('/')
        val token = (qs["token"] ?: uhCfg.optString("token", "")).trim()
        val headers = if (token.isNotEmpty()) mapOf("X-UniHome-Token" to token) else emptyMap()
        try {
            val raw = httpRequest("$baseUrl/api/unihome/ping", "GET", headers, null, 4000)
            sendJsonRaw(out, 200, raw)
        } catch (e: Exception) {
            sendJson(out, 200, JSONObject().put("ok", false).put("error", e.message ?: "Нет связи с UniHome ($baseUrl)"))
        }
    }

    private fun getUpdateRepo(): String {
        val upd = readConfig().optJSONObject("updates") ?: JSONObject()
        return upd.optString("repo", "").trim().ifEmpty { GITHUB_REPO }
    }

    private fun getUpdateToken(): String {
        val upd = readConfig().optJSONObject("updates") ?: JSONObject()
        return upd.optString("token", "").trim()
    }

    private fun checkGithubUpdate(qs: Map<String, String> = emptyMap()): JSONObject {
        val repo = (qs["repo"] ?: "").trim().ifEmpty { getUpdateRepo() }
        val token = (qs["token"] ?: "").trim().ifEmpty { getUpdateToken() }
        return try {
            val headers = mutableMapOf(
                "User-Agent" to "AuraDesk/$APP_VERSION",
                "Accept" to "application/vnd.github.v3+json"
            )
            if (token.isNotEmpty()) {
                headers["Authorization"] = "Bearer $token"
            }
            val raw = httpRequest(
                "https://api.github.com/repos/$repo/releases/latest",
                "GET",
                headers,
                null
            )
            val rel = JSONObject(raw)
            val currentVer = getInstalledVersion()
            val latest = rel.optString("tag_name", "").trim().trimStart('v', 'V')
            val hasUpdate = compareVersions(latest, currentVer) > 0
            var apkUrl = ""
            var apkName = ""
            var apkSize = 0L
            val assets = rel.optJSONArray("assets") ?: JSONArray()
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                val name = a.optString("name", "")
                if (name.endsWith(".apk", ignoreCase = true)) {
                    val apiUrl = a.optString("url", "")
                    val browserUrl = a.optString("browser_download_url", "")
                    apkUrl = if (token.isNotEmpty() && apiUrl.isNotEmpty()) apiUrl else browserUrl
                    apkName = name
                    apkSize = a.optLong("size", 0L)
                    break
                }
            }
            JSONObject()
                .put("ok", true)
                .put("repo", repo)
                .put("hasToken", token.isNotEmpty())
                .put("currentVersion", currentVer)
                .put("latestVersion", latest)
                .put("updateAvailable", hasUpdate)
                .put("releaseUrl", rel.optString("html_url", ""))
                .put("apkUrl", apkUrl)
                .put("apkName", apkName)
                .put("apkSize", apkSize)
        } catch (e: Exception) {
            JSONObject()
                .put("ok", false)
                .put("repo", repo)
                .put("currentVersion", getInstalledVersion())
                .put("updateAvailable", false)
                .put("error", e.message)
        }
    }

    private fun handleUpdateInstall(out: java.io.OutputStream, bodyText: String) {
        val bodyObj = try {
            if (bodyText.isNotBlank()) JSONObject(bodyText) else JSONObject()
        } catch (_: Exception) {
            JSONObject()
        }
        var apkUrl = bodyObj.optString("apkUrl", "").trim()
        var apkSize = bodyObj.optLong("apkSize", 0L)
        val token = bodyObj.optString("token", "").trim().ifEmpty { getUpdateToken() }
        if (apkUrl.isEmpty() || apkSize <= 0L) {
            val info = checkGithubUpdate()
            if (apkUrl.isEmpty()) apkUrl = info.optString("apkUrl", "").trim()
            if (apkSize <= 0L) apkSize = info.optLong("apkSize", 0L)
        }
        if (apkUrl.isEmpty()) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "В последнем релизе GitHub не найден файл .apk"))
            return
        }
        OtaUpdater.startFromUrl(context, apkUrl, token, apkSize)
        sendJson(out, 200, JSONObject().put("ok", true).put("state", OtaUpdater.state))
    }

    private fun handleUpdateUpload(out: java.io.OutputStream, input: InputStream, contentLength: Int) {
        if (contentLength <= 0 || contentLength > 100 * 1024 * 1024) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Некорректный размер APK"))
            return
        }
        OtaUpdater.cleanupOldApks(context)
        val otaDir = File(context.cacheDir, "ota").apply { mkdirs() }
        val tmpFile = File(otaDir, "AuraDesk-upload.apk.tmp")
        val outFile = File(otaDir, "AuraDesk-upload.apk")
        java.io.FileOutputStream(tmpFile).use { fos ->
            val buf = ByteArray(32768)
            var remaining = contentLength
            while (remaining > 0) {
                val n = input.read(buf, 0, minOf(buf.size, remaining))
                if (n <= 0) break
                fos.write(buf, 0, n)
                remaining -= n
            }
            fos.flush()
        }
        if (outFile.exists()) outFile.delete()
        if (!tmpFile.renameTo(outFile)) {
            tmpFile.copyTo(outFile, overwrite = true)
            tmpFile.delete()
        }
        OtaUpdater.installApkFile(context.applicationContext, outFile)
        sendJson(out, 200, OtaUpdater.getStatusJson())
    }

    private fun compareVersions(a: String, b: String): Int {
        val pa = a.split(".").map { it.toIntOrNull() ?: 0 }
        val pb = b.split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(pa.size, pb.size)) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }

    private fun handleGeminiModels(out: java.io.OutputStream, qs: Map<String, String>) {
        val cfg = readConfig().optJSONObject("gemini") ?: JSONObject()
        val key = (qs["key"] ?: cfg.optString("apiKey", "")).trim()
        if (key.isEmpty()) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Укажите Gemini API Key"))
            return
        }
        val allowed = setOf(
            "gemini-3.8-live",
            "gemini-4-live",
            "gemini-3.1-flash-live-preview",
            "gemini-flash-lite-latest",
            "gemini-3-flash-preview"
        )
        val raw = httpRequest("https://generativelanguage.googleapis.com/v1beta/models?key=$key&pageSize=100", "GET", emptyMap(), null)
        val root = JSONObject(raw)
        val arr = root.optJSONArray("models") ?: JSONArray()
        val list = JSONArray()
        for (i in 0 until arr.length()) {
            val m = arr.getJSONObject(i)
            val id = m.optString("name", "").removePrefix("models/")
            if (id in allowed) {
                list.put(JSONObject().put("id", id).put("name", m.optString("displayName", id)))
            }
        }
        sendJson(out, 200, JSONObject().put("ok", true).put("models", list))
    }

    private fun handleGemini(out: java.io.OutputStream, bodyText: String) {
        val cfg = readConfig().optJSONObject("gemini") ?: JSONObject()
        val key = cfg.optString("apiKey", "").trim()
        val rawModel = cfg.optString("model", "gemini-flash-lite-latest").trim().ifEmpty { "gemini-flash-lite-latest" }
        val model = if (rawModel.contains("live")) "gemini-flash-lite-latest" else rawModel
        if (key.isEmpty()) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Не задан Gemini API Key"))
            return
        }
        val payload = JSONObject(bodyText)
        val genCfg = JSONObject().put("maxOutputTokens", 220)
        if (model == "gemini-3-flash-preview") {
            genCfg.put("thinkingConfig", JSONObject().put("thinkingLevel", "MINIMAL"))
        }
        val reqObj = JSONObject()
            .put("system_instruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", payload.optString("systemPrompt", "")))))
            .put("contents", payload.optJSONArray("contents") ?: JSONArray())
            .put("tools", JSONArray().put(JSONObject().put("google_search", JSONObject())))
            .put("generationConfig", genCfg)

        try {
            val resp = httpRequest(
                "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=$key",
                "POST",
                mapOf("Content-Type" to "application/json; charset=utf-8"),
                reqObj.toString().toByteArray(Charsets.UTF_8),
                20000
            )
            val gJson = JSONObject(resp)
            val reply = gJson.getJSONArray("candidates").getJSONObject(0).getJSONObject("content").getJSONArray("parts").getJSONObject(0).getString("text")
            sendJson(out, 200, JSONObject().put("ok", true).put("reply", reply))
        } catch (e: Exception) {
            sendJson(out, 502, JSONObject().put("ok", false).put("error", e.message ?: "Gemini API error"))
        }
    }

    private fun handleGeminiTts(out: java.io.OutputStream, bodyText: String) {
        val cfg = readConfig().optJSONObject("gemini") ?: JSONObject()
        val key = cfg.optString("apiKey", "").trim()
        if (key.isEmpty()) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Не задан Gemini API Key"))
            return
        }
        val payload = JSONObject(bodyText)
        val text = payload.optString("text", "").trim()
        val voice = payload.optString("voice", cfg.optString("voice", "Aoede")).trim().ifEmpty { "Aoede" }
        if (text.isEmpty()) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Empty text"))
            return
        }
        val reqBytes = JSONObject()
            .put("contents", JSONArray().put(
                JSONObject().put("parts", JSONArray().put(JSONObject().put("text", text)))
            ))
            .put("generationConfig", JSONObject()
                .put("responseModalities", JSONArray().put("AUDIO"))
                .put("speechConfig", JSONObject().put("voiceConfig",
                    JSONObject().put("prebuiltVoiceConfig", JSONObject().put("voiceName", voice))
                ))
            ).toString().toByteArray(Charsets.UTF_8)

        val ttsCandidates = listOf("gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-3.1-flash-tts-preview")
        var lastErr: Exception? = null
        for (ttsModel in ttsCandidates) {
            try {
                val resp = httpRequest(
                    "https://generativelanguage.googleapis.com/v1beta/models/$ttsModel:generateContent?key=$key",
                    "POST",
                    mapOf("Content-Type" to "application/json; charset=utf-8"),
                    reqBytes,
                    12000
                )
                val gJson = JSONObject(resp)
                val inline = gJson.getJSONArray("candidates").getJSONObject(0)
                    .getJSONObject("content").getJSONArray("parts").getJSONObject(0)
                    .getJSONObject("inlineData")
                val mime = inline.optString("mimeType", "").lowercase()
                val rawAudio = Base64.getDecoder().decode(inline.getString("data"))
                val wav = if (mime.contains("wav") || (rawAudio.size > 4 && rawAudio[0] == 'R'.code.toByte() && rawAudio[1] == 'I'.code.toByte())) {
                    rawAudio
                } else {
                    pcm16ToWav(rawAudio, 24000, 1)
                }
                sendResponse(out, 200, "audio/wav", wav)
                return
            } catch (e: Exception) {
                lastErr = e
            }
        }
        sendJson(out, 502, JSONObject().put("ok", false).put("error", lastErr?.message ?: "Gemini TTS error"))
    }

    private fun pcm16ToWav(pcm: ByteArray, sampleRate: Int, channels: Int): ByteArray {
        val byteRate = sampleRate * channels * 2
        val totalDataLen = pcm.size + 36
        val bb = ByteBuffer.allocate(44 + pcm.size).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        bb.put("RIFF".toByteArray(Charsets.US_ASCII))
        bb.putInt(totalDataLen)
        bb.put("WAVE".toByteArray(Charsets.US_ASCII))
        bb.put("fmt ".toByteArray(Charsets.US_ASCII))
        bb.putInt(16) // PCM chunk size
        bb.putShort(1.toShort()) // PCM format
        bb.putShort(channels.toShort())
        bb.putInt(sampleRate)
        bb.putInt(byteRate)
        bb.putShort((channels * 2).toShort())
        bb.putShort(16.toShort())
        bb.put("data".toByteArray(Charsets.US_ASCII))
        bb.putInt(pcm.size)
        bb.put(pcm)
        return bb.array()
    }

    private fun handleTuyaStatus(out: java.io.OutputStream) {
        if (!tuyaSessionFile.exists()) {
            sendJson(out, 200, JSONObject().put("connected", false))
            return
        }
        val s = JSONObject(tuyaSessionFile.readText(Charsets.UTF_8))
        if (s.optString("accessToken").isNotEmpty()) {
            sendJson(out, 200, JSONObject().put("connected", true).put("username", s.optString("username")).put("endpoint", s.optString("endpoint")))
        } else {
            sendJson(out, 200, JSONObject().put("connected", false))
        }
    }

    private fun handleTuyaQr(out: java.io.OutputStream, qs: Map<String, String>) {
        val uc = (qs["userCode"] ?: "").trim()
        if (uc.isEmpty()) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Введите Код пользователя"))
            return
        }
        val u = "$TUYA_LOGIN_BASE/v1.0/m/life/home-assistant/qrcode/tokens?clientid=$TUYA_CLIENT_ID&usercode=${URLEncoder.encode(uc, "UTF-8")}&schema=haauthorize"
        val j = JSONObject(httpRequest(u, "POST", mapOf("Content-Type" to "application/json"), ByteArray(0)))
        if (!j.optBoolean("success", false)) {
            sendJson(out, 400, JSONObject().put("ok", false).put("error", "Tuya (${j.optString("code")}): ${j.optString("msg")}"))
            return
        }
        val tok = j.getJSONObject("result").getString("qrcode")
        sendJson(out, 200, JSONObject().put("ok", true).put("qrToken", tok).put("qrContent", "tuyaSmart--qrLogin?token=$tok"))
    }

    private fun handleTuyaPoll(out: java.io.OutputStream, qs: Map<String, String>) {
        val uc = (qs["userCode"] ?: "").trim()
        val tok = (qs["qrToken"] ?: "").trim()
        val u = "$TUYA_LOGIN_BASE/v1.0/m/life/home-assistant/qrcode/tokens/${URLEncoder.encode(tok, "UTF-8")}?clientid=$TUYA_CLIENT_ID&usercode=${URLEncoder.encode(uc, "UTF-8")}"
        val j = JSONObject(httpRequest(u, "GET", emptyMap(), null))
        if (!j.optBoolean("success", false) || !j.has("result") || j.isNull("result")) {
            sendJson(out, 200, JSONObject().put("ok", true).put("confirmed", false))
            return
        }
        val sr = j.getJSONObject("result")
        val now = System.currentTimeMillis()
        val exp = sr.optLong("expire_time", 7200L)
        val sess = JSONObject()
            .put("userCode", uc)
            .put("endpoint", sr.optString("endpoint").trimEnd('/'))
            .put("terminalId", sr.optString("terminal_id"))
            .put("uid", sr.optString("uid"))
            .put("accessToken", sr.optString("access_token"))
            .put("refreshToken", sr.optString("refresh_token"))
            .put("expireAtMs", now + exp * 1000L)
            .put("username", sr.optString("username"))
        tuyaSessionFile.writeText(sess.toString(2), Charsets.UTF_8)
        tuyaCacheJson = null
        sendJson(out, 200, JSONObject().put("ok", true).put("confirmed", true).put("username", sr.optString("username")))
    }

    private fun handleSensor(out: java.io.OutputStream, qs: Map<String, String>) {
        val cfg = readConfig().optJSONObject("sensor") ?: JSONObject()
        val mode = qs["mode"] ?: cfg.optString("mode", "tuya-sharing")

        if (mode == "tuya-sharing") {
            val now = System.currentTimeMillis()
            val cached = tuyaCacheJson
            if (cached != null && now - tuyaCacheAt < 10000L) {
                sendJsonRaw(out, 200, cached)
                return
            }
            if (!tuyaSessionFile.exists()) {
                sendJson(out, 200, JSONObject().put("ok", false).put("mode", "tuya-sharing").put("error", "Tuya Sharing не подключён. Отсканируйте QR-код в настройках."))
                return
            }
            val sess = ensureFreshTuyaSession(JSONObject(tuyaSessionFile.readText(Charsets.UTF_8)))
            val homesResp = invokeTuyaSharing(sess, "GET", "/v1.0/m/life/users/homes", null)
            val homes = homesResp.optJSONArray("result") ?: JSONArray()
            val targetId = qs["deviceId"] ?: cfg.optString("deviceId", "")
            var matched: JSONObject? = null
            var fallback: JSONObject? = null
            for (i in 0 until homes.length()) {
                val ownerId = homes.getJSONObject(i).optString("ownerId", "")
                if (ownerId.isEmpty()) continue
                val devsResp = invokeTuyaSharing(sess, "GET", "/v1.0/m/life/ha/home/devices", JSONObject().put("homeId", ownerId))
                val devs = devsResp.optJSONArray("result") ?: continue
                for (j in 0 until devs.length()) {
                    val d = devs.getJSONObject(j)
                    if (targetId.isNotEmpty() && d.optString("id") == targetId) { matched = d; break }
                    if (fallback == null) {
                        val st = d.optJSONArray("status")
                        if (st != null) {
                            for (k in 0 until st.length()) {
                                if (st.getJSONObject(k).optString("code") in listOf("va_temperature", "temp_current")) {
                                    fallback = d; break
                                }
                            }
                        }
                    }
                }
                if (matched != null) break
            }
            val dev = matched ?: fallback
            if (dev == null) {
                sendJson(out, 200, JSONObject().put("ok", false).put("mode", "tuya-sharing").put("error", "Датчик температуры не найден в аккаунте Tuya."))
                return
            }
            var temp: Double? = null
            var hum: Double? = null
            val stArr = dev.optJSONArray("status") ?: JSONArray()
            for (k in 0 until stArr.length()) {
                val st = stArr.getJSONObject(k)
                val code = st.optString("code")
                if (code in listOf("va_temperature", "temp_current") && !st.isNull("value")) {
                    val raw = st.optDouble("value", Double.NaN)
                    if (!raw.isNaN()) temp = if (raw > 80 || raw < -40) raw / 10.0 else raw
                } else if (code in listOf("va_humidity", "humidity_value") && !st.isNull("value")) {
                    val rawH = st.optDouble("value", Double.NaN)
                    if (!rawH.isNaN()) hum = rawH
                }
            }
            val resObj = JSONObject()
                .put("ok", temp != null)
                .put("mode", "tuya-sharing")
                .put("deviceId", dev.optString("id"))
                .put("deviceName", dev.optString("name"))
                .put("online", dev.optBoolean("online", false))
                .put("temperature", temp)
                .put("humidity", hum)
            val jsonStr = resObj.toString()
            tuyaCacheJson = jsonStr
            tuyaCacheAt = now
            sendJsonRaw(out, 200, jsonStr)
            return
        }

        if (mode == "tuya-local") {
            val ip = qs["ip"] ?: cfg.optString("ip", "192.168.1.66")
            val portNum = (qs["port"]?.toIntOrNull()) ?: cfg.optInt("port", 6668)
            val devId = qs["deviceId"] ?: cfg.optString("deviceId", "")
            val locKey = qs["localKey"] ?: cfg.optString("localKey", "")
            if (devId.isEmpty() || locKey.length != 16) {
                sendJson(out, 200, JSONObject().put("ok", false).put("mode", "tuya-local").put("error", "Укажите Device ID и 16-значный Local Key или используйте Tuya Sharing QR."))
                return
            }
            val dpsObj = queryTuyaLocal(ip, portNum, devId, locKey)
            val dps = dpsObj.optJSONObject("dps") ?: JSONObject()
            var temp: Double? = null
            var hum: Double? = null
            for (tk in listOf(cfg.optString("tempKey"), "1", "101", "va_temperature", "temp_current")) {
                if (tk.isNotEmpty() && dps.has(tk)) {
                    val raw = dps.optDouble(tk, Double.NaN)
                    if (!raw.isNaN()) { temp = if (raw > 80 || raw < -40) raw / 10.0 else raw; break }
                }
            }
            for (hk in listOf(cfg.optString("humidityKey"), "2", "102", "va_humidity", "humidity_value")) {
                if (hk.isNotEmpty() && dps.has(hk)) {
                    val rawH = dps.optDouble(hk, Double.NaN)
                    if (!rawH.isNaN()) { hum = rawH; break }
                }
            }
            sendJson(out, 200, JSONObject().put("ok", temp != null).put("mode", "tuya-local").put("temperature", temp).put("humidity", hum))
            return
        }

        // HTTP JSON fallback
        val ip = cfg.optString("ip", "192.168.1.66")
        val pNum = cfg.optInt("port", 80)
        val pathPart = cfg.optString("path", "/").let { if (it.startsWith("/")) it else "/$it" }
        val targetUrl = qs["url"] ?: "http://$ip${if (pNum != 80) ":$pNum" else ""}$pathPart"
        val raw = httpRequest(targetUrl, "GET", emptyMap(), null)
        val j = JSONObject(raw)
        val tk = qs["tempKey"] ?: cfg.optString("tempKey", "temperature")
        val hk = qs["humidityKey"] ?: cfg.optString("humidityKey", "humidity")
        val t = if (j.has(tk)) j.optDouble(tk) else null
        val h = if (j.has(hk)) j.optDouble(hk) else null
        sendJson(out, 200, JSONObject().put("ok", t != null).put("temperature", t).put("humidity", h).put("raw", raw.take(300)))
    }

    private fun ensureFreshTuyaSession(sess: JSONObject): JSONObject {
        val now = System.currentTimeMillis()
        if (sess.optLong("expireAtMs", 0L) - 60000L > now) return sess
        val rt = sess.getString("refreshToken")
        val resp = invokeTuyaSharing(sess, "GET", "/v1.0/m/token/$rt", null)
        val res = resp.optJSONObject("result") ?: return sess
        val exp = res.optLong("expireTime", res.optLong("expire_time", 7200L))
        sess.put("accessToken", res.optString("accessToken", res.optString("access_token", sess.getString("accessToken"))))
        sess.put("refreshToken", res.optString("refreshToken", res.optString("refresh_token", rt)))
        sess.put("expireAtMs", now + exp * 1000L)
        tuyaSessionFile.writeText(sess.toString(2), Charsets.UTF_8)
        return sess
    }

    private fun invokeTuyaSharing(sess: JSONObject, method: String, path: String, params: JSONObject?): JSONObject {
        val rid = UUID.randomUUID().toString()
        val rt = sess.getString("refreshToken")
        val hashKey = md5Hex(rid + rt)
        val secret = hmacSha256Hex(rid, hashKey).take(16)
        var queryEnc = ""
        var url = sess.getString("endpoint").trimEnd('/') + path
        if (params != null) {
            queryEnc = aesGcmEncrypt(params.toString(), secret)
            url += "?encdata=" + URLEncoder.encode(queryEnc, "UTF-8")
        }
        val t = System.currentTimeMillis().toString()
        val access = sess.optString("accessToken", "")
        val signSb = StringBuilder("X-appKey=$TUYA_CLIENT_ID||X-requestId=$rid||X-time=$t")
        if (access.isNotEmpty()) signSb.append("||X-token=$access")
        if (queryEnc.isNotEmpty()) signSb.append(queryEnc)
        val sign = hmacSha256Hex(hashKey, signSb.toString())

        val headers = mutableMapOf(
            "X-appKey" to TUYA_CLIENT_ID,
            "X-requestId" to rid,
            "X-sid" to "",
            "X-time" to t,
            "X-sign" to sign
        )
        if (access.isNotEmpty()) headers["X-token"] = access
        val root = JSONObject(httpRequest(url, method, headers, null))
        if (!root.optBoolean("success", false)) {
            throw IllegalStateException("Tuya (${root.optString("code")}): ${root.optString("msg")}")
        }
        val encRes = root.optString("result", "")
        if (encRes.isNotEmpty() && !root.isNull("result") && root.get("result") is String) {
            val plain = aesGcmDecrypt(encRes, secret)
            root.put("result", if (plain.trim().startsWith("[")) JSONArray(plain) else JSONObject(plain))
        }
        return root
    }

    private fun queryTuyaLocal(ip: String, port: Int, deviceId: String, localKey: String): JSONObject {
        val keyBytes = localKey.toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"))
        val payload = "{\"gwId\":\"$deviceId\",\"devId\":\"$deviceId\"}".toByteArray(Charsets.UTF_8)
        val enc = cipher.doFinal(payload)
        val pktLen = enc.size + 8
        val bb = ByteBuffer.allocate(16 + enc.size + 8)
        bb.putInt(0x000055AA)
        bb.putInt(1)
        bb.putInt(0x0A)
        bb.putInt(pktLen)
        bb.put(enc)
        val crc = CRC32()
        crc.update(bb.array(), 0, 16 + enc.size)
        bb.putInt(crc.value.toInt())
        bb.putInt(0x0000AA55)

        Socket().use { s ->
            s.connect(InetSocketAddress(ip, port), 1500)
            s.soTimeout = 2000
            s.getOutputStream().write(bb.array())
            val buf = ByteArray(4096)
            val n = s.getInputStream().read(buf)
            if (n < 28) throw IllegalStateException("Short Tuya response")
            var startIdx = 20
            if (n > 35 && buf[20] == 0x33.toByte() && buf[21] == 0x2E.toByte() && buf[22] == 0x33.toByte()) {
                startIdx = 35
            }
            val decCipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
            decCipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"))
            val plain = decCipher.doFinal(buf, startIdx, (n - 8) - startIdx)
            return JSONObject(String(plain, Charsets.UTF_8))
        }
    }

    private fun aesGcmEncrypt(rawJson: String, secret: String): String {
        val nonce = (1..12).map { NONCE_CHARS[secureRandom.nextInt(NONCE_CHARS.length)] }.joinToString("")
        val nonceBytes = nonce.toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "AES"), GCMParameterSpec(128, nonceBytes))
        val ct = cipher.doFinal(rawJson.toByteArray(Charsets.UTF_8))
        val enc = Base64.getEncoder()
        return enc.encodeToString(nonceBytes) + enc.encodeToString(ct)
    }

    private fun aesGcmDecrypt(b64: String, secret: String): String {
        val raw = Base64.getDecoder().decode(b64)
        val nonce = raw.copyOfRange(0, 12)
        val ct = raw.copyOfRange(12, raw.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "AES"), GCMParameterSpec(128, nonce))
        return String(cipher.doFinal(ct), Charsets.UTF_8)
    }

    private fun md5Hex(s: String): String =
        MessageDigest.getInstance("MD5").digest(s.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    private fun hmacSha256Hex(key: String, msg: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return mac.doFinal(msg.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    private fun httpRequest(urlStr: String, method: String, headers: Map<String, String>, body: ByteArray?, readTimeoutMs: Int = 15000): String {
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 10000
        conn.readTimeout = readTimeoutMs
        headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
        if (body != null) {
            conn.doOutput = true
            conn.outputStream.use { it.write(body) }
        }
        val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        if (conn.responseCode !in 200..299) {
            throw IllegalStateException("HTTP ${conn.responseCode}: ${text.take(200)}")
        }
        return text
    }

    private fun parseQuery(q: String): Map<String, String> {
        if (q.isEmpty()) return emptyMap()
        return q.split("&").mapNotNull {
            val idx = it.indexOf('=')
            if (idx < 0) null
            else URLDecoder.decode(it.substring(0, idx), "UTF-8") to URLDecoder.decode(it.substring(idx + 1), "UTF-8")
        }.toMap()
    }

    private fun readLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b == -1) return if (baos.size() == 0) null else baos.toString("UTF-8")
            if (b == '\n'.code) break
            if (b != '\r'.code) baos.write(b)
        }
        return baos.toString("UTF-8")
    }

    private fun mimeType(name: String): String = when {
        name.endsWith(".html") -> "text/html; charset=utf-8"
        name.endsWith(".css") -> "text/css; charset=utf-8"
        name.endsWith(".js") -> "application/javascript; charset=utf-8"
        name.endsWith(".json") -> "application/json; charset=utf-8"
        name.endsWith(".svg") -> "image/svg+xml"
        name.endsWith(".png") -> "image/png"
        else -> "application/octet-stream"
    }

    private fun sendJson(out: java.io.OutputStream, status: Int, obj: JSONObject) =
        sendJsonRaw(out, status, obj.toString())

    private fun sendJsonRaw(out: java.io.OutputStream, status: Int, raw: String) =
        sendResponse(out, status, "application/json; charset=utf-8", raw.toByteArray(Charsets.UTF_8))

    private fun sendResponse(out: java.io.OutputStream, status: Int, contentType: String, body: ByteArray) {
        val header = buildString {
            append("HTTP/1.1 $status OK\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Cache-Control: no-store\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(header.toByteArray(Charsets.US_ASCII))
        if (body.isNotEmpty()) out.write(body)
        out.flush()
    }
}
