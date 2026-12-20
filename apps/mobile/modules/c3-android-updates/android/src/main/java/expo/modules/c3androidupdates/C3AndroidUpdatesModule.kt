package expo.modules.c3androidupdates

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HttpsURLConnection

class UpdateFileProvider : FileProvider()

class C3AndroidUpdatesModule : Module() {
  private val activeDownload = AtomicReference<AtomicBoolean?>(null)

  @Volatile private var verifiedApk: File? = null

  override fun definition() = ModuleDefinition {
    Name("C3AndroidUpdates")
    Events("onDownloadProgress")

    Function("cancelDownload") {
      activeDownload.get()?.set(true)
    }

    AsyncFunction("download").Coroutine {
        url: String,
        version: String,
        build: Int,
        size: Double,
        sha256: String
      ->
      withContext(Dispatchers.IO) {
        download(url, version, build, size.toLong(), sha256)
      }
    }

    AsyncFunction("install").Coroutine<String> {
      withContext(Dispatchers.Main) {
        val activity = requireNotNull(appContext.currentActivity)
        val apk = checkNotNull(verifiedApk?.takeIf { it.isFile })
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
          activity.startActivity(
            Intent(
              Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
              Uri.parse("package:${activity.packageName}")
            )
          )
          "permission"
        } else {
          val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.c3-updates", apk)
          activity.startActivity(
            Intent(Intent.ACTION_VIEW)
              .setDataAndType(uri, APK_MIME)
              .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          )
          "installer"
        }
      }
    }
  }

  private fun download(
    url: String,
    version: String,
    build: Int,
    size: Long,
    sha256: String
  ): String {
    val context = requireNotNull(appContext.reactContext)
    check(context.packageName == "tech.ziqi.c3code.mobile")
    val cancelled = AtomicBoolean()
    check(activeDownload.compareAndSet(null, cancelled))
    val apk = File(context.cacheDir, "c3-android-update/C3-Code-Android.apk")
    var keepApk = false
    try {
      verifiedApk = null
      apk.delete()
      check(apk.parentFile?.isDirectory == true || apk.parentFile?.mkdirs() == true)
      val connection = URL(url).openConnection() as HttpsURLConnection
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        connection.setRequestProperty("Cache-Control", "no-cache")
        if (connection.responseCode != 200 ||
          connection.contentType?.substringBefore(';')?.trim()?.lowercase()
          !in setOf(APK_MIME, "application/octet-stream")
        ) {
          return "unavailable"
        }
        val digest = MessageDigest.getInstance("SHA-256")
        var written = 0L
        var reported = -1
        connection.inputStream.use { input ->
          apk.outputStream().buffered().use { output ->
            val buffer = ByteArray(64 * 1024)
            while (!cancelled.get()) {
              val count = input.read(buffer)
              if (count == -1) break
              written += count
              if (written > size) return "invalid"
              output.write(buffer, 0, count)
              digest.update(buffer, 0, count)
              val progress = (written * 100.0 / size).toInt()
              if (progress != reported) {
                sendEvent("onDownloadProgress", mapOf("percent" to progress))
                reported = progress
              }
            }
          }
        }
        if (cancelled.get()) return "cancelled"
        if (written != size || digest.digest().joinToString("") { "%02x".format(it) } != sha256) {
          return "invalid"
        }
      } finally {
        connection.disconnect()
      }

      val manager = context.packageManager
      val installed = manager.getPackageInfo(context.packageName, signingFlags)
      val candidate = manager.getPackageArchiveInfo(apk.path, signingFlags) ?: return "invalid"
      if (candidate.packageName != installed.packageName ||
        candidate.versionName != version ||
        candidate.buildNumber() != build.toLong() ||
        candidate.buildNumber() <= installed.buildNumber() ||
        !sameSigners(installed, candidate)
      ) {
        return "invalid"
      }

      if (cancelled.get()) return "cancelled"
      keepApk = true
      verifiedApk = apk
      return "verified"
    } catch (error: Exception) {
      if (cancelled.get()) return "cancelled"
      throw error
    } finally {
      if (!keepApk) apk.delete()
      activeDownload.set(null)
    }
  }

  @Suppress("DEPRECATION")
  private val signingFlags = if (Build.VERSION.SDK_INT >= 28) {
    PackageManager.GET_SIGNING_CERTIFICATES
  } else {
    PackageManager.GET_SIGNATURES
  }

  @Suppress("DEPRECATION")
  private fun PackageInfo.buildNumber() =
    if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()

  @Suppress("DEPRECATION")
  private fun sameSigners(installed: PackageInfo, candidate: PackageInfo): Boolean {
    val installedSigners = if (Build.VERSION.SDK_INT >= 28) {
      installed.signingInfo?.apkContentsSigners
    } else {
      installed.signatures
    }
    val candidateSigners = if (Build.VERSION.SDK_INT >= 28) {
      candidate.signingInfo?.apkContentsSigners
    } else {
      candidate.signatures
    }
    return !installedSigners.isNullOrEmpty() &&
      installedSigners.toSet() == candidateSigners?.toSet()
  }

  private companion object {
    const val APK_MIME = "application/vnd.android.package-archive"
  }
}
