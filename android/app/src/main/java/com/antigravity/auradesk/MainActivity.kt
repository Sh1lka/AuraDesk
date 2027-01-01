package com.antigravity.auradesk

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import org.json.JSONTokener

class MainActivity : Activity() {
    companion object {
        @Volatile var isForeground: Boolean = false
            private set
        @Volatile var hasLightSensor: Boolean = false
            private set
        @Volatile var ambientLux: Float = -1f
            private set
    }

    private lateinit var webView: WebView
    private val mainHandler = Handler(Looper.getMainLooper())
    private var liveEngine: GeminiLiveEngine? = null
    private var sensorManager: SensorManager? = null
    private var lightSensor: Sensor? = null
    private var lastLightEvalMs = 0L

    private val lightSensorListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
            val lux = event?.values?.firstOrNull() ?: return
            ambientLux = lux
            val now = System.currentTimeMillis()
            if (now - lastLightEvalMs >= 500L) {
                lastLightEvalMs = now
                evalJs("window.onAmbientLight?.($lux);")
            }
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    private val configReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val cfgJson = intent?.getStringExtra("config") ?: return
            liveEngine?.reloadSettings()
            evalJs("window.postMessage({ type: 'APPLY_CONFIG', config: $cfgJson }, '*');")
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        OtaUpdater.cleanupOldApks(applicationContext)
        sensorManager = getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        lightSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_LIGHT)
        hasLightSensor = (lightSensor != null)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemUi()

        startForegroundService(Intent(this, AuraServerService::class.java))

        val needed = arrayOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ).filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (needed.isNotEmpty()) {
            requestPermissions(needed.toTypedArray(), 1001)
        } else {
            initLiveEngine()
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true

            addJavascriptInterface(AndroidVoiceBridge(), "AndroidVoice")

            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    hideSystemUi()
                    if (ambientLux >= 0f) {
                        evalJs("window.onAmbientLight?.($ambientLux);")
                    }
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest?) {
                    request?.grant(request.resources)
                }
                override fun onGeolocationPermissionsShowPrompt(
                    origin: String?,
                    callback: GeolocationPermissions.Callback?
                ) {
                    callback?.invoke(origin, true, false)
                }
            }
        }

        setContentView(webView)
        val filter = IntentFilter("com.antigravity.auradesk.CONFIG_UPDATED")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(configReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(configReceiver, filter)
        }
        webView.postDelayed({
            webView.loadUrl("http://127.0.0.1:8787/?_t=${System.currentTimeMillis()}")
        }, 300)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            initLiveEngine()
        }
    }

    private fun initLiveEngine() {
        if (liveEngine != null) return
        liveEngine = GeminiLiveEngine(
            context = applicationContext,
            onUiState = { mode, subtitle, reply ->
                evalJs(
                    "window.GeminiAssistant?.onLiveState?.(" +
                        "${JSONObject.quote(mode)}, " +
                        "${JSONObject.quote(subtitle)}, " +
                        "${JSONObject.quote(reply)})"
                )
            },
            requestLiveContextJs = { callback ->
                mainHandler.post {
                    if (!::webView.isInitialized) {
                        callback("Ты голосовой помощник Gemini на часах дома. Отвечай живо, коротко и по-русски.")
                        return@post
                    }
                    webView.evaluateJavascript("window.GeminiAssistant?.getLiveContext?.() || ''") { raw ->
                        val decoded = try {
                            (JSONTokener(raw).nextValue() as? String).orEmpty()
                        } catch (_: Exception) {
                            ""
                        }
                        callback(
                            decoded.ifBlank {
                                "Ты голосовой помощник Gemini на часах дома. Отвечай живо, коротко и по-русски."
                            }
                        )
                    }
                }
            }
        ).also { it.start() }
    }

    private fun evalJs(js: String) {
        mainHandler.post {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    inner class AndroidVoiceBridge {
        @JavascriptInterface
        fun isSupported(): Boolean = true

        @JavascriptInterface
        fun isLiveEngine(): Boolean = true

        @JavascriptInterface
        fun setWakeWordEnabled(enabled: Boolean) {
            liveEngine?.setWakeWordEnabled(enabled)
        }

        @JavascriptInterface
        fun toggleLiveSession() {
            liveEngine?.triggerManualOrToggle()
        }

        @JavascriptInterface
        fun startSingleCommand() {
            liveEngine?.triggerManualOrToggle()
        }

        @JavascriptInterface
        fun startFollowUpCommand(isFollowUp: Boolean) {
            if (!isFollowUp) liveEngine?.triggerManualOrToggle()
        }

        @JavascriptInterface
        fun stopSpeaking() {
            liveEngine?.closeLiveSession(toIdle = true)
        }

        @JavascriptInterface
        fun getAmbientLux(): Float = ambientLux

        @JavascriptInterface
        fun hasAmbientLightSensor(): Boolean = hasLightSensor
    }

    override fun onResume() {
        super.onResume()
        isForeground = true
        OtaUpdater.attachForegroundActivity(this)
        lightSensor?.let {
            sensorManager?.registerListener(lightSensorListener, it, SensorManager.SENSOR_DELAY_NORMAL)
        }
        hideSystemUi()
    }

    override fun onPause() {
        isForeground = false
        sensorManager?.unregisterListener(lightSensorListener)
        super.onPause()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUi()
    }

    @Suppress("DEPRECATION")
    private fun hideSystemUi() {
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_FULLSCREEN
            )
    }

    override fun onDestroy() {
        isForeground = false
        OtaUpdater.attachForegroundActivity(null)
        try { unregisterReceiver(configReceiver) } catch (_: Exception) {}
        liveEngine?.stopAll()
        liveEngine = null
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            @Suppress("DEPRECATION")
            super.onBackPressed()
        }
    }
}
