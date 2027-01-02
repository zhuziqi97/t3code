package tech.ziqi.convenepush

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import io.github.centrifugal.centrifuge.Client
import io.github.centrifugal.centrifuge.ConnectingEvent
import io.github.centrifugal.centrifuge.DisconnectedEvent
import io.github.centrifugal.centrifuge.EventListener
import io.github.centrifugal.centrifuge.Options
import io.github.centrifugal.centrifuge.ServerPublicationEvent
import io.github.centrifugal.centrifuge.ServerSubscribedEvent
import io.github.centrifugal.centrifuge.ServerUnsubscribedEvent
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

internal data class ConvenePushSession(
  val base: String,
  val refreshToken: String,
  val installation: String,
  val device: String,
  val generation: String,
  val url: String,
  val credential: String,
  val expiresAt: Long,
  val channelLabel: String,
  val serviceLabel: String
)

class ConvenePushService : Service() {
  companion object {
    private const val STATUS_CHANNEL = "convene-background"
    private const val WORK_CHANNEL = "convene"
    private const val WORK_TAG = "convene-centrifugo"
    private const val STATUS_ID = 17632
    private val http = OkHttpClient.Builder()
      .callTimeout(12, TimeUnit.SECONDS)
      .followRedirects(false)
      .followSslRedirects(false)
      .build()
    private val main = Handler(Looper.getMainLooper())
    internal val pending = AtomicReference<ConvenePushSession?>()
    internal val pendingClick = AtomicReference<String?>()

    @Volatile internal var state = "stopped"
      private set

    @Volatile internal var gap = false
      private set

    @Volatile internal var gapRefreshPending = false
      private set

    internal fun starting(resume: Boolean) {
      state = "connecting"
      if (resume) markGap()
    }

    private fun markGap() {
      gap = true
      gapRefreshPending = true
    }

    internal fun markGapRefreshRequested() {
      gapRefreshPending = false
    }

    internal fun stop(context: Context) {
      pending.set(null)
      state = "stopped"
      gap = false
      gapRefreshPending = false
      pendingClick.set(null)
      context.stopService(Intent(context, ConvenePushService::class.java))
      val manager = context.getSystemService(NotificationManager::class.java)
      manager.activeNotifications.filter { it.tag?.startsWith(WORK_TAG) == true }.forEach {
        manager.cancel(it.tag, it.id)
      }
    }
  }

