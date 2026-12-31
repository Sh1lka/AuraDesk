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
    private val toolExecutor = Executors.newCachedThreadPool()
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()
    private val toolHttpClient = OkHttpClient.Builder()
        .connectTimeout(4000, TimeUnit.MILLISECONDS)
        .readTimeout(15000, TimeUnit.MILLISECONDS)
        .build()
    private val searchHttpClient = OkHttpClient.Builder()
        .connectTimeout(2200, TimeUnit.MILLISECONDS)
        .readTimeout(3200, TimeUnit.MILLISECONDS)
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
    @Volatile private var pendingToolCalls = 0
    @Volatile private var toolResponsePendingModel = false
    @Volatile private var followUpDeadlineMs = 0L
    @Volatile private var ambientRms = 110.0
    @Volatile private var tvNoiseFilter = "strong"
    private var agcGain = 2.2
    private var speechHoldUntilMs = 0L
    private var hpPrevIn = 0.0
    private var hpPrevOut = 0.0
    private var onsetFrames = 0
    private var lastOpenAtMs = 0L
    private var liveGateOpen = false
    private var modelPendingSinceMs = 0L
    @Volatile private var resetVoskRequested = false
    private val preRollFrames = ArrayDeque<ByteArray>()

    private val preSetupAudioQueue = ConcurrentLinkedQueue<ByteArray>()
    private val currentReplySb = StringBuilder()
    private val currentUserSb = StringBuilder()

    private val wakeRegexes = listOf(
        Regex("(?:^|\\s)(?:привет|приветик|эй|слушай|окей|ок)\\s+(?:гемени|джемини|жемини|гемини|гимини|джимини|джимми|гений|гена|имени|к\\s+имени|же\\s+мне|темени|семени|gemini)", RegexOption.IGNORE_CASE),
        Regex("(?:^|\\s)(?:гемени|джемини|жемини|гемини|гимини|джимини|джимми|gemini)\\s+(?:привет|слушай)", RegexOption.IGNORE_CASE)
    )

    private val stopRegex = Regex("(?:^|\\s)(?:стоп|хватит|отмена|отбой|достаточно|закройся|замолчи|молчи|прекрати|выключись|тишина|спасибо\\s+(?:всё|все|достаточно|хватит))[.!?,…\\s]*$", RegexOption.IGNORE_CASE)

    fun start() {
        if (engineRunning) return
        engineRunning = true
        reloadSettings()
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

    fun reloadSettings() {
        try {
            if (!configFile.exists()) return
            val gem = JSONObject(configFile.readText(Charsets.UTF_8)).optJSONObject("gemini") ?: return
            wakeEnabled = gem.optBoolean("wakeWordEnabled", wakeEnabled)
            val mode = gem.optString("tvNoiseFilter", "strong").trim().lowercase(Locale.ROOT)
            tvNoiseFilter = if (mode in setOf("strong", "medium", "off")) mode else "strong"
            Log.i(TAG, "Audio filter settings reloaded: wakeEnabled=$wakeEnabled tvNoiseFilter=$tvNoiseFilter")
        } catch (_: Exception) {}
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
            try {
                if (AcousticEchoCanceler.isAvailable()) {
                    aec = AcousticEchoCanceler.create(recorder.audioSessionId)?.apply { enabled = true }
                }
                if (NoiseSuppressor.isAvailable()) {
                    ns = NoiseSuppressor.create(recorder.audioSessionId)?.apply { enabled = true }
                }
            } catch (_: Exception) {}

            var voskRec: Recognizer? = null
            try {
                voskModel?.let { voskRec = Recognizer(it, SAMPLE_RATE_IN.toFloat()) }
            } catch (_: Exception) {}

            val buf = ByteArray(FRAME_BYTES_IN)
            val silenceBuf = ByteArray(FRAME_BYTES_IN)
            try {
                recorder.startRecording()
                Log.i(TAG, "Unified 16kHz AudioRecord loop active (MIC far-field + anti-TV gate=$tvNoiseFilter, Vosk=${voskRec != null}, AEC=${aec?.enabled}, NS=${ns?.enabled})")

                while (engineRunning && !Thread.currentThread().isInterrupted) {
                    val n = recorder.read(buf, 0, buf.size)
                    if (n <= 0) continue
                    if (resetVoskRequested) {
                        resetVoskRequested = false
                        try { voskRec?.reset() } catch (_: Exception) {}
                    }

                    val filterMode = tvNoiseFilter
                    if (filterMode != "off") {
                        // Cut <95Hz speaker boom without dulling voice clarity
                        applyHighPassInPlace(buf, n)
                    }

                    val now = System.currentTimeMillis()
                    val rawRms = computeRms(buf, n)

                    val openMult: Double
                    val closeMult: Double
                    val absOpenMin: Double
                    val absCloseMin: Double
                    val neededFrames: Int
                    val holdMs: Long
                    when (filterMode) {
                        "strong" -> {
                            openMult = 1.65
                            closeMult = 1.32
                            absOpenMin = 185.0
                            absCloseMin = 130.0
                            neededFrames = 2
                            holdMs = 240L
                        }
                        "medium" -> {
                            openMult = 1.45
                            closeMult = 1.22
                            absOpenMin = 145.0
                            absCloseMin = 105.0
                            neededFrames = 1
                            holdMs = 220L
                        }
                        else -> {
                            openMult = 1.25
                            closeMult = 1.10
                            absOpenMin = 105.0
                            absCloseMin = 80.0
                            neededFrames = 1
                            holdMs = 180L
                        }
                    }

                    val openThresh = maxOf(ambientRms * openMult, absOpenMin)
                    val closeThresh = maxOf(ambientRms * closeMult, absCloseMin)
                    val aboveOpen = rawRms > openThresh
                    val aboveClose = rawRms > closeThresh

                    if (aboveOpen) {
                        onsetFrames = (onsetFrames + 1).coerceAtMost(10)
                        if (onsetFrames >= neededFrames) {
                            lastOpenAtMs = now
                            speechHoldUntilMs = now + holdMs
                        }
                    } else if (now < speechHoldUntilMs && aboveClose && (now - lastOpenAtMs) < 600L) {
                        // Allow brief trailing syllables to finish, but snap to silence fast for quick Gemini response
                        speechHoldUntilMs = maxOf(speechHoldUntilMs, now + 120L)
                    } else if (now >= speechHoldUntilMs) {
                        onsetFrames = 0
                    }

                    val speechActive = (onsetFrames >= neededFrames) || (now < speechHoldUntilMs)

                    // Adaptive room/TV noise floor tracking when not strongly spiking
                    if (!aboveOpen) {
                        ambientRms = if (rawRms < ambientRms) {
                            (ambientRms * 0.94 + rawRms * 0.06).coerceAtLeast(65.0)
                        } else if (!speechActive) {
                            (ambientRms * 0.98 + rawRms * 0.02).coerceAtMost(650.0)
                        } else {
                            ambientRms
                        }
                    }

                    if (!inLiveMode) {
                        liveGateOpen = false
                        preRollFrames.clear()
                        // Keep far-field pickup active for local Vosk wake-word; TV doesn't speak wake-word
                        val targetGain = if (speechActive) {
                            (4000.0 / rawRms.coerceAtLeast(110.0)).coerceIn(2.6, 5.0)
                        } else {
                            2.4
                        }
                        agcGain = agcGain * 0.6 + targetGain * 0.4
                        applyGainInPlace(buf, n, agcGain)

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
                        // Safety watchdog: never get stuck forever in modelTurnPending / toolResponsePendingModel
                        if ((modelTurnPending || toolResponsePendingModel) && modelPendingSinceMs > 0L &&
                            (now - modelPendingSinceMs) > 18000L && now > playbackDoneAtMs + 1500L && pendingToolCalls == 0
                        ) {
                            Log.w(TAG, "Watchdog: resetting stalled modelTurnPending state")
                            modelTurnPending = false
                            toolResponsePendingModel = false
                            modelPendingSinceMs = 0L
                            followUpDeadlineMs = now + 2500L
                        }

                        // LIVE MODE: Close automatically after silence; extend ONLY on true aboveOpen speech (NOT constant room noise)
                        val isPlaying = now < playbackDoneAtMs + 280L
                        if (!isPlaying && !modelTurnPending && pendingToolCalls == 0 && !toolResponsePendingModel && followUpDeadlineMs > 0L) {
                            if (aboveOpen && onsetFrames >= neededFrames) {
                                followUpDeadlineMs = maxOf(followUpDeadlineMs, now + 4800L)
                            } else if (now > followUpDeadlineMs) {
                                Log.i(TAG, "Smart-speaker silence window expired -> closing Live session")
                                closeLiveSession(toIdle = true)
                                continue
                            }
                        }

                        // Gate mic while speaker is actively playing Gemini's voice to prevent self-echo,
                        // BUT still allow loud local "стоп" / "хватит" barge-in through AEC + Vosk!
                        if (isPlaying) {
                            liveGateOpen = false
                            onsetFrames = 0
                            speechHoldUntilMs = 0L
                            preRollFrames.clear()
                            if (voskRec != null && rawRms > maxOf(ambientRms * 2.0, 360.0)) {
                                val bargeProbe = buf.copyOf(n)
                                applyGainInPlace(bargeProbe, n, 2.2)
                                val isBargeFinal = voskRec!!.acceptWaveForm(bargeProbe, n)
                                val bJson = if (isBargeFinal) voskRec!!.result else voskRec!!.partialResult
                                val bObj = if (!bJson.isNullOrEmpty()) try { JSONObject(bJson) } catch (_: Exception) { null } else null
                                val bText = (if (isBargeFinal) bObj?.optString("text") else bObj?.optString("partial"))?.trim().orEmpty()
                                if (bText.isNotEmpty() && stopRegex.containsMatchIn(bText)) {
                                    Log.i(TAG, "INSTANT BARGE-IN STOP while speaking! text='$bText'")
                                    voskRec!!.reset()
                                    closeLiveSession(toIdle = true)
                                    continue
                                }
                            }
                            continue
                        }

                        // Local offline Vosk check for instant "стоп" / "хватит" (~50ms reaction like real smart speakers!)
                        if (voskRec != null) {
                            val stopProbe = buf.copyOf(n)
                            applyGainInPlace(stopProbe, n, 2.8)
                            val isStopFinal = voskRec!!.acceptWaveForm(stopProbe, n)
                            val stopJson = if (isStopFinal) voskRec!!.result else voskRec!!.partialResult
                            if (!stopJson.isNullOrEmpty()) {
                                val obj = try { JSONObject(stopJson) } catch (_: Exception) { null }
                                val spoken = (if (isStopFinal) obj?.optString("text") else obj?.optString("partial"))?.trim().orEmpty()
                                if (spoken.isNotEmpty() && stopRegex.containsMatchIn(spoken)) {
                                    Log.i(TAG, "INSTANT LOCAL STOP! text='$spoken'")
                                    voskRec!!.reset()
                                    closeLiveSession(toIdle = true)
                                    continue
                                }
                            }
                        }

                        if (!speechActive) {
                            liveGateOpen = false
                            preRollFrames.addLast(buf.copyOf(n))
                            while (preRollFrames.size > 4) preRollFrames.removeFirst()
                            val chunk = if (filterMode == "off") {
                                buf.copyOf(n).also { applyGainInPlace(it, n, 0.45) }
                            } else {
                                // Send pure silence instead of TV background speech so Gemini ASR ignores TV
                                if (silenceBuf.size == n) silenceBuf.copyOf() else ByteArray(n)
                            }
                            if (!wsSetupReady) {
                                if (preSetupAudioQueue.size < 60) preSetupAudioQueue.offer(chunk)
                            } else {
                                sendPcmChunk(chunk)
                            }
                        } else {
                            val liveTargetGain = (4000.0 / rawRms.coerceAtLeast(120.0)).coerceIn(2.0, 5.0)
                            agcGain = agcGain * 0.6 + liveTargetGain * 0.4

                            if (!liveGateOpen) {
                                liveGateOpen = true
                                while (preRollFrames.isNotEmpty()) {
                                    val pre = preRollFrames.removeFirst()
                                    applyGainInPlace(pre, pre.size, agcGain)
                                    if (!wsSetupReady) {
                                        if (preSetupAudioQueue.size < 60) preSetupAudioQueue.offer(pre)
                                    } else {
                                        sendPcmChunk(pre)
                                    }
                                }
                            }
                            applyGainInPlace(buf, n, agcGain)
                            val chunk = buf.copyOf(n)
                            if (!wsSetupReady) {
                                if (preSetupAudioQueue.size < 60) preSetupAudioQueue.offer(chunk)
                            } else {
                                sendPcmChunk(chunk)
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Audio loop error: ${e.message}")
            } finally {
                try { voskRec?.close() } catch (_: Exception) {}
                try { aec?.release() } catch (_: Exception) {}
                try { ns?.release() } catch (_: Exception) {}
                try { recorder.stop(); recorder.release() } catch (_: Exception) {}
            }
        }, "AuraVoiceEngine").apply { start() }
    }

    private fun applyHighPassInPlace(bytes: ByteArray, len: Int) {
        val count = len / 2
        val alpha = 0.964 // ~95 Hz @ 16 kHz gentle high-pass: removes speaker boom without dulling distant speech
        var prevIn = hpPrevIn
        var prevOut = hpPrevOut
        for (i in 0 until count) {
            val x = ((bytes[i * 2 + 1].toInt() shl 8) or (bytes[i * 2].toInt() and 0xFF)).toShort().toDouble()
            val y = alpha * (prevOut + x - prevIn)
            prevIn = x
            prevOut = y
            val s = y.toInt().coerceIn(-32767, 32767)
            bytes[i * 2] = (s and 0xFF).toByte()
            bytes[i * 2 + 1] = ((s shr 8) and 0xFF).toByte()
        }
        hpPrevIn = prevIn
        hpPrevOut = prevOut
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
        reloadSettings()
        inLiveMode = true
        wsSetupReady = false
        liveGateOpen = false
        onsetFrames = 0
        lastOpenAtMs = 0L
        modelPendingSinceMs = 0L
        speechHoldUntilMs = 0L
        resetVoskRequested = true
        preRollFrames.clear()
        modelTurnPending = false
        pendingToolCalls = 0
        toolResponsePendingModel = false
        preSetupAudioQueue.clear()
        currentReplySb.setLength(0)
        currentUserSb.setLength(0)
        // Initial 6s window for user to ask their first question after hearing the chime
        followUpDeadlineMs = System.currentTimeMillis() + 6000L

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
                if (tvNoiseFilter != "off") {
                    setupInner.put("realtimeInputConfig", JSONObject().put(
                        "automaticActivityDetection",
                        JSONObject()
                            .put("endOfSpeechSensitivity", "END_SENSITIVITY_HIGH")
                            .put("prefixPaddingMs", 120)
                            .put("silenceDurationMs", 320)
                    ))
                }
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
            followUpDeadlineMs = System.currentTimeMillis() + 6500L
            if (stopRegex.containsMatchIn(userSoFar)) {
                Log.i(TAG, "Cloud stop command detected: '$userSoFar'")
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
            if (!modelTurnPending || toolResponsePendingModel) {
                modelTurnPending = true
                modelPendingSinceMs = System.currentTimeMillis()
                toolResponsePendingModel = false
                currentReplySb.setLength(0)
            }
            currentReplySb.append(outTr)
            notifyUi("speaking", "Gemini отвечает", currentReplySb.toString().trim())
        }

        // Streaming 24kHz PCM audio chunks from Gemini Live!
        val parts = sc.optJSONObject("modelTurn")?.optJSONArray("parts")
        if (parts != null) {
            if (!modelTurnPending || toolResponsePendingModel) {
                modelTurnPending = true
                modelPendingSinceMs = System.currentTimeMillis()
                toolResponsePendingModel = false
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

        // Turn completed! Ignore premature turnComplete emitted alongside a toolCall before toolResponse audio arrives
        if (sc.optBoolean("turnComplete", false)) {
            if (pendingToolCalls > 0 || (toolResponsePendingModel && currentReplySb.isEmpty())) {
                Log.i(TAG, "Ignoring pre-toolResponse turnComplete (pendingTools=$pendingToolCalls)")
                followUpDeadlineMs = System.currentTimeMillis() + 18000L
                return
            }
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
                modelPendingSinceMs = 0L
                if (continuous) {
                    followUpDeadlineMs = System.currentTimeMillis() + 4500L
                    resetVoskRequested = true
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
        pendingToolCalls++
        modelTurnPending = true
        modelPendingSinceMs = System.currentTimeMillis()
        toolResponsePendingModel = true
        followUpDeadlineMs = System.currentTimeMillis() + 20000L
        notifyUi("thinking", "Выполняю запрос…", currentReplySb.toString().trim())
        toolExecutor.execute {
            try {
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
                    Log.i(TAG, "ToolCall result (${resultText.length} chars): ${resultText.take(160)}")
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
                followUpDeadlineMs = System.currentTimeMillis() + 15000L
                if (inLiveMode) {
                    webSocket?.send(payload.toString())
                    Log.i(TAG, "Sent toolResponse to Gemini Live")
                }
            } finally {
                pendingToolCalls = (pendingToolCalls - 1).coerceAtLeast(0)
            }
        }
    }

    private fun executeWebSearch(query: String): String {
        val sb = StringBuilder()
        val low = query.lowercase(Locale("ru", "RU")).replace('ё', 'е')
        val enc = java.net.URLEncoder.encode(query, "UTF-8")
        val ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

        fun cleanHtmlText(s: String): String = s
            .replace(Regex("<!\\[CDATA\\[|\\]\\]>"), "")
            .replace(Regex("<[^>]+>"), " ")
            .replace("&amp;", "&").replace("&quot;", "\"").replace("&nbsp;", " ")
            .replace("&#39;", "'").replace("&#0183;", "·").replace("&#171;", "«").replace("&#187;", "»")
            .replace(Regex("\\s+"), " ")
            .trim()

        // A. Live Russian TV program from tv.mail.ru JSON-LD (~0.5s)
        if (Regex("(программ|телепрограмм|передач|эфир|канал|по тв|по теле)").containsMatchIn(low)) {
            try {
                val req = Request.Builder().url("https://tv.mail.ru/sankt_peterburg/").header("User-Agent", ua).build()
                searchHttpClient.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val html = resp.body?.string().orEmpty()
                        val evRx = Regex("\"@type\":\"Event\",\"name\":\"([^\"]+)\",\"startDate\":\"([^\"]+)\".*?\"organizer\":\\{\"@type\":\"Organization\",\"name\":\"([^\"]+)\"\\}", RegexOption.DOT_MATCHES_ALL)
                        val events = evRx.findAll(html).map { m ->
                            val show = m.groupValues[1]
                            val startRaw = m.groupValues[2]
                            val ch = m.groupValues[3]
                            val hm = try {
                                val hh = startRaw.substring(11, 13).toInt()
                                val mm = startRaw.substring(14, 16)
                                String.format("%02d:%s", (hh + 3) % 24, mm)
                            } catch (_: Exception) { startRaw.take(16) }
                            Triple(ch, hm, show)
                        }.toList()

                        val channelTerms = listOf("первый", "россия", "нтв", "тнт", "стс", "рен", "матч", "пятниц", "домашн", "звезд", "карусель", "культура", "тв-3", "тв3", "спас")
                        val askedCh = channelTerms.firstOrNull { low.contains(it) }
                        val filtered = if (askedCh != null) {
                            events.filter { it.first.lowercase().contains(askedCh) }
                        } else events

                        if (filtered.isNotEmpty()) {
                            sb.append("Телепрограмма на сегодня (tv.mail.ru):\n")
                            filtered.take(10).forEach { (ch, hm, show) ->
                                sb.append("- $ch ($hm): $show\n")
                            }
                            return sb.toString().trim()
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "TV schedule err: ${e.message}")
            }
        }

        // B. Live Cinema listings from kino.mail.ru (~1.2s)
        if (Regex("(кино|фильм|афиш|кинотеатр)").containsMatchIn(low)) {
            try {
                val req = Request.Builder().url("https://kino.mail.ru/cinema/all/").header("User-Agent", ua).build()
                searchHttpClient.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val html = resp.body?.string().orEmpty()
                        val rx = Regex("\"name\":\"([^\"]{2,60})\"")
                        val titles = rx.findAll(html).map { it.groupValues[1] }
                            .filter { !it.contains("Mail", true) && !it.contains("Кино", true) }
                            .distinct().take(12).toList()
                        if (titles.isNotEmpty()) {
                            return "Фильмы в прокате (kino.mail.ru): ${titles.joinToString(", ")}"
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Kino err: ${e.message}")
            }
        }

        // C. Live CBR Currency rates (~0.25s)
        if (Regex("(курс|доллар|евро|юан|валют)").containsMatchIn(low)) {
            try {
                val req = Request.Builder().url("https://www.cbr-xml-daily.ru/daily_json.js").build()
                searchHttpClient.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val root = JSONObject(resp.body?.string().orEmpty()).optJSONObject("Valute")
                        if (root != null) {
                            val usd = root.optJSONObject("USD")?.optDouble("Value")
                            val eur = root.optJSONObject("EUR")?.optDouble("Value")
                            val cny = root.optJSONObject("CNY")?.optDouble("Value")
                            sb.append("Курсы ЦБ РФ: ")
                            usd?.let { sb.append("USD = ${String.format("%.2f", it)} руб; ") }
                            eur?.let { sb.append("EUR = ${String.format("%.2f", it)} руб; ") }
                            cny?.let { sb.append("CNY = ${String.format("%.2f", it)} руб.") }
                            return sb.toString().trim()
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "CBR err: ${e.message}")
            }
        }

        // D. Ultra-fast Live News RSS (Lenta.ru 220ms & RIA.ru 215ms — no blocking!)
        val isNewsQuery = Regex("(новост|что нового|событ|происшеств|сводк|главн|сегодня в мире|в россии)").containsMatchIn(low)
        if (isNewsQuery) {
            val rssUrls = listOf(
                "https://lenta.ru/rss/news",
                "https://ria.ru/export/rss2/archive/index.xml"
            )
            for (rssUrl in rssUrls) {
                try {
                    val req = Request.Builder().url(rssUrl).header("User-Agent", ua).build()
                    searchHttpClient.newCall(req).execute().use { resp ->
                        if (resp.isSuccessful) {
                            val xml = resp.body?.string().orEmpty()
                            val itemRegex = Regex("<item>.*?<title>(.*?)</title>(?:.*?<description>(.*?)</description>)?.*?</item>", RegexOption.DOT_MATCHES_ALL)
                            val matches = itemRegex.findAll(xml).take(8).toList()
                            if (matches.isNotEmpty()) {
                                sb.append("Главные новости сейчас:\n")
                                matches.forEachIndexed { idx, m ->
                                    val title = cleanHtmlText(m.groupValues[1])
                                    val desc = cleanHtmlText(m.groupValues[2]).take(110)
                                    sb.append("${idx + 1}. $title")
                                    if (desc.length > 20 && !desc.equals(title, true)) sb.append(" — $desc")
                                    sb.append("\n")
                                }
                                return sb.toString().trim()
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Fast RSS ($rssUrl) err: ${e.message}")
                }
            }
        }

        // E. Fast Russian Bing Search (~250ms, 10 live snippets, zero captcha, replaces broken Yahoo & blocked RuWiki)
        try {
            val bingUrl = "https://www.bing.com/search?q=$enc&setlang=ru"
            val req = Request.Builder().url(bingUrl)
                .header("User-Agent", ua)
                .header("Accept-Language", "ru-RU,ru;q=0.9")
                .build()
            searchHttpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val html = resp.body?.string().orEmpty()
                    val algoRx = Regex("<li class=\"b_algo\".*?</li>", RegexOption.DOT_MATCHES_ALL)
                    val snippets = algoRx.findAll(html).take(6).map { m ->
                        cleanHtmlText(m.value.replace(Regex("<script[^>]*>.*?</script>", RegexOption.DOT_MATCHES_ALL), " ")).take(280)
                    }.filter { it.length > 25 }.toList()
                    if (snippets.isNotEmpty()) {
                        sb.append("Результаты поиска (Bing):\n")
                        snippets.forEachIndexed { idx, s -> sb.append("${idx + 1}. $s\n") }
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Bing search err: ${e.message}")
        }

        // F. Google News RSS fallback only if Bing returned nothing
        if (sb.length < 80) {
            try {
                val gUrl = "https://news.google.com/rss/search?q=$enc&hl=ru&gl=RU&ceid=RU:ru"
                val req = Request.Builder().url(gUrl).header("User-Agent", ua).build()
                searchHttpClient.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val xml = resp.body?.string().orEmpty()
                        val itemRegex = Regex("<item>.*?<title>(.*?)</title>.*?</item>", RegexOption.DOT_MATCHES_ALL)
                        val matches = itemRegex.findAll(xml).take(6).toList()
                        if (matches.isNotEmpty()) {
                            sb.append("Новости по теме:\n")
                            matches.forEachIndexed { idx, m -> sb.append("${idx + 1}. ${cleanHtmlText(m.groupValues[1])}\n") }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Google News RSS fallback err: ${e.message}")
            }
        }

        val out = sb.toString().trim()
        return if (out.isNotEmpty()) out else "По запросу «$query» не удалось найти актуальные данные."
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
        val bodyJson = JSONObject()
            .put("action", action)
            .put("target", target)
            .put("value", value)
            .put("home", home)
        val candidates = listOf(baseUrl, "http://127.0.0.1:8788").distinct()
        var lastErr = ""
        for (url in candidates) {
            try {
                val body = bodyJson.toString().toRequestBody("application/json; charset=utf-8".toMediaType())
                val reqB = Request.Builder().url("$url/api/unihome/command").post(body)
                if (token.isNotEmpty()) reqB.header("X-UniHome-Token", token)
                toolHttpClient.newCall(reqB.build()).execute().use { resp ->
                    val txt = resp.body?.string().orEmpty()
                    val obj = try { JSONObject(txt) } catch (_: Exception) { null }
                    return obj?.optString("message", "").orEmpty().ifBlank { "Ответ UniHome: HTTP ${resp.code}" }
                }
            } catch (e: Exception) {
                lastErr = e.message ?: "timeout"
            }
        }
        return "Не удалось подключиться к UniHome по адресу $baseUrl ($lastErr). Откройте UniHome или оставьте службу моста активной."
    }

    private fun executeSmartHomeDevices(): String {
        val (enabled, baseUrl, token) = readUniHomeConfig()
        if (!enabled) return "Интеграция с UniHome отключена в настройках."
        val candidates = listOf(baseUrl, "http://127.0.0.1:8788").distinct()
        var lastErr = ""
        for (url in candidates) {
            try {
                val reqB = Request.Builder().url("$url/api/unihome/devices").get()
                if (token.isNotEmpty()) reqB.header("X-UniHome-Token", token)
                val resBody: String? = toolHttpClient.newCall(reqB.build()).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        lastErr = "HTTP ${resp.code}"
                        null
                    } else {
                        resp.body?.string().orEmpty().take(12000)
                    }
                }
                if (resBody != null) return resBody
            } catch (e: Exception) {
                lastErr = e.message ?: "timeout"
            }
        }
        return "Не удалось получить список устройств из UniHome ($baseUrl): $lastErr"
    }

    fun closeLiveSession(toIdle: Boolean = true) {
        inLiveMode = false
        wsSetupReady = false
        modelTurnPending = false
        modelPendingSinceMs = 0L
        pendingToolCalls = 0
        toolResponsePendingModel = false
        followUpDeadlineMs = 0L
        liveGateOpen = false
        onsetFrames = 0
        speechHoldUntilMs = 0L
        resetVoskRequested = true
        preRollFrames.clear()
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
