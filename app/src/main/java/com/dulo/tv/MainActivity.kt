package com.dulo.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.dulo.tv.databinding.ActivityMainBinding
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/**
 * WebView wrapper for https://dulo.mov with TV navigation, playback helpers,
 * OpenSubtitles-style external subtitles, and in-page language/track selection.
 */
class MainActivity : Activity(), DuloTvJsBridge.PlaybackListener {

    private lateinit var binding: ActivityMainBinding

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null

    private var lastPlaybackMeta = JSONObject()
    private var jsBridgeAttached = false

    companion object {
        private const val TAG = "DuloTvNav"
        private const val HOME_URL = "https://dulo.foo"

        /**
         * tv_navigation.js (D-pad spatial focus) is injected on every host so the
         * remote stays usable even if the user follows a link off Dulo. Only
         * these hosts additionally get tv_playback.js and DuloTvBridge.
         * (tv_navigation.js's own player sync and auto-"See all" click are
         * separately gated on this same allowlist at runtime, via isTrustedHost().)
         */
        private val TRUSTED_HOST_ALLOWLIST = setOf("dulo.foo", "dulo.mov", "dulo.sx", "flixat9.org", "take2flix.st")

        /** OS auto-repeat events before a held Up/Down counts as "hold" (~0.5 s). */
        private const val HOLD_REPEATS = 8

        private val SPEED_OPTIONS = listOf(0.5, 0.75, 1.0, 1.25, 1.5, 2.0)

        private const val TV_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 12; Android TV; Dulo TV) " +
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 TV Safari/537.36"

        private val DPAD_KEYS = setOf(
            KeyEvent.KEYCODE_DPAD_UP,
            KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_LEFT,
            KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_DPAD_CENTER,
            KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_BACK,
        )

        private val MEDIA_KEYS = setOf(
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE,
            KeyEvent.KEYCODE_MEDIA_REWIND,
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
        )
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        setupWebView()

