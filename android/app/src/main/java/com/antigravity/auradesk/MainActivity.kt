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
    private lateinit var webView: WebView
    private val mainHandler = Handler(Looper.getMainLooper())
    private var liveEngine: GeminiLiveEngine? = null

    private val configReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val cfgJson = intent?.getStringExtra("config") ?: return
            liveEngine?.reloadSettings()
            evalJs("window.postMessage({ type: 'APPLY_CONFIG', config: $cfgJson }, '*');")
        }
    }

    private val otaLaunchReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            @Suppress("DEPRECATION")
            val installIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent?.getParcelableExtra("installIntent", Intent::class.java)
            } else {
                intent?.getParcelableExtra("installIntent")
            } ?: return
            try {
                startActivity(installIntent)
            } catch (_: Exception) {}
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
        val otaFilter = IntentFilter("com.antigravity.auradesk.LAUNCH_OTA_INTENT")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(configReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            registerReceiver(otaLaunchReceiver, otaFilter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(configReceiver, filter)
            registerReceiver(otaLaunchReceiver, otaFilter)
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
        try { unregisterReceiver(configReceiver) } catch (_: Exception) {}
        try { unregisterReceiver(otaLaunchReceiver) } catch (_: Exception) {}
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