  private var client: Client? = null
  private val manager get() = getSystemService(NotificationManager::class.java)

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val session = pending.get()
    if (session == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      stopSelf()
      return START_NOT_STICKY
    }
    manager.createNotificationChannel(
      NotificationChannel(STATUS_CHANNEL, session.serviceLabel, NotificationManager.IMPORTANCE_LOW),
    )
    manager.createNotificationChannel(
      NotificationChannel(WORK_CHANNEL, session.channelLabel, NotificationManager.IMPORTANCE_HIGH),
    )
    startForeground(
      STATUS_ID,
      Notification.Builder(this, STATUS_CHANNEL)
        .setSmallIcon(notificationIcon())
        .setContentTitle(session.serviceLabel)
        .setOngoing(true)
        .build(),
    )
    client?.close(0)
    connect(session)
    return START_NOT_STICKY
  }

  private fun connect(session: ConvenePushSession) {
    var credential = session.credential
    var expiry = session.expiresAt
    var denied = false
    val renewAfterDenial = java.util.concurrent.atomic.AtomicBoolean()
    val channel = "work:${session.generation}"
    val publications = ConvenePushPublication(session.device, session.generation)
    val transport = http.newBuilder().callTimeout(0, TimeUnit.SECONDS).addInterceptor { chain ->
      requireActive(session)
      if (renewAfterDenial.get() || expiry <= System.currentTimeMillis() + 5_000) {
        try {
          val refreshed = renew(session)
          credential = refreshed.getString("credential")
          expiry = renewedExpiry(refreshed)
          renewAfterDenial.set(false)
        } catch (error: org.json.JSONException) {
          throw IOException("Invalid push renewal response", error)
        } catch (error: BindingEnded) {
          main.post {
            if (pending.compareAndSet(session, null)) {
              state = error.state
              stopSelf()
            }
          }
          throw IOException("Push binding ended")
        }
      }
      requireActive(session)
      chain.proceed(
        chain.request().newBuilder().header("Authorization", "Bearer $credential").build()
      )
    }.build()
    val options = Options().apply { okHttpClient = transport }
    fun current() = pending.get() === session
    client = Client(
      session.url,
      options,
      object : EventListener() {
        override fun onConnecting(client: Client, event: ConnectingEvent) {
          if (current()) state = "connecting"
        }

        override fun onDisconnected(client: Client, event: DisconnectedEvent) {
          if (!current()) return
          if (event.code == 3500) {
            if (denied) {
              main.post {
                if (pending.compareAndSet(session, null)) {
                  state = "changed"
                  stopSelf()
                }
              }
              return
            }
            denied = true
            renewAfterDenial.set(true)
            client.connect()
            state = "connecting"
          } else {
            state = "stopped"
          }
        }

        override fun onSubscribed(client: Client, event: ServerSubscribedEvent) {
          if (!current() || event.channel != channel) return
          denied = false
          if (event.wasRecovering() && !event.recovered) markGap()
          state = "connected"
        }

        override fun onUnsubscribed(client: Client, event: ServerUnsubscribedEvent) {
          if (current() && event.channel == channel) {
            state = "connecting"
            markGap()
          }
        }

        override fun onPublication(client: Client, event: ServerPublicationEvent) {
          if (event.channel != channel || !current()) return
          val payload = publications.accept(event.data, System.currentTimeMillis()) ?: return
          main.post {
            if (current()) show(payload)
          }
        }
      }
    ).also(Client::connect)
  }

  private class BindingEnded(val state: String) : IOException()

  private fun requireActive(session: ConvenePushSession) {
    if (pending.get() !== session) throw IOException("Push stopped")
  }

  private fun renewedExpiry(refreshed: JSONObject): Long =
    parsePushTime(refreshed.getString("expires_at"))
      ?: throw IOException("Invalid push expiry")

  private fun renew(session: ConvenePushSession): JSONObject {
    val root = "${session.base}/api/v1/mobile"
    val access = post(
      root + "/refresh",
      JSONObject()
        .put("device_id", session.device)
        .put("refresh_token", session.refreshToken)
    )
    if (access.optString("device_id") != session.device) throw BindingEnded("revoked")
    val grant = post(
      root + "/push/centrifugo/binding",
      JSONObject().put("installation_id", session.installation)
        .put("expected_generation", session.generation),
      access.getString("access_token"),
    )
    if (grant.optString("binding_generation") != session.generation ||
      grant.optString("device_id") != session.device || grant.optString("url") != session.url
    ) {
      throw BindingEnded("changed")
    }
    return grant
  }

  private fun post(url: String, body: JSONObject, bearer: String? = null): JSONObject {
    val request = Request.Builder().url(url)
      .post(body.toString().toRequestBody("application/json".toMediaType()))
      .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
      .build()
    http.newCall(request).execute().use { response ->
      val bindingError = bindingFailure(response.code)
      if (bindingError != null) throw bindingError
      if (!response.isSuccessful) throw IOException("Push renewal failed: HTTP ${response.code}")
      val result = JSONObject(response.body?.string().orEmpty())
      return result.optJSONObject("data") ?: result
    }
  }

  private fun bindingFailure(status: Int): IOException? =
    when (status) {
      401, 403 -> BindingEnded("revoked")
      409 -> BindingEnded("changed")
      else -> null
    }

  private fun notificationIcon(): Int =
    resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.ic_dialog_info

  private fun show(payload: JSONObject) {
    val tap = packageManager.getLaunchIntentForPackage(packageName)
    if (tap == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val event = payload.getString("event_id")
    tap.action = Intent.ACTION_VIEW
    tap.data = Uri.parse("t3code-convene://")
    tap.addCategory("convene-event:$event")
    tap.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    tap.putExtra("convene.publication", payload.toString())
    val pendingIntent = PendingIntent.getActivity(this, 0, tap, PendingIntent.FLAG_IMMUTABLE)
    val timeout =
      parsePushTime(payload.getString("expires_at"))?.minus(System.currentTimeMillis())
    if (timeout == null || timeout <= 0 || !manager.areNotificationsEnabled()) return
    manager.notify(
      "$WORK_TAG:$event",
      0,
      Notification.Builder(this, WORK_CHANNEL)
        .setSmallIcon(notificationIcon())
        .setContentTitle(payload.getString("title"))
        .setAutoCancel(true)
        .setTimeoutAfter(timeout)
        .setContentIntent(pendingIntent)
        .build()
    )
  }

  override fun onDestroy() {
    client?.close(0)
    client = null
    super.onDestroy()
  }
}
