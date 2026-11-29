// CloudGram's Android activity. It replaces the one `tauri android init`
// generates: scripts/android-patch.mjs copies it in, under the app's package,
// and adds the Share intent filters to the manifest.
//
// Beyond the generated one, it notes files shared to CloudGram (Share →
// CloudGram, from a file manager, gallery or any app) in the cache's `shared/`
// folder, one JSON file per share, for the app to upload (src-tauri/src/shared.rs).
// Text shared on its own, such as a link, is kept as a .txt file.
//
// It also keeps transfers at full speed in the background: the web app reports
// them through `CloudGramAndroid.transfers` (src/adapters/browser/androidTransfers.ts),
// and while any run, TransferService keeps the app going and the page isn't paused.
package __PACKAGE__

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.lifecycle.Lifecycle
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Not again when the activity is only recreated (rotation, theme): that share was noted already.
    if (savedInstanceState == null) keepShared(intent)
  }

  // Shared while CloudGram was open: the app takes it when it comes back to the front.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    keepShared(intent)
  }

  /** The web app's view: kept running in the background while files transfer. */
  private var webView: WebView? = null
  /** Files are uploading or downloading, as the web app last said. Only touched on the main thread. */
  private var transferring = false
  private var askedToNotify = false

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    // Its renderer keeps the app's priority when hidden, rather than dropping to a background one's.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
    }
    // Before the page loads (the base activity loads it after this), so the page finds it from the start.
    webView.addJavascriptInterface(TransfersBridge(), "CloudGramAndroid")
  }

  override fun onPause() {
    super.onPause()
    // Put away mid-transfer: undo the pause the base activity gives the page, so transfers keep going.
    if (transferring) webView?.onResume()
  }

  override fun onDestroy() {
    // The page goes with the activity, and its transfers with it.
    TransferService.hide(this)
    super.onDestroy()
  }

  private fun setTransfers(count: Int, text: String) {
    val was = transferring
    transferring = count > 0
    if (transferring) {
      if (!was) askToNotify()
      TransferService.show(this, text)
    } else {
      TransferService.hide(this)
      // Done while in the background: let the page rest as the base activity would have.
      if (was && !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) webView?.onPause()
    }
  }

  /** Android 13+ shows the transfer notification only if allowed: asked once, when transfers first start. */
  private fun askToNotify() {
    if (askedToNotify || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    askedToNotify = true
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY_REQUEST)
    }
  }

  /** What the page calls; on the webview's own thread, so handed to the main one. */
  private inner class TransfersBridge {
    @JavascriptInterface
    fun transfers(count: Int, text: String) {
      runOnUiThread { setTransfers(count, text) }
    }
  }

  private fun keepShared(intent: Intent?) {
    if (intent == null) return
    // Reopened from Recents: shared before, and the right to read it is gone.
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
    try {
      val uris = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        Intent.ACTION_SEND_MULTIPLE ->
          IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else -> return
      }.ifEmpty { fromClip(intent) }.distinct()

      val files = JSONArray()
      for (uri in uris) files.put(describe(uri, intent.type))
      if (files.length() == 0) {
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)
        if (!text.isNullOrBlank()) files.put(textFile(text, intent.getStringExtra(Intent.EXTRA_SUBJECT)))
      }
      if (files.length() == 0) return

      val inbox = File(cacheDir, "shared").apply { mkdirs() }
      val name = "${System.currentTimeMillis()}-${System.nanoTime()}"
      // Written whole, then renamed: the app never reads half a note.
      val partial = File(inbox, "$name.part")
      partial.writeText(files.toString())
      partial.renameTo(File(inbox, "$name.json"))
      // Done with: don't note it again if the activity is recreated from this intent.
      intent.action = null
    } catch (error: Exception) {
      Log.e("CloudGram", "Couldn't keep a shared file", error)
    }
  }

  /** Some apps put what they share only in the clip data. */
  private fun fromClip(intent: Intent): List<Uri> {
    val clip = intent.clipData ?: return emptyList()
    return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
  }

  private fun describe(uri: Uri, sharedType: String?): JSONObject {
    var name: String? = null
    var size = -1L
    try {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { row ->
        if (row.moveToFirst()) {
          val nameAt = row.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (nameAt >= 0 && !row.isNull(nameAt)) name = row.getString(nameAt)
          val sizeAt = row.getColumnIndex(OpenableColumns.SIZE)
          if (sizeAt >= 0 && !row.isNull(sizeAt)) size = row.getLong(sizeAt)
        }
      }
    } catch (_: Exception) {
      // Not a content provider that answers queries (a file:// URI, say): fall back below.
    }
    if (uri.scheme == "file") {
      uri.path?.let { File(it) }?.let { local ->
        if (name == null) name = local.name
        if (size < 0 && local.isFile) size = local.length()
      }
    }
    if (size < 0) {
      size = try {
        contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
      } catch (_: Exception) {
        -1L
      }
    }
    val type = contentResolver.getType(uri) ?: sharedType?.takeUnless { it.endsWith("/*") }
    return JSONObject().apply {
      put("uri", uri.toString())
      put("name", name ?: uri.lastPathSegment)
      // Unknown (-1): the app copies the file to learn it.
      put("size", size)
      put("type", type ?: "")
    }
  }

  private fun textFile(text: String, subject: String?): JSONObject {
    val stamp = SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(Date())
    val title = subject?.replace(Regex("[\\\\/:*?\"<>|\\n\\r]"), " ")?.trim()?.take(80)?.ifBlank { null }
    // A folder of its own, so two shares with the same subject don't overwrite each other.
    val folder = File(cacheDir, "shared-text/${System.nanoTime()}").apply { mkdirs() }
    val file = File(folder, "${title ?: "Shared text $stamp"}.txt")
    file.writeText(text)
    return JSONObject().apply {
      put("uri", Uri.fromFile(file).toString())
      put("name", file.name)
      put("size", file.length())
      put("type", "text/plain")
    }
  }

  private companion object {
    const val NOTIFY_REQUEST = 7301
  }
}
