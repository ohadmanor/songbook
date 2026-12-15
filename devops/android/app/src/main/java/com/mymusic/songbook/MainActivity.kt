package com.mymusic.songbook

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInClient
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.api.ApiException

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    lateinit var googleSignInClient: GoogleSignInClient

    // Whether the YouTube key-shift helper was injected; read by the page through
    // AndroidApp.isYouTubePitchSupported() on the JavaBridge thread.
    @Volatile
    var youtubePitchSupported = false
        private set

    // Enabled only while the WebView has history to pop; kept in step with the
    // page stack by doUpdateVisitedHistory below.
    private val webViewBackCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            webView.goBack()
        }
    }

    val signInLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val task = GoogleSignIn.getSignedInAccountFromIntent(result.data)
        try {
            val account = task.getResult(ApiException::class.java)
            val idToken = account?.idToken
            if (idToken != null) {
                // Pass token to WebView
                webView.post {
                    webView.evaluateJavascript("javascript:handleNativeGoogleLogin('$idToken');", null)
                }
            } else {
                webView.post {
                    webView.evaluateJavascript("javascript:AndroidApp.showToast('Google Sign-In failed: No ID token');", null)
                }
            }
        } catch (e: ApiException) {
            webView.post {
                webView.evaluateJavascript("javascript:AndroidApp.showToast('Google Sign-In failed: ${e.statusCode}');", null)
            }
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val data: Intent? = result.data
        val results = if (result.resultCode == Activity.RESULT_OK) {
            val dataString = data?.dataString
            val clipData = data?.clipData
            if (clipData != null) {
                val count = clipData.itemCount
                Array(count) { i -> clipData.getItemAt(i).uri }
            } else if (dataString != null) {
                arrayOf(Uri.parse(dataString))
            } else {
                null
            }
        } else {
            null
        }
        filePathCallback?.onReceiveValue(results)
        filePathCallback = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Keep the screen on during performances
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // Configure Google Sign In
        val gso = GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestIdToken("821402914518-etia0o1b06pthsbk7ubnaadrh7u1bpc0.apps.googleusercontent.com")
            .requestEmail()
            .build()
        googleSignInClient = GoogleSignIn.getClient(this, gso)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            // Remove "; wv" to spoof a standard browser and bypass Google OAuth "disallowed_useragent"
            settings.userAgentString = settings.userAgentString.replace("; wv", "")
            
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.allowFileAccessFromFileURLs = false
            settings.allowUniversalAccessFromFileURLs = false
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            // The key-shift helper routes the YouTube audio through an AudioContext
            // inside the YouTube frame. The user's taps land in the app page, not in
            // that frame, so under the default gesture requirement the context would
            // never be allowed to start. Playback in this WebView is only ever
            // started from the app's own controls.
            settings.mediaPlaybackRequiresUserGesture = false

            webViewClient = object : WebViewClientCompat() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }

                override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                    super.doUpdateVisitedHistory(view, url, isReload)
                    webViewBackCallback.isEnabled = view.canGoBack()
                }
            }
            
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = filePathCallback
                    
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = "*/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                    }
                    
                    try {
                        fileChooserLauncher.launch(intent)
                    } catch (e: Exception) {
                        this@MainActivity.filePathCallback = null
                        return false
                    }
                    return true
                }
            }
            
            addJavascriptInterface(WebAppInterface(this@MainActivity), "AndroidApp")
        }

        setContentView(webView)

        // Back navigation must go through the dispatcher, not onBackPressed().
        // From targetSdk 35 the predictive back gesture is on by default and the
        // system stops calling onBackPressed() entirely, so the override this
        // replaced had gone dead: Back exited the app instead of stepping back
        // through the WebView's history. The callback stays disabled while there
        // is nothing to pop, which leaves the system's own "finish the activity"
        // handling in place at the first page.
        onBackPressedDispatcher.addCallback(this, webViewBackCallback)

        installYouTubePitchBridge()

        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    /**
     * Makes the YouTube play-along audio follow the song's displayed key.
     *
     * The player is a cross-origin iframe, so the app page cannot reach its audio.
     * This injects src/youtube-pitch-frame.js into the YouTube frame itself, where
     * the <video> is same-origin and can be pitch-shifted through Web Audio. The
     * page and the helper talk over postMessage; the helper's header comment
     * documents the protocol. Must run before the first loadUrl.
     */
    private fun installYouTubePitchBridge() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        val script = try {
            assets.open("www/src/youtube-pitch-frame.js").bufferedReader().use { it.readText() }
        } catch (e: IOException) {
            return
        }
        WebViewCompat.addDocumentStartJavaScript(webView, script, YOUTUBE_FRAME_ORIGINS)
        youtubePitchSupported = true
    }

    companion object {
        private val YOUTUBE_FRAME_ORIGINS = setOf(
            "https://www.youtube.com",
            "https://www.youtube-nocookie.com"
        )
    }

    class WebAppInterface(private val activity: MainActivity) {
        @JavascriptInterface
        fun startGoogleSignIn() {
            activity.runOnUiThread {
                val signInIntent = activity.googleSignInClient.signInIntent
                activity.signInLauncher.launch(signInIntent)
            }
        }
        
        @JavascriptInterface
        fun signOut() {
            activity.runOnUiThread {
                activity.googleSignInClient.signOut()
            }
        }

        @JavascriptInterface
        fun isYouTubePitchSupported(): Boolean = activity.youtubePitchSupported

        @JavascriptInterface
        fun showToast(toast: String) {
            activity.runOnUiThread {
                android.widget.Toast.makeText(activity, toast, android.widget.Toast.LENGTH_SHORT).show()
            }
        }

        @JavascriptInterface
        fun shareTextFile(filename: String, content: String) {
            try {
                val cacheDir = activity.cacheDir
                val tempFile = File(cacheDir, filename)
                tempFile.writeText(content)
                
                val authority = "${activity.packageName}.fileprovider"
                val uri = FileProvider.getUriForFile(activity, authority, tempFile)
                
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "application/json"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                
                val chooser = Intent.createChooser(shareIntent, "Export Setlist")
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                activity.runOnUiThread {
                    activity.startActivity(chooser)
                }
            } catch (e: Exception) {
                e.printStackTrace()
            }
        }
    }
}
