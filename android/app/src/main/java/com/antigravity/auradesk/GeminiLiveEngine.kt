package com.antigravity.auradesk

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.util.Log
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import org.vosk.android.StorageService
import java.io.File
import java.util.Locale
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt

class GeminiLiveEngine(
    private val context: Context,
    private val onUiState: (mode: String, subtitle: String, replyText: String) -> Unit,
    private val requestLiveContextJs: ((String) -> Unit) -> Unit
) {
    companion object {
        private const val TAG = "AuraLive"
        private const val SAMPLE_RATE_IN = 16000
        private const val SAMPLE_RATE_OUT = 24000
        private const val FRAME_BYTES_IN = 1600 // 50ms at 16kHz PCM16 mono
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val playExecutor = Executors.newSingleThreadExecutor()
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val configFile = File(context.filesDir, "config.json")

    @Volatile private var voskModel: Model? = null
    @Volatile private var wakeEnabled = true
    @Volatile private var engineRunning = false
    @Volatile private var inLiveMode = false
    @Volatile private var wsSetupReady = false
    @Volatile private var webSocket: WebSocket? = null

    private var recordThread: Thread? = null
    private var audioTrack: AudioTrack? = null
    private var wakeChimeTrack: AudioTrack? = null
    @Volatile private var playbackDoneAtMs = 0L
    @Volatile private var modelTurnPending = false
    @Volatile private var followUpDeadlineMs = 0L
    @Volatile private var ambientRms = 140.0
    private var agcGain = 2.5

    private val preSetupAudioQueue = ConcurrentLinkedQueue<ByteArray>()
    private val currentReplySb = StringBuilder()
    private val currentUserSb = StringBuilder()

    private val wakeRegexes = listOf(
        Regex("(?:^|\\s)(?:привет|приветик|эй|слушай|окей|ок)\\s+(?:гемени|джемини|жемини|гемини|гимини|джимини|джимми|гений|гена|имени|к\\s+имени|же\\s+мне|темени|семени|gemini)", RegexOption.IGNORE_CASE),
        Regex("(?:^|\\s)(?:гемени|джемини|жемини|гемини|гимини|джимини|джимми|gemini)\\s+(?:привет|слушай)", RegexOption.IGNORE_CASE)
    )

    private val stopRegex = Regex("^(?:стоп|хватит|отмена|всё|все|достаточно|закройся|спасибо\\s+всё|спасибо\\s+все|отбой)[.!?]*$", RegexOption.IGNORE_CASE)

    fun start() {
        if (engineRunning) return
        engineRunning = true
        initAudioTrack()
        StorageService.unpack(
            context,
            "model-ru",
            "model",
            { model ->
                Log.i(TAG, "Vosk model unpacked & ready")
                voskModel = model
                startAudioLoop()
            },
            { e ->
                Log.e(TAG, "Vosk unpack error: ${e.message}")
                startAudioLoop()
            }
        )
    }

    fun setWakeWordEnabled(enabled: Boolean) {
        wakeEnabled = enabled
    }

    fun isLiveActive(): Boolean = inLiveMode

    fun triggerManualOrToggle() {
        if (inLiveMode) {
            closeLiveSession(toIdle = true)
        } else {
            activateLiveSession()
        }
    }

    fun stopAll() {
        engineRunning = false
        closeLiveSession(toIdle = false)
        try { recordThread?.interrupt() } catch (_: Exception) {}
        recordThread = null
        playExecutor.execute {
            try { audioTrack?.stop(); audioTrack?.release() } catch (_: Exception) {}
            audioTrack = null
            try { wakeChimeTrack?.stop(); wakeChimeTrack?.release() } catch (_: Exception) {}
            wakeChimeTrack = null
        }
        try { voskModel?.close() } catch (_: Exception) {}
    }

    private fun initAudioTrack() {
        playExecutor.execute {
            try {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val fmt = AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE_OUT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()

                val minBuf = AudioTrack.getMinBufferSize(
                    SAMPLE_RATE_OUT,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                ).coerceAtLeast(4800)

                audioTrack = AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(fmt)
                    .setBufferSizeInBytes(minBuf)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build().apply { play() }

                // Pre-build crisp 240ms Gemini-style ascending two-note activation chime in MODE_STATIC
                // (plays in <5ms from hardware mixer, never waits for streaming buffer!)
                val chimeSamples = (SAMPLE_RATE_OUT * 0.24).toInt()
                val chimePcm = ByteArray(chimeSamples * 2)
                val split = (chimeSamples * 0.42).toInt()
                for (i in 0 until chimeSamples) {
                    val t = i.toDouble() / SAMPLE_RATE_OUT
                    val (freq, localPos, localLen) = if (i < split) {
                        Triple(587.33, i.toDouble(), split.toDouble()) // D5
                    } else {
                        Triple(880.0, (i - split).toDouble(), (chimeSamples - split).toDouble()) // A5
                    }
                    val attack = (localPos / (SAMPLE_RATE_OUT * 0.012)).coerceAtMost(1.0)
                    val decay = kotlin.math.exp(-3.2 * localPos / localLen)
                    val env = attack * decay * 0.65
                    val wave = sin(2.0 * PI * freq * t) * 0.82 + sin(2.0 * PI * (freq * 2.0) * t) * 0.18
                    val v = (wave * env * Short.MAX_VALUE).toInt().coerceIn(-32767, 32767)
                    chimePcm[i * 2] = (v and 0xFF).toByte()
                    chimePcm[i * 2 + 1] = ((v shr 8) and 0xFF).toByte()
                }

                wakeChimeTrack = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                    .setAudioFormat(fmt)
                    .setBufferSizeInBytes(chimePcm.size)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build().apply {
                        write(chimePcm, 0, chimePcm.size)
                    }
            } catch (e: Exception) {
                Log.e(TAG, "AudioTrack init error: ${e.message}")
            }
        }
    }

    private fun playSoftWakePop() {
        playExecutor.execute {
            val chime = wakeChimeTrack ?: return@execute
            try {
                if (chime.playState == AudioTrack.PLAYSTATE_PLAYING) {
                    chime.stop()
                }
                chime.reloadStaticData()
                chime.play()
            } catch (e: Exception) {
                Log.e(TAG, "Wake chime play error: ${e.message}")
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioLoop() {
        if (recordThread != null) return
        recordThread = Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE_IN,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(FRAME_BYTES_IN * 4)

            val recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE_IN,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf
                )
            } catch (e: Exception) {
                Log.e(TAG, "AudioRecord open failed: ${e.message}")
                return@Thread
            }

            var aec: AcousticEchoCanceler? = null
            var ns: NoiseSuppressor? = null
            var hwAgc: AutomaticGainControl? = null
            try {
                if (AcousticEchoCanceler.isAvailable()) {
                    aec = AcousticEchoCanceler.create(recorder.audioSessionId)?.apply { enabled = true }
                }
                if (NoiseSuppressor.isAvailable()) {
                    ns = NoiseSuppressor.create(recorder.audioSessionId)?.apply { enabled = true }
                }
                if (AutomaticGainControl.isAvailable()) {
                    hwAgc = AutomaticGainControl.create(recorder.audioSessionId)?.apply { enabled = true }
                }
            } catch (_: Exception) {}

            var voskRec: Recognizer? = null
            try {
                voskModel?.let { voskRec = Recognizer(it, SAMPLE_RATE_IN.toFloat()) }
            } catch (_: Exception) {}

            val buf = ByteArray(FRAME_BYTES_IN)
            try {
                recorder.startRecording()
                Log.i(TAG, "Unified 16kHz AudioRecord loop active (MIC far-field, Vosk=${voskRec != null}, hwAGC=${hwAgc?.enabled}, AEC=${aec?.enabled})")

                while (engineRunning && !Thread.currentThread().isInterrupted) {
                    val n = recorder.read(buf, 0, buf.size)
                    if (n <= 0) continue

                    val now = System.currentTimeMillis()
                    val rawRms = computeRms(buf, n)
                    // Adaptive far-field software AGC (1.5x..4.5x boost for distant speech)
                    val targetGain = if (rawRms > ambientRms * 1.25) {
                        (3400.0 / rawRms.coerceAtLeast(180.0)).coerceIn(1.5, 4.5)
                    } else {
                        2.4
                    }
                    agcGain = agcGain * 0.7 + targetGain * 0.3
                    applyGainInPlace(buf, n, agcGain)

                    if (!inLiveMode) {
                        // Smoothly track room ambient noise floor while idle
                        ambientRms = ambientRms * 0.985 + rawRms * 0.015
                        if (!wakeEnabled || voskRec == null) continue

                        val isFinal = voskRec!!.acceptWaveForm(buf, n)
                        val jsonStr = if (isFinal) voskRec!!.result else voskRec!!.partialResult
                        if (!jsonStr.isNullOrEmpty()) {
                            val obj = try { JSONObject(jsonStr) } catch (_: Exception) { null }
                            val text = (if (isFinal) obj?.optString("text") else obj?.optString("partial"))?.trim().orEmpty()
                            if (text.isNotEmpty() && matchesWake(text)) {
                                Log.i(TAG, "INSTANT WAKE! text='$text' (final=$isFinal)")
                                voskRec!!.reset()
                                activateLiveSession()
                            }
                        }
                    } else {
                        // LIVE MODE: Check follow-up silence deadline when not playing audio
                        val isPlaying = now < playbackDoneAtMs + 220L
                        if (!isPlaying && !modelTurnPending && followUpDeadlineMs > 0L) {
                            // If user's voice energy rises above room noise floor (even from afar), extend deadline
                            val speechThreshold = (ambientRms * 1.85).coerceIn(220.0, 1400.0)
                            if (rawRms > speechThreshold) {
                                followUpDeadlineMs = maxOf(followUpDeadlineMs, now + 4500L)
                            } else if (now > followUpDeadlineMs) {
                                Log.i(TAG, "Smart-speaker silence window expired -> closing Live session")
                                closeLiveSession(toIdle = true)
                                continue
                            }
                        }

                        // Gate mic while speaker is actively playing Gemini's voice to prevent self-echo interruption
                        if (isPlaying) continue

                        val chunk = buf.copyOf(n)
                        if (!wsSetupReady) {
                            if (preSetupAudioQueue.size < 60) {
                                preSetupAudioQueue.offer(chunk)
                            }
                        } else {
                            sendPcmChunk(chunk)
                        }
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Audio loop error: ${e.message}")
            } finally {
                try { voskRec?.close() } catch (_: Exception) {}
                try { aec?.release() } catch (_: Exception) {}
                try { ns?.release() } catch (_: Exception) {}
                try { hwAgc?.release() } catch (_: Exception) {}
                try { recorder.stop(); recorder.release() } catch (_: Exception) {}
            }
        }, "AuraVoiceEngine").apply { start() }
    }

    private fun applyGainInPlace(bytes: ByteArray, len: Int, gain: Double) {
        val count = len / 2
        for (i in 0 until count) {
            val s = ((bytes[i * 2 + 1].toInt() shl 8) or (bytes[i * 2].toInt() and 0xFF)).toShort().toDouble()
            val boosted = (s * gain).toInt().coerceIn(-32767, 32767)
            bytes[i * 2] = (boosted and 0xFF).toByte()
            bytes[i * 2 + 1] = ((boosted shr 8) and 0xFF).toByte()
        }
    }

    private fun computeRms(bytes: ByteArray, len: Int): Double {
        var sum = 0.0
        val count = len / 2
        if (count == 0) return 0.0
        for (i in 0 until count) {
            val s = ((bytes[i * 2 + 1].toInt() shl 8) or (bytes[i * 2].toInt() and 0xFF)).toShort().toDouble()
            sum += s * s
        }
        return sqrt(sum / count)
    }

    private fun matchesWake(raw: String): Boolean {
        val norm = raw.lowercase(Locale("ru", "RU")).replace("\\s+".toRegex(), " ").trim()
        return wakeRegexes.any { it.containsMatchIn(norm) }
    }

    private fun activateLiveSession() {
        if (inLiveMode) return
        inLiveMode = true
        wsSetupReady = false
        modelTurnPending = false
        preSetupAudioQueue.clear()
        currentReplySb.setLength(0)
        currentUserSb.setLength(0)
        // Initial 8s window for user to ask their first question after hearing the chime
        followUpDeadlineMs = System.currentTimeMillis() + 8000L

        playSoftWakePop()
        notifyUi("listening", "Слушаю…", "")

        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        @Suppress("DEPRECATION")
        am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)

        requestLiveContextJs { liveCtx ->
            connectLiveWebSocket(liveCtx)
        }
    }

    private fun connectLiveWebSocket(systemPrompt: String, enableSearchTool: Boolean = true) {
        if (!inLiveMode) return
        val cfg = try { JSONObject(configFile.readText(Charsets.UTF_8)).optJSONObject("gemini") } catch (_: Exception) { null } ?: JSONObject()
        val apiKey = cfg.optString("apiKey", "").trim()
        if (apiKey.isEmpty()) {
            notifyUi("speaking", "Не задан Gemini API Key", "Укажите ключ во вкладке Gemini")
            mainHandler.postDelayed({ closeLiveSession(toIdle = true) }, 4000L)
            return
        }

        val rawModel = cfg.optString("model", "gemini-3.8-live").trim()
        val liveModel = if (rawModel.contains("live") || rawModel.contains("native-audio")) {
            rawModel.removePrefix("models/")
        } else {
            "gemini-3.8-live"
        }
        val validVoices = setOf("Aoede", "Zephyr", "Leda", "Kore", "Puck", "Charon", "Fenrir", "Orus")
        val voice = cfg.optString("voice", "Aoede").let { if (it in validVoices) it else "Aoede" }
        val continuous = cfg.optBoolean("continuousDialog", true)
        val speakReplies = cfg.optBoolean("speakReplies", true)

        val url = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=$apiKey"
        val req = Request.Builder().url(url).build()

        webSocket = httpClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!inLiveMode) { webSocket.close(1000, "closed"); return }
                val setupInner = JSONObject()
                    .put("model", "models/$liveModel")
                    .put("generationConfig", JSONObject()
                        .put("responseModalities", JSONArray().put(if (speakReplies) "AUDIO" else "TEXT"))
                        .put("speechConfig", JSONObject().put("voiceConfig",
                            JSONObject().put("prebuiltVoiceConfig", JSONObject().put("voiceName", voice))
                        ))
                    )
                    .put("systemInstruction", JSONObject().put("parts",
                        JSONArray().put(JSONObject().put("text", systemPrompt))
                    ))
                    .put("outputAudioTranscription", JSONObject())
                    .put("inputAudioTranscription", JSONObject())
                if (enableSearchTool) {
                    val fnSearch = JSONObject()
                        .put("name", "web_search")
                        .put("description", "Search the internet for current news, movies in cinema, schedules, prices, exchange rates, events, or any up-to-date information.")
                        .put("parameters", JSONObject()
                            .put("type", "OBJECT")
                            .put("properties", JSONObject()
                                .put("query", JSONObject()
                                    .put("type", "STRING")
                                    .put("description", "Search query in Russian")
                                )
                            )
                            .put("required", JSONArray().put("query"))
                        )
                    val fnSmartControl = JSONObject()
                        .put("name", "smart_home_control")
                        .put("description", "Control smart home devices and scenarios in UniHome (lights, sockets, AC, boiler, vacuum, TV, speakers, Yandex Alice scenarios) across Наш дом, Дача, Мама.")
                        .put("parameters", JSONObject()
                            .put("type", "OBJECT")
                            .put("properties", JSONObject()
                                .put("action", JSONObject()
                                    .put("type", "STRING")
                                    .put("description", "One of: turn_on, turn_off, set_temperature, set_brightness, set_volume, run_scenario, status")
                                )
                                .put("target", JSONObject()
                                    .put("type", "STRING")
                                    .put("description", "Device name, room, category or scenario name in Russian, e.g. 'свет на кухне', 'кондиционер', 'я ушёл'")
                                )
                                .put("value", JSONObject()
                                    .put("type", "STRING")
                                    .put("description", "Optional numeric value for temperature (C), brightness (%), or volume (%)")
                                )
                                .put("home", JSONObject()
                                    .put("type", "STRING")
                                    .put("description", "Optional home filter: 'Наш дом', 'Дача', or 'Мама'")
                                )
                            )
                            .put("required", JSONArray().put("action").put("target"))
                        )
                    val fnSmartDevices = JSONObject()
                        .put("name", "smart_home_devices")
                        .put("description", "List all smart home devices, their online/on/off states, room temperatures, and available scenarios from UniHome.")
                        .put("parameters", JSONObject()
                            .put("type", "OBJECT")
                            .put("properties", JSONObject()
                                .put("query", JSONObject()
                                    .put("type", "STRING")
                                    .put("description", "Optional room or device filter, or empty string")
                                )
                            )
                        )
                    val decls = JSONArray()
                        .put(fnSearch)
                        .put(fnSmartControl)
                        .put(fnSmartDevices)
                    setupInner.put("tools", JSONArray().put(
                        JSONObject().put("functionDeclarations", decls)
                    ))
                }
                val setupObj = JSONObject().put("setup", setupInner)
                webSocket.send(setupObj.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleServerEvent(text, continuous, speakReplies)
            }

            override fun onMessage(webSocket: WebSocket, bytes: okio.ByteString) {
                handleServerEvent(bytes.utf8(), continuous, speakReplies)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                Log.w(TAG, "Live WS closing code=$code reason=$reason setupReady=$wsSetupReady")
                if (inLiveMode && !wsSetupReady && enableSearchTool) {
                    connectLiveWebSocket(systemPrompt, enableSearchTool = false)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.e(TAG, "Live WS failure: ${t.message} setupReady=$wsSetupReady")
                if (inLiveMode && !wsSetupReady && enableSearchTool) {
                    connectLiveWebSocket(systemPrompt, enableSearchTool = false)
                    return
                }
                if (inLiveMode) {
                    notifyUi("speaking", "Ошибка связи", t.message ?: "WebSocket error")
                    mainHandler.postDelayed({ closeLiveSession(toIdle = true) }, 3000L)
                }
            }
        })
    }

    private fun sendPcmChunk(pcm16k: ByteArray) {
        val ws = webSocket ?: return
        val b64 = Base64.encodeToString(pcm16k, Base64.NO_WRAP)
        val msg = "{\"realtimeInput\":{\"audio\":{\"mimeType\":\"audio/pcm;rate=16000\",\"data\":\"$b64\"}}}"
        ws.send(msg)
    }

    private fun handleServerEvent(rawJson: String, continuous: Boolean, speakReplies: Boolean) {
        if (!inLiveMode || rawJson.length <= 2) return
        val root = try { JSONObject(rawJson) } catch (_: Exception) { return }

        if (root.has("setupComplete")) {
            Log.i(TAG, "Gemini Live setupComplete! Flushing ${preSetupAudioQueue.size} buffered frames")
            wsSetupReady = true
            while (true) {
                val frame = preSetupAudioQueue.poll() ?: break
                sendPcmChunk(frame)
            }
            return
        }

        if (root.has("toolCall")) {
            val fcs = root.optJSONObject("toolCall")?.optJSONArray("functionCalls")
            if (fcs != null && fcs.length() > 0) {
                handleToolCalls(fcs)
            }
            return
        }

        val sc = root.optJSONObject("serverContent") ?: return

        // Input speech transcription from user
        val inTr = sc.optJSONObject("inputTranscription")?.optString("text", "").orEmpty()
        if (inTr.isNotEmpty()) {
            Log.i(TAG, "User speech: '$inTr'")
            currentUserSb.append(inTr)
            val userSoFar = currentUserSb.toString().trim()
            followUpDeadlineMs = System.currentTimeMillis() + 8000L
            if (stopRegex.matches(userSoFar)) {
                Log.i(TAG, "Stop command detected: '$userSoFar'")
                closeLiveSession(toIdle = true)
                return
            }
            if (!modelTurnPending) {
                notifyUi("listening", "Вы: «$userSoFar»", currentReplySb.toString().trim())
            }
        }

        // Output transcription (live subtitles as Gemini speaks!)
        val outTr = sc.optJSONObject("outputTranscription")?.optString("text", "").orEmpty()
        if (outTr.isNotEmpty()) {
            if (!modelTurnPending) {
                modelTurnPending = true
                currentReplySb.setLength(0)
            }
            currentReplySb.append(outTr)
            notifyUi("speaking", "Gemini отвечает", currentReplySb.toString().trim())
        }

        // Streaming 24kHz PCM audio chunks from Gemini Live!
        val parts = sc.optJSONObject("modelTurn")?.optJSONArray("parts")
        if (parts != null) {
            if (!modelTurnPending) {
                modelTurnPending = true
                currentReplySb.setLength(0)
            }
            for (i in 0 until parts.length()) {
                val p = parts.getJSONObject(i)
                val txt = p.optString("text", "")
                if (txt.isNotEmpty() && !speakReplies) {
                    currentReplySb.append(txt)
                    notifyUi("speaking", "Gemini отвечает", currentReplySb.toString().trim())
                }
                val inl = p.optJSONObject("inlineData")
                if (inl != null && speakReplies) {
                    val b64 = inl.optString("data", "")
                    if (b64.isNotEmpty()) {
                        val pcm24k = Base64.decode(b64, Base64.DEFAULT)
                        val durMs = (pcm24k.size * 1000L) / 48000L
                        val now = System.currentTimeMillis()
                        playbackDoneAtMs = maxOf(now, playbackDoneAtMs) + durMs
                        followUpDeadlineMs = playbackDoneAtMs + 4600L
                        playExecutor.execute {
                            val tr = audioTrack ?: return@execute
                            try {
                                if (tr.playState != AudioTrack.PLAYSTATE_PLAYING) tr.play()
                                tr.write(pcm24k, 0, pcm24k.size)
                            } catch (_: Exception) {}
                        }
                    }
                }
            }
        }

        // Turn completed! Flush hardware stream buffer & schedule transition when speaker finishes
        if (sc.optBoolean("turnComplete", false)) {
            Log.i(TAG, "Gemini Live turnComplete: reply='${currentReplySb.toString().trim()}'")
            playExecutor.execute {
                val tr = audioTrack ?: return@execute
                try {
                    val pad = ByteArray(2400) // 50ms silence padding to flush AudioTrack MODE_STREAM buffer
                    tr.write(pad, 0, pad.size)
                } catch (_: Exception) {}
            }
            val waitAudioMs = (playbackDoneAtMs - System.currentTimeMillis() + 140L).coerceAtLeast(80L)
            val replySnapshot = currentReplySb.toString().trim()
            currentUserSb.setLength(0)
            mainHandler.postDelayed({
                if (!inLiveMode) return@postDelayed
                modelTurnPending = false
                if (continuous) {
                    followUpDeadlineMs = System.currentTimeMillis() + 4500L
                    notifyUi("listening", "Слушаю…", replySnapshot)
                } else {
                    closeLiveSession(toIdle = false)
                    notifyUi("speaking", "Готово", replySnapshot)
                    mainHandler.postDelayed({
                        if (!inLiveMode) notifyUi("idle", "", "")
                    }, 3200L)
                }
            }, waitAudioMs)
        }
    }

    private fun handleToolCalls(fcs: JSONArray) {
        modelTurnPending = true
        notifyUi("thinking", "Ищу в интернете…", currentReplySb.toString().trim())
        playExecutor.execute {
            val responses = JSONArray()
            for (i in 0 until fcs.length()) {
                val fc = fcs.getJSONObject(i)
                val id = fc.optString("id", "")
                val name = fc.optString("name", "web_search")
                val args = fc.optJSONObject("args") ?: JSONObject()
                Log.i(TAG, "ToolCall $name(id=$id, args=$args)")
                val resultText = when (name) {
                    "smart_home_control" -> executeSmartHomeControl(
                        action = args.optString("action", "status"),
                        target = args.optString("target", ""),
                        value = args.optString("value", ""),
                        home = args.optString("home", "")
                    )
                    "smart_home_devices" -> executeSmartHomeDevices()
                    else -> {
                        val query = args.optString("query", "").trim()
                        if (query.isNotEmpty()) executeWebSearch(query) else "Пустой поисковый запрос."
                    }
                }
                responses.put(
                    JSONObject()
                        .put("id", id)
                        .put("name", name)
                        .put("response", JSONObject().put("result", resultText))
                )
            }
            val payload = JSONObject().put(
                "toolResponse",
                JSONObject().put("functionResponses", responses)
            )
            if (inLiveMode) {
                webSocket?.send(payload.toString())
            }
        }
    }

    private fun executeWebSearch(query: String): String {
        val sb = StringBuilder()
        val enc = java.net.URLEncoder.encode(query, "UTF-8")

        // 1. Google News RSS (fast, clean, current news & events in Russian)
        try {
            val isGeneralNews = query.lowercase(Locale("ru", "RU")).let {
                it == "новости" || it == "главные новости" || it == "новости сегодня"
            }
            val newsUrl = if (isGeneralNews) {
                "https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru"
            } else {
                "https://news.google.com/rss/search?q=$enc&hl=ru&gl=RU&ceid=RU:ru"
            }
            val req = Request.Builder()
                .url(newsUrl)
                .header("User-Agent", "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val xml = resp.body?.string().orEmpty()
                    val itemRegex = Regex("<item>.*?<title>(?:<!\\[CDATA\\[)?(.*?)(?:\\]\\]>)?<\\/title>.*?(?:<pubDate>(.*?)<\\/pubDate>)?.*?<\\/item>", RegexOption.DOT_MATCHES_ALL)
                    val matches = itemRegex.findAll(xml).take(6).toList()
                    if (matches.isNotEmpty()) {
                        sb.append("Новости и публикации:\n")
                        matches.forEachIndexed { idx, m ->
                            val t = m.groupValues[1].replace("&amp;", "&").replace("&quot;", "\"").trim()
                            sb.append("${idx + 1}. $t\n")
                        }
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "News RSS search err: ${e.message}")
        }

        // 2. DuckDuckGo HTML search for general queries (cinema, schedules, facts, etc.)
        try {
            val ddgUrl = "https://html.duckduckgo.com/html/?q=$enc"
            val req = Request.Builder()
                .url(ddgUrl)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val html = resp.body?.string().orEmpty()
                    val titleRx = Regex("class=\"result__a\"[^>]*>(.*?)</a>", RegexOption.DOT_MATCHES_ALL)
                    val snipRx = Regex("class=\"result__snippet\"[^>]*>(.*?)</a>", RegexOption.DOT_MATCHES_ALL)
                    val titles = titleRx.findAll(html).map { it.groupValues[1].replace(Regex("<[^>]+>"), "").trim() }.take(5).toList()
                    val snips = snipRx.findAll(html).map { it.groupValues[1].replace(Regex("<[^>]+>"), "").trim() }.take(5).toList()
                    if (titles.isNotEmpty()) {
                        sb.append("\nРезультаты веб-поиска:\n")
                        for (i in titles.indices) {
                            val s = snips.getOrNull(i).orEmpty()
                            sb.append("${i + 1}. ${titles[i]}${if (s.isNotEmpty()) " — $s" else ""}\n")
                        }
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "DDG search err: ${e.message}")
        }

        val out = sb.toString().trim()
        return if (out.isNotEmpty()) out else "По запросу «$query» не удалось получить результаты."
    }

    private fun readUniHomeConfig(): Triple<Boolean, String, String> {
        return try {
            val root = JSONObject(configFile.readText(Charsets.UTF_8))
            val uh = root.optJSONObject("unihome") ?: JSONObject()
            val enabled = uh.optBoolean("enabled", true)
            val url = uh.optString("url", "http://127.0.0.1:8788").trim().trimEnd('/').ifEmpty { "http://127.0.0.1:8788" }
            val token = uh.optString("token", "").trim()
            Triple(enabled, url, token)
        } catch (_: Exception) {
            Triple(true, "http://127.0.0.1:8788", "")
        }
    }

    private fun executeSmartHomeControl(action: String, target: String, value: String, home: String): String {
        val (enabled, baseUrl, token) = readUniHomeConfig()
        if (!enabled) return "Интеграция с UniHome отключена в настройках."
        return try {
            val bodyJson = JSONObject()
                .put("action", action)
                .put("target", target)
                .put("value", value)
                .put("home", home)
            val body = bodyJson.toString().toRequestBody("application/json; charset=utf-8".toMediaType())
            val reqB = Request.Builder().url("$baseUrl/api/unihome/command").post(body)
            if (token.isNotEmpty()) reqB.header("X-UniHome-Token", token)
            httpClient.newCall(reqB.build()).execute().use { resp ->
                val txt = resp.body?.string().orEmpty()
                val obj = try { JSONObject(txt) } catch (_: Exception) { null }
                obj?.optString("message", "").orEmpty().ifBlank { "Ответ UniHome: HTTP ${resp.code}" }
            }
        } catch (e: Exception) {
            "Не удалось подключиться к UniHome по адресу $baseUrl (${e.message}). Проверьте, что UniHome запущен и мост включён."
        }
    }

    private fun executeSmartHomeDevices(): String {
        val (enabled, baseUrl, token) = readUniHomeConfig()
        if (!enabled) return "Интеграция с UniHome отключена в настройках."
        return try {
            val reqB = Request.Builder().url("$baseUrl/api/unihome/devices").get()
            if (token.isNotEmpty()) reqB.header("X-UniHome-Token", token)
            httpClient.newCall(reqB.build()).execute().use { resp ->
                if (!resp.isSuccessful) return "Ошибка UniHome: HTTP ${resp.code}"
                resp.body?.string().orEmpty().take(12000)
            }
        } catch (e: Exception) {
            "Не удалось получить список устройств из UniHome ($baseUrl): ${e.message}"
        }
    }

    fun closeLiveSession(toIdle: Boolean = true) {
        inLiveMode = false
        wsSetupReady = false
        modelTurnPending = false
        followUpDeadlineMs = 0L
        preSetupAudioQueue.clear()
        val ws = webSocket
        webSocket = null
        try { ws?.close(1000, "done") } catch (_: Exception) {}
        playExecutor.execute {
            try {
                audioTrack?.pause()
                audioTrack?.flush()
                audioTrack?.play()
            } catch (_: Exception) {}
            playbackDoneAtMs = 0L
        }
        if (toIdle) {
            notifyUi("idle", "", "")
        }
    }

    private fun notifyUi(mode: String, subtitle: String, replyText: String) {
        mainHandler.post {
            onUiState(mode, subtitle, replyText)
        }
    }
}
