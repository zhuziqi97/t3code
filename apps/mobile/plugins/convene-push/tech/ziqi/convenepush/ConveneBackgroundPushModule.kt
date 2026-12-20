package tech.ziqi.convenepush

import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

internal class ConveneBackgroundPushModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {
  private val activityEvents = object : BaseActivityEventListener() {
    override fun onNewIntent(intent: Intent) {
      intent.getStringExtra("convene.publication")?.let {
        ConvenePushService.pendingClick.set(it)
        intent.removeExtra("convene.publication")
      }
    }
  }

  override fun getName() = "ConveneBackgroundPush"

  override fun initialize() {
    super.initialize()
    context.addActivityEventListener(activityEvents)
  }

  override fun invalidate() {
    context.removeActivityEventListener(activityEvents)
    super.invalidate()
  }

  @ReactMethod
  fun supported(promise: Promise) {
    promise.resolve(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
  }

  @ReactMethod
  fun prefersVendor(promise: Promise) {
    promise.resolve(Build.MANUFACTURER.equals("huawei", ignoreCase = true))
  }

  @Suppress("LongParameterList", "TooGenericExceptionCaught")
  @ReactMethod
  fun start(
    base: String,
    refreshToken: String,
    installation: String,
    device: String,
    generation: String,
    url: String,
    credential: String,
    expiresAt: String,
    channelLabel: String,
    serviceLabel: String,
    resume: Boolean,
    promise: Promise
  ) {
    val activity = context.currentActivity
    val expiry = parsePushTime(expiresAt)
    if (activity == null || expiry == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      promise.reject("PUSH_UNAVAILABLE", "Open the app to start background notifications.")
      return
    }
    activity.runOnUiThread {
      val session = ConvenePushSession(
        base, refreshToken, installation, device, generation, url, credential,
        expiry, channelLabel, serviceLabel,
      )
      ConvenePushService.pending.set(session)
      ConvenePushService.starting(resume)
      try {
        ContextCompat.startForegroundService(
          context,
          Intent(context, ConvenePushService::class.java)
        )
        promise.resolve(null)
      } catch (error: RuntimeException) {
        ConvenePushService.stop(context)
        promise.reject("PUSH_START_FAILED", error)
      }
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    android.os.Handler(android.os.Looper.getMainLooper()).post {
      ConvenePushService.stop(context)
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun status(promise: Promise) {
    val manager = context.getSystemService(NotificationManager::class.java)
    val channel = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.getNotificationChannel("convene")
    } else {
      null
    }
    promise.resolve(
      Arguments.createMap().apply {
        putString("state", ConvenePushService.state)
        putBoolean("gap", ConvenePushService.gap)
        putBoolean("gapRefreshPending", ConvenePushService.gapRefreshPending)
        putBoolean(
          "notificationsAllowed",
          manager.areNotificationsEnabled() &&
            channel?.importance != NotificationManager.IMPORTANCE_NONE
        )
        putBoolean(
          "batteryUnrestricted",
          context.getSystemService(PowerManager::class.java)
            .isIgnoringBatteryOptimizations(context.packageName)
        )
      }
    )
  }

  @ReactMethod
  fun markGapRefreshRequested() {
    ConvenePushService.markGapRefreshRequested()
  }

  @Suppress("TooGenericExceptionCaught")
  @ReactMethod
  fun openBatterySettings(promise: Promise) {
    try {
      context.startActivity(
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
      promise.resolve(null)
    } catch (error: RuntimeException) {
      promise.reject("PUSH_BATTERY_SETTINGS", error)
    }
  }

  @ReactMethod
  fun takePendingClick(promise: Promise) {
    val activity = context.currentActivity
    if (activity == null) {
      promise.resolve(ConvenePushService.pendingClick.getAndSet(null))
      return
    }
    activity.runOnUiThread {
      val intent = activity.intent
      val payload = intent?.getStringExtra("convene.publication")
      intent?.removeExtra("convene.publication")
      promise.resolve(ConvenePushService.pendingClick.getAndSet(null) ?: payload)
    }
  }
}