        // Always start at the dulo.mov home screen (ignore any saved WebView URL).
        binding.webview.loadUrl(HOME_URL)
    }

    override fun onPlaybackMeta(json: String) {
        try {
            lastPlaybackMeta = JSONObject(json)
        } catch (e: Exception) {
            Log.w(TAG, "bad playback meta", e)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val webView = binding.webview
        val settings = webView.settings

        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        @Suppress("DEPRECATION")
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.userAgentString = TV_USER_AGENT
        settings.loadWithOverviewMode = true
        settings.useWideViewPort = true
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        // Embedded players (found live: dulo.site's vidstuck.cc frame) put a CSS
        // filter on <video>; on the Fire TV WebView that drops the video layer -
        // sound and subtitles play over a black screen. Injected at document
        // start into every frame, including cross-origin ones our page scripts
        // can't reach. Confirmed live: removing the filter brought the picture back.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                "(function(){function add(){" +
                    "var p=document.head||document.documentElement;" +
                    "if(!p){setTimeout(add,20);return;}" +
                    "if(document.getElementById('dulo-no-filter'))return;" +
                    "var s=document.createElement('style');s.id='dulo-no-filter';" +
                    "s.textContent='video{filter:none !important;-webkit-filter:none !important;" +
                    "backdrop-filter:none !important;-webkit-backdrop-filter:none !important;" +
                    "background:transparent !important;}';" +
                    "p.appendChild(s);}" +
                    "add();document.addEventListener('DOMContentLoaded',add);})();",
                setOf("*")
            )
            // Dulo-style seek/play-pause/OSD inside embedded player frames.
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                assets.open("tv_frame_player.js").bufferedReader().use { it.readText() },
                setOf("*")
            )
        }

        webView.isFocusable = true
        webView.isFocusableInTouchMode = true
        webView.requestFocus()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                Log.d(TAG, "navigate url=$url")
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                Log.d(TAG, "page finished url=$url")
                if (view != null) {
                    injectScripts(view, url?.let { Uri.parse(it).host })
                    if (autoPlayOnDuloSite && Uri.parse(url ?: "").host == "dulo.site") {
                        autoPlayOnDuloSite = false
                        pressDuloSitePlay()
                    }
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                binding.webview.visibility = View.GONE
                binding.fullscreenContainer.visibility = View.VISIBLE
                binding.fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    )
                )
            }

            override fun onHideCustomView() {
                exitFullscreen()
            }
        }
    }

    /** Shared cleanup for leaving a WebChromeClient custom (fullscreen) view. */
    private fun exitFullscreen() {
        binding.fullscreenContainer.visibility = View.GONE
        binding.fullscreenContainer.removeAllViews()
        binding.webview.visibility = View.VISIBLE
        customViewCallback?.onCustomViewHidden()
        customView = null
        customViewCallback = null
    }

    /** True once the WebView is showing Dulo's own home page (root path). */
    private fun isOnHome(): Boolean {
        val url = binding.webview.url ?: return false
        val uri = Uri.parse(url)
        val samehost = isTrustedHost(uri.host)
        val rootPath = uri.path?.trim('/').isNullOrEmpty()
        return samehost && rootPath
    }

    private fun isTrustedHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val h = host.lowercase()
        return TRUSTED_HOST_ALLOWLIST.any { h == it || h.endsWith(".$it") } ||
            Regex("^take\\d+(flix|tv|movies)\\.[a-z0-9-]+$").matches(h)
    }

    /**
     * DuloTvBridge exposes onPlaybackMeta/log to whatever page currently holds
     * the WebView. Attaching it once at setup meant any third-party site reached
     * via a link could call it too - narrow, since only those two methods exist
     * today, but a loaded gun for the next one added. Attach/detach it per page
     * load instead, gated on the same trusted-host allowlist as tv_playback.js.
     */
    private fun updateJsBridge(webView: WebView, host: String?) {
        val trusted = isTrustedHost(host)
        if (trusted && !jsBridgeAttached) {
            webView.addJavascriptInterface(DuloTvJsBridge(this), "DuloTvBridge")
            jsBridgeAttached = true
        } else if (!trusted && jsBridgeAttached) {
            webView.removeJavascriptInterface("DuloTvBridge")
            jsBridgeAttached = false
        }
    }

    private fun injectScripts(webView: WebView, host: String?) {
        // Spatial D-pad navigation is generic/non-destructive - safe on any site.
        injectAsset(webView, "tv_navigation.js")
        webView.evaluateJavascript(
            "if (window.__duloTvNavRefresh) window.__duloTvNavRefresh();",
            null
        )

        updateJsBridge(webView, host)

        if (!isTrustedHost(host)) {
            Log.d(TAG, "host=$host not trusted; skipping playback extras")
            return
        }

        injectAsset(webView, "tv_playback.js")
    }

    private fun goHome() {
        binding.webview.loadUrl(HOME_URL)
        Toast.makeText(this, "Home", Toast.LENGTH_SHORT).show()
    }

    private fun injectAsset(webView: WebView, assetName: String) {
        try {
            val script = assets.open(assetName).bufferedReader().use { it.readText() }
            webView.evaluateJavascript(script) { result ->
                Log.d(TAG, "injected $assetName result=$result")
            }
        } catch (e: Exception) {
            Log.e(TAG, "failed to inject $assetName", e)
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_CAPTIONS, KeyEvent.KEYCODE_INFO -> {
                    showMainMenu()
                    return true
                }
                KeyEvent.KEYCODE_SEARCH -> {
                    openSearch()
                    return true
                }
            }
        }
        if (customView != null) {
            // True Fullscreen-API video: no overlay UI of ours applies here at
            // all, hand everything to the native page.
            return super.dispatchKeyEvent(event)
        }
        // Fire TV remote hardware media buttons (Play/Pause, Rewind, Fast Forward):
        // route directly to the active player (embedded frame or Dulo's player)
        // so they stay in sync instead of being swallowed or double-fired.
        if (event.keyCode in MEDIA_KEYS) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                forwardMediaKeyToPage(event.keyCode)
            }
            return true
        }
        // D-pad always routes through our spatial-nav bridge below and we always
        // consume it (never fall through to super.dispatchKeyEvent for these
        // keys). An earlier version let Left/Right bypass to the page natively
        // for seeking; falling through to Android's default key handling that
        // way is what let the OS itself intercept them as media-session
        // transport keys during playback (observed as Left/Right toggling
        // play/pause instead of seeking) - a Kodi-style player needs full
        // control of D-pad, not a native pass-through. Seeking (with
        // acceleration on repeated presses) and direct play/pause toggling are
        // now both implemented ourselves in tv_playback.js instead.
        if (event.action == KeyEvent.ACTION_DOWN && event.keyCode in DPAD_KEYS) {
            Log.d(
                TAG,
                "key down code=${event.keyCode} (${KeyEvent.keyCodeToString(event.keyCode)}) " +
                    "repeat=${event.repeatCount}"
            )
            val direction = dpadDirection(event.keyCode)
            if (direction != null) {
                // repeatCount > 0 means this is the OS's own auto-repeat echo from
                // a held-down key, not a new press - Android fires these as
                // additional ACTION_DOWN events (not a separate key-up/down pair)
                // at whatever rate the platform's repeat timer uses. Forwarding
                // those too made holding a direction fire many rapid seek
                // presses, compounding our own streak-based acceleration
                // explosively (a single "hold" jumped over 600 seconds). Only
                // forward genuinely new presses; silently ignore repeat echoes.
                if (event.repeatCount == 0) {
                    forwardDpadToPage(direction, event)
                } else if (event.repeatCount == HOLD_REPEATS && (direction == "up" || direction == "down")) {
                    // Held Up/Down: jump to the page's top/bottom bar (once per hold).
                    binding.webview.evaluateJavascript(
                        "window.__duloTvJumpChrome && window.__duloTvJumpChrome('$direction');", null
                    )
                }
                return true
            }
            // BACK isn't mapped to a direction - fall through to
            // onKeyDown's dedicated back-stack handling, unchanged.
        }
        return super.dispatchKeyEvent(event)
    }

    /** Same movie on dulo.site (better releases); both sites use TMDB ids. */
    private fun openOnDuloSite() {
        val m = Regex("/(?:watch|title)/(movie|tv)/(\\d+)").find(Uri.parse(binding.webview.url ?: "").path.orEmpty())
        val target = if (m != null) "https://dulo.site/?info=${m.groupValues[1]}:${m.groupValues[2]}" else "https://dulo.site/"
        autoPlayOnDuloSite = m != null
        binding.webview.loadUrl(target)
    }

    // Set by openOnDuloSite: once dulo.site's title page is up, press its Play
    // button for the user so the menu entry goes straight into the movie.
    private var autoPlayOnDuloSite = false

    private fun pressDuloSitePlay(tries: Int = 30) {
        // Click Play until the movie's player frame exists - a click made before
        // the page has hydrated is silently ignored (found live).
        binding.webview.evaluateJavascript(
            "(function(){" +
                "if([].some.call(document.querySelectorAll('iframe'),function(f){return f.src&&!/youtube/.test(f.src)}))return 'playing';" +
                "var b=[].find.call(document.querySelectorAll('a,button'),function(x){return /^\\s*play\\s*$/i.test(x.textContent||'')});" +
                "if(b)b.click();return 'waiting'})()"
        ) { result ->
            if (result != "\"playing\"" && tries > 1) {
                binding.webview.postDelayed({ pressDuloSitePlay(tries - 1) }, 800)
            }
        }
    }

    /** Same movie/show on flixat9.org; both sites use TMDB ids. */
    private fun openOnFlixat9() {
        val m = Regex("/(?:watch|title)/(movie|tv)/(\\d+)").find(Uri.parse(binding.webview.url ?: "").path.orEmpty())
        val target = if (m != null) "https://flixat9.org/watch/${m.groupValues[1]}/${m.groupValues[2]}" else "https://flixat9.org/"
        binding.webview.loadUrl(target)
    }

    private fun showMainMenu() {
        AlertDialog.Builder(this)
            .setTitle("Dulo TV")
            .setItems(
                arrayOf(
                    "Home",
                    "Search",
                    "Subtitles",
                    "Audio track",
                    "Speed",
                    "Play on dulo.site",
                    "Play on flixat9",
                )
            ) { dialog, which ->
                when (which) {
                    0 -> goHome()
                    1 -> openSearch()
                    2 -> withPlaybackState(::openSubtitleDialog)
                    3 -> withPlaybackState(::openAudioDialog)
                    4 -> withPlaybackState(::openSpeedDialog)
                    5 -> openOnDuloSite()
                    6 -> openOnFlixat9()
                }
                dialog.dismiss()
            }
            .setNegativeButton("Close", null)
            .show()
            .also { wrapListNavigation(it) }
    }

    /** Finds and opens dulo.mov's own search UI (input or icon trigger). */
    private fun openSearch() {
        binding.webview.evaluateJavascript(
            "(window.__duloTvOpenSearch ? window.__duloTvOpenSearch() : false);"
        ) { result ->
            runOnUiThread {
                if (result != "true") {
                    // No search control on the current page (e.g. a watch/player
                    // page, which doesn't have one at all) - go home first, where
                    // dulo.mov's persistent header search always lives, then retry
                    // once it's loaded and scripts are re-injected.
                    goHome()
                    binding.webview.postDelayed({
                        binding.webview.evaluateJavascript(
                            "window.__duloTvOpenSearch && window.__duloTvOpenSearch();",
                            null
                        )
                    }, 1500)
                }
            }
        }
    }

    private fun withPlaybackState(action: (JSONObject) -> Unit) {
        binding.webview.evaluateJavascript(
            "(window.__duloTvGetPlaybackState ? window.__duloTvGetPlaybackState() : null);"
        ) { raw ->
            runOnUiThread {
                action(parseJsJson(raw))
            }
        }
    }

    private fun parseJsJson(raw: String?): JSONObject {
        if (raw.isNullOrBlank() || raw == "null") return lastPlaybackMeta
        return try {
            val parsed = JSONTokener(raw).nextValue()
            when (parsed) {
                is String -> JSONObject(parsed)
                is JSONObject -> parsed
                else -> lastPlaybackMeta
            }
        } catch (e: Exception) {
            Log.w(TAG, "parseJsJson failed: $raw", e)
            lastPlaybackMeta
        }
    }

    private fun openSubtitleDialog(state: JSONObject) {
        val items = mutableListOf<String>()
        val actions = mutableListOf<() -> Unit>()

        items.add("Off — built-in subtitles")
        actions.add { selectTextTrack(-1) }

        val textTracks = state.optJSONArray("textTracks") ?: JSONArray()
        for (i in 0 until textTracks.length()) {
            val tr = textTracks.optJSONObject(i) ?: continue
            items.add(tr.optString("label", "Track ${i + 1}"))
            val idx = tr.optInt("index", i)
            actions.add { selectTextTrack(idx) }
        }

        items.add("Search OpenSubtitles (en, hi, ta, te…)")
        actions.add { searchOpenSubtitles(state) }

        items.add("Set OpenSubtitles API key…")
        actions.add { promptOpenSubtitlesApiKey() }

        showChoiceDialog("Subtitles", items, actions)
    }

    private fun openAudioDialog(state: JSONObject) {
        val audioTracks = state.optJSONArray("audioTracks") ?: JSONArray()
        if (audioTracks.length() == 0) {
            Toast.makeText(this, "No alternate audio tracks available for this video", Toast.LENGTH_SHORT).show()
            return
        }
        val items = mutableListOf<String>()
        val actions = mutableListOf<() -> Unit>()
        for (i in 0 until audioTracks.length()) {
            val tr = audioTracks.optJSONObject(i) ?: continue
            items.add(tr.optString("label", "Audio ${i + 1}"))
            val idx = tr.optInt("index", i)
            actions.add { selectAudioTrack(idx) }
        }
        showChoiceDialog("Audio track", items, actions)
    }

    // playbackRate is a standard <video> property, always available regardless
    // of the site's own player - unlike quality, which would require reaching
    // into dulo.mov's specific hls.js instance (no reference to it is exposed
    // on window or the video element for script injected after page load to
    // find, so quality selection isn't offered here at all).
    private fun openSpeedDialog(state: JSONObject) {
        // An embedded player's speed isn't visible to the page state; use the last pick.
        val currentRate = if (state.has("playbackRate")) state.optDouble("playbackRate", lastRate) else lastRate
        val items = mutableListOf<String>()
        val actions = mutableListOf<() -> Unit>()
        for (rate in SPEED_OPTIONS) {
            val mark = if (Math.abs(rate - currentRate) < 0.01) " ✓" else ""
            items.add("${rate}x$mark")
            actions.add { setPlaybackRate(rate) }
        }
        showChoiceDialog("Playback speed", items, actions)
    }

    private fun showChoiceDialog(title: String, items: List<String>, actions: List<() -> Unit>) {
        AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(items.toTypedArray()) { dialog, which ->
                if (which in actions.indices) actions[which].invoke()
                dialog.dismiss()
            }
            .setNegativeButton("Close", null)
            .show()
            .also { wrapListNavigation(it) }
    }

    /** Up on the first entry goes to the last, Down on the last back to the first. */
    private fun wrapListNavigation(dialog: AlertDialog) {
        val list = dialog.listView ?: return
        list.setOnKeyListener { _, keyCode, event ->
            if (event.action != KeyEvent.ACTION_DOWN) return@setOnKeyListener false
            val last = list.count - 1
            when {
                keyCode == KeyEvent.KEYCODE_DPAD_UP && list.selectedItemPosition == 0 -> {
                    list.setSelection(last); true
                }
                keyCode == KeyEvent.KEYCODE_DPAD_DOWN && list.selectedItemPosition == last -> {
                    list.setSelection(0); true
                }
                else -> false
            }
        }
    }

    private fun selectTextTrack(index: Int) {
        if (index < 0) {
            binding.webview.evaluateJavascript(
                """
                (function(){
                  var v=document.querySelector('video');
                  if(!v||!v.textTracks)return;
                  for(var i=0;i<v.textTracks.length;i++) v.textTracks[i].mode='disabled';
                  var ext=document.getElementById('dulo-external-subtitle-track');
                  if(ext) ext.track.mode='disabled';
                })();
                """.trimIndent(),
                null
            )
            return
        }
        binding.webview.evaluateJavascript(
            "window.__duloTvSelectTextTrack($index);",
            null
        )
    }

    private fun selectAudioTrack(index: Int) {
        binding.webview.evaluateJavascript(
            "window.__duloTvSelectAudioTrack($index);",
            null
        )
    }

    private var lastRate = 1.0

    private fun setPlaybackRate(rate: Double) {
        lastRate = rate
        // An embedded player (dulo.site) gets the speed as a message; Dulo's own
        // player through tv_playback.js as before.
        binding.webview.evaluateJavascript(
            "(function(){var f=window.__duloTvPlayerFrame&&window.__duloTvPlayerFrame();" +
                "if(f&&f.contentWindow){f.contentWindow.postMessage({duloTvRate:$rate},'*');return;}" +
                "window.__duloTvSetPlaybackRate&&window.__duloTvSetPlaybackRate($rate);})()",
            null
        )
    }

    private fun searchOpenSubtitles(state: JSONObject) {
        val apiKey = PlaybackPrefs.getOpenSubtitlesApiKey(this)
        if (apiKey.isBlank()) {
            Toast.makeText(
                this,
                "Add a free OpenSubtitles API key first (Menu → Set API key)",
                Toast.LENGTH_LONG
            ).show()
            promptOpenSubtitlesApiKey()
            return
        }
        var query = state.optString("title", "").trim()
        if (query.isBlank()) query = "movie"
        val langs = PlaybackPrefs.getSubtitleLanguages(this)
        Toast.makeText(this, "Searching subtitles…", Toast.LENGTH_SHORT).show()
        Thread {
            val client = OpenSubtitlesClient(apiKey)
            val results = client.search(query, langs)
            runOnUiThread {
                // The activity may have been backed out of / destroyed while this
                // background search was in flight - AlertDialog.Builder(this).show()
                // against a dead window throws WindowManager.BadTokenException.
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (results.isEmpty()) {
                    Toast.makeText(this, "No subtitles found for \"$query\"", Toast.LENGTH_LONG).show()
                    return@runOnUiThread
                }
                val labels = results.map { "${it.language.uppercase()} — ${it.release}" }.toTypedArray()
                AlertDialog.Builder(this)
                    .setTitle("OpenSubtitles")
                    .setItems(labels) { _, which ->
                        downloadAndApplySubtitle(client, results[which])
                    }
                    .show()
            }
        }.start()
    }

    private fun downloadAndApplySubtitle(client: OpenSubtitlesClient, result: OpenSubtitlesClient.SubtitleResult) {
        Toast.makeText(this, "Downloading…", Toast.LENGTH_SHORT).show()
        Thread {
            val srt = client.downloadSubtitle(result.downloadPath)
            if (isFinishing || isDestroyed) return@Thread
            if (srt.isNullOrBlank()) {
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        Toast.makeText(this, "Subtitle download failed", Toast.LENGTH_LONG).show()
                    }
                }
                return@Thread
            }
            val vtt = SubtitleFormat.srtToVtt(srt)
            // Pass base64 as-is and let JS decode it as UTF-8 (atob() alone mangles
            // anything outside ASCII, which breaks hi/ta/te/etc. subtitles).
            val b64 = Base64.encodeToString(vtt.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                binding.webview.evaluateJavascript(
                    "window.__duloTvApplySubtitle(${JSONObject.quote(b64)}, " +
                        "${JSONObject.quote(result.language)});",
                    null
                )
                Toast.makeText(this, "Subtitle loaded", Toast.LENGTH_SHORT).show()
            }
        }.start()
    }

    private fun promptOpenSubtitlesApiKey() {
        val input = EditText(this).apply {
            setText(PlaybackPrefs.getOpenSubtitlesApiKey(this@MainActivity))
            hint = "OpenSubtitles API key"
        }
        AlertDialog.Builder(this)
            .setTitle("OpenSubtitles API key")
            .setMessage("Free key: opensubtitles.com → Consumers. Same service family Kodi subtitle addons use.")
            .setView(input)
            .setPositiveButton("Save") { _, _ ->
                PlaybackPrefs.setOpenSubtitlesApiKey(this, input.text.toString())
                Toast.makeText(this, "API key saved", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun dpadDirection(keyCode: Int): String? = when (keyCode) {
        KeyEvent.KEYCODE_DPAD_LEFT -> "left"
        KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
        KeyEvent.KEYCODE_DPAD_UP -> "up"
        KeyEvent.KEYCODE_DPAD_DOWN -> "down"
        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> "enter"
        else -> null
    }

    private fun forwardDpadToPage(direction: String, event: KeyEvent? = null) {
        binding.webview.evaluateJavascript(
            "window.__duloTvHandleKey && window.__duloTvHandleKey('$direction');"
        ) { result ->
            // "tap:rx,ry" = user pressed Enter on a cross-origin player <iframe>:
            // DOM .click() on an <iframe> is a no-op, so dispatch a real native
            // touch tap at the iframe's center to click its embedded Play button.
            if (result != null && result.startsWith("\"tap:")) {
                val parts = result.trim('"').removePrefix("tap:").split(",")
                val rx = parts.getOrNull(0)?.toFloatOrNull()
                val ry = parts.getOrNull(1)?.toFloatOrNull()
                if (rx != null && ry != null) {
                    runOnUiThread { tapWebView(rx, ry) }
                    return@evaluateJavascript
                }
            }
            // "native" = focus is on an embedded player frame: deliver the key to
            // the WebView itself so it reaches the frame's own key handling.
            if (result == "\"native\"" && event != null) {
                runOnUiThread {
                    binding.webview.dispatchKeyEvent(KeyEvent(event))
                    binding.webview.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, event.keyCode))
                }
            }
        }
    }

    private fun tapWebView(rx: Float, ry: Float) {
        val w = binding.webview.width
        val h = binding.webview.height
        if (w <= 0 || h <= 0) return
        val x = (w * rx).coerceIn(1f, (w - 1).toFloat())
        val y = (h * ry).coerceIn(1f, (h - 1).toFloat())
        val downTime = SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, x, y, 0)
        val up = MotionEvent.obtain(downTime, downTime + 40, MotionEvent.ACTION_UP, x, y, 0)
        Log.d(TAG, "native tap webview at ($x, $y)")
        binding.webview.dispatchTouchEvent(down)
        binding.webview.dispatchTouchEvent(up)
        down.recycle()
        up.recycle()
    }

    private fun forwardMediaKeyToPage(keyCode: Int) {
        val frameKey = when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE -> "playpause"
            KeyEvent.KEYCODE_MEDIA_REWIND -> "left"
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "right"
            else -> return
        }
        val duloCall = when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ->
                "window.__duloTvTogglePlayPause && window.__duloTvTogglePlayPause();"
            KeyEvent.KEYCODE_MEDIA_PLAY ->
                "window.__duloTvSetPlaying && window.__duloTvSetPlaying(true);"
            KeyEvent.KEYCODE_MEDIA_PAUSE ->
                "window.__duloTvSetPlaying && window.__duloTvSetPlaying(false);"
            KeyEvent.KEYCODE_MEDIA_REWIND ->
                "window.__duloTvSeek && window.__duloTvSeek('left');"
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD ->
                "window.__duloTvSeek && window.__duloTvSeek('right');"
            else -> return
        }
        binding.webview.evaluateJavascript(
            "(function(){var f=window.__duloTvPlayerFrame&&window.__duloTvPlayerFrame();" +
                "if(f&&f.contentWindow){f.contentWindow.postMessage({duloTvKey:'$frameKey'},'*');return;}" +
                "$duloCall})();",
            null
        )
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            // BACK was previously handled purely as WebView-history/Home
            // navigation, with zero awareness of in-page overlay state (the
            // site's own Subtitles/Settings panels, e.g.) - so closing one of
            // those fell through straight to goBack()/goHome() instead of
            // just dismissing the panel, landing on "some irrelevant page"
            // instead of the still-playing video underneath. Ask the page
            // first whether it just closed something itself; only fall back
            // to native navigation if it says there was nothing to close.
            // evaluateJavascript is async, so the key press is consumed
            // immediately and the actual decision happens in the callback.
            if (customView == null) {
                binding.webview.evaluateJavascript(
                    "(window.__duloTvHandleBack ? window.__duloTvHandleBack() : false);"
                ) { result ->
                    if (result != "true") {
                        runOnUiThread { performNativeBack() }
                    }
                }
                return true
            }
            performNativeBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun performNativeBack() {
        when {
            // Leave fullscreen video first rather than navigating underneath it.
            customView != null -> exitFullscreen()
            binding.webview.canGoBack() -> {
                // Skip same-page #hash-only entries (e.g. clicking server tabs on
                // take2flix.st) so Back returns to the actual previous screen.
                val list = binding.webview.copyBackForwardList()
                val curIdx = list.currentIndex
                val curBase = (list.getItemAtIndex(curIdx)?.url ?: "").substringBefore('#')
                var targetIdx = curIdx - 1
                while (targetIdx > 0 && (list.getItemAtIndex(targetIdx)?.url ?: "").substringBefore('#') == curBase) {
                    targetIdx--
                }
                val steps = targetIdx - curIdx
                if (steps < 0 && binding.webview.canGoBackOrForward(steps)) {
                    Log.d(TAG, "back -> webView.goBackOrForward($steps)")
                    binding.webview.goBackOrForward(steps)
                } else {
                    Log.d(TAG, "back -> webView.goBack()")
                    binding.webview.goBack()
                }
            }
            // Not on the home screen yet: one more Back takes the user there...
            !isOnHome() -> goHome()
            // ...and pressing Back again from home actually exits the app.
            else -> finish()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        binding.webview.saveState(outState)
    }

    override fun onPause() {
        binding.webview.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        binding.webview.onResume()
    }

    override fun onDestroy() {
        binding.webview.apply {
            clearHistory()
            clearCache(true)
            loadUrl("about:blank")
            onPause()
            removeAllViews()
            destroyDrawingCache()
            destroy()
        }
        super.onDestroy()
    }
}
