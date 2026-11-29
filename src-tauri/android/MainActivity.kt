// CloudGram's Android activity. It replaces the one `tauri android init`
// generates: scripts/android-share.mjs copies it in, under the app's package,
// and adds the Share intent filters to the manifest.
//
// Beyond the generated one, it notes files shared to CloudGram (Share →
// CloudGram, from a file manager, gallery or any app) in the cache's `shared/`
// folder, one JSON file per share, for the app to upload (src-tauri/src/shared.rs).
// Text shared on its own, such as a link, is kept as a .txt file.
package __PACKAGE__

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import androidx.activity.enableEdgeToEdge
import androidx.core.content.IntentCompat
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
}
