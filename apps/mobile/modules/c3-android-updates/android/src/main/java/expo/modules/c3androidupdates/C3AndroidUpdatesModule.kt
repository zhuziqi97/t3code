package expo.modules.c3androidupdates

import android.content.Context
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
import java.io.InputStream
import java.io.OutputStream
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.ZipFile
import javax.net.ssl.HttpsURLConnection

class UpdateFileProvider : FileProvider()

class C3AndroidUpdatesModule : Module() {
  private val activeDownload = AtomicReference<AtomicBoolean?>(null)

  @Volatile private var verifiedApk: File? = null

  override fun definition() = ModuleDefinition {
    Name("C3AndroidUpdates")
    Events("onDownloadProgress")

    Function("supportedAbis") {
      Build.SUPPORTED_ABIS.toList()
    }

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

  @Suppress("TooGenericExceptionCaught")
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
    val request = DownloadRequest(url, version, build, size, sha256)
    var keepApk = false
    return try {
      val outcome = prepareAndVerify(context, apk, request, cancelled)
      if (outcome == "verified") {
        keepApk = true
        verifiedApk = apk
      }
      outcome
    } catch (error: Exception) {
      if (!cancelled.get()) throw error
      "cancelled"
    } finally {
      if (!keepApk) apk.delete()
      activeDownload.set(null)
    }
  }

  private fun prepareAndVerify(
    context: Context,
    apk: File,
    request: DownloadRequest,
    cancelled: AtomicBoolean
  ): String {
    verifiedApk = null
    apk.delete()
    if (!supportsArm64()) return "unsupported"
    check(apk.parentFile?.isDirectory == true || apk.parentFile?.mkdirs() == true)
    val downloaded = downloadApk(request, apk, cancelled)
    return if (downloaded == "downloaded") {
      verifyCandidate(context, apk, request, cancelled)
    } else {
      downloaded
    }
  }

  private fun downloadApk(
    request: DownloadRequest,
    apk: File,
    cancelled: AtomicBoolean
  ): String {
    val connection = URL(request.url).openConnection() as HttpsURLConnection
    return try {
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 15_000
      connection.readTimeout = 15_000
      connection.setRequestProperty("Cache-Control", "no-cache")
      if (!isDownloadResponse(connection)) {
        "unavailable"
      } else {
        val digest = MessageDigest.getInstance("SHA-256")
        val written = readResponse(connection, apk, request.size, cancelled, digest)
        downloadResult(written, request.size, request.sha256, digest, cancelled)
      }
    } finally {
      connection.disconnect()
    }
  }

  private fun readResponse(
    connection: HttpsURLConnection,
    apk: File,
    size: Long,
    cancelled: AtomicBoolean,
    digest: MessageDigest
  ): Long =
    connection.inputStream.use { input ->
      apk.outputStream().buffered().use { output ->
        copyResponse(input, output, size, cancelled, digest)
      }
    }

  private fun isDownloadResponse(connection: HttpsURLConnection): Boolean {
    if (connection.responseCode != 200) return false
    val contentType = connection.contentType?.substringBefore(';')?.trim()?.lowercase()
    return contentType == APK_MIME || contentType == "application/octet-stream"
  }

  private fun copyResponse(
    input: InputStream,
    output: OutputStream,
    size: Long,
    cancelled: AtomicBoolean,
    digest: MessageDigest
  ): Long {
    val buffer = ByteArray(64 * 1024)
    var written = 0L
    var reported = -1
    while (!cancelled.get()) {
      val count = input.read(buffer)
      if (count == -1) break
      written += count
      if (written > size) return -1
      output.write(buffer, 0, count)
      digest.update(buffer, 0, count)
      val progress = (written * 100.0 / size).toInt()
      if (progress != reported) {
        sendEvent("onDownloadProgress", mapOf("percent" to progress))
        reported = progress
      }
    }
    return written
  }

  private fun downloadResult(
    written: Long,
    size: Long,
    sha256: String,
    digest: MessageDigest,
    cancelled: AtomicBoolean
  ): String =
    when {
      written < 0 -> "invalid"
      cancelled.get() -> "cancelled"
      written != size || digest.digest().joinToString("") { "%02x".format(it) } != sha256 ->
        "invalid"
      else -> "downloaded"
    }

  private fun verifyCandidate(
    context: Context,
    apk: File,
    request: DownloadRequest,
    cancelled: AtomicBoolean
  ): String {
    val manager = context.packageManager
    val installed = manager.getPackageInfo(context.packageName, signingFlags)
    val candidate = manager.getPackageArchiveInfo(apk.path, signingFlags)
    return when {
      !supportsArm64() -> "unsupported"
      candidate == null || !isExpectedCandidate(installed, candidate, request) -> "invalid"
      !hasArm64OnlyAbis(apk) -> "invalid"
      cancelled.get() -> "cancelled"
      else -> "verified"
    }
  }

  private fun supportsArm64(): Boolean = Build.SUPPORTED_ABIS.contains(REQUIRED_ABI)

  private fun hasArm64OnlyAbis(apk: File): Boolean =
    runCatching {
      ZipFile(apk).use { zip ->
        val apkAbis = zip.entries().asSequence()
          .map { it.name }
          .filter { it.startsWith("lib/") && it.count { ch -> ch == '/' } >= 2 }
          .map { it.substringAfter("lib/").substringBefore('/') }
          .filter { it.isNotEmpty() }
          .toSet()
        apkAbis.isEmpty() || apkAbis == setOf(REQUIRED_ABI)
      }
    }.getOrDefault(false)

  private fun isExpectedCandidate(
    installed: PackageInfo,
    candidate: PackageInfo,
    request: DownloadRequest
  ): Boolean {
    val candidateBuild = candidate.buildNumber()
    val samePackage = candidate.packageName == installed.packageName
    val sameVersion = candidate.versionName == request.version
    val matchingIdentity = samePackage && sameVersion
    val newerBuild =
      candidateBuild == request.build.toLong() && candidateBuild > installed.buildNumber()
    return matchingIdentity && newerBuild && sameSigners(installed, candidate)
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
    const val REQUIRED_ABI = "arm64-v8a"
  }
}

private data class DownloadRequest(
  val url: String,
  val version: String,
  val build: Int,
  val size: Long,
  val sha256: String
)
