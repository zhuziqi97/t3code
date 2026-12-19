package tech.ziqi.convenepush

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Build
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import com.tencent.qcloud.tim.push.TIMPushCallback
import com.tencent.qcloud.tim.push.TIMPushListener
import com.tencent.qcloud.tim.push.TIMPushManager
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

class ConveneTimPushPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
    listOf(ConveneTimPushModule(context), ConveneBackgroundPushModule(context))

  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()

  companion object {
    internal val pendingClick = AtomicReference<String?>()
    internal val lastClick = AtomicReference<String?>()

    fun installClickListener(application: Application) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
        Application.getProcessName() != application.packageName
      ) {
        return
      }

      TIMPushManager.getInstance().addPushListener(object : TIMPushListener() {
        override fun onNotificationClicked(ext: String?) {
          val business = runCatching {
            JSONObject(ext.orEmpty()).has("device_id")
          }.getOrDefault(false)
          pendingClick.set(if (business) ext else null)
          if (!business) lastClick.set(ext.orEmpty())
          val intent = application.packageManager.getLaunchIntentForPackage(application.packageName)
          if (intent != null) {
            // Wake JS without putting account or resource identifiers in a URL.
            intent.action = Intent.ACTION_VIEW
            intent.data =
              Uri.parse(
                if (business) "t3code-convene://" else "t3code-convene://settings/notifications"
              )
            application.startActivity(intent)
          }
        }
      })
    }
  }
}

private class ConveneTimPushModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {
  override fun getName() = "ConveneTimPush"

  @ReactMethod
  fun register(promise: Promise) {
    val push = TIMPushManager.getInstance()
    push.registerPush(
      context,
      SDK_APP_ID,
      APP_KEY,
      object : TIMPushCallback<Any?>() {
        override fun onSuccess(data: Any?) {
          push.getRegistrationID(object : TIMPushCallback<Any?>() {
            override fun onSuccess(data: Any?) {
              val registrationId = data as? String
              if (registrationId.isNullOrBlank()) {
                promise.reject("TIM_PUSH_EMPTY_ID", "TIMPush did not return a registration ID.")
              } else {
                promise.resolve(registrationId)
              }
            }

            override fun onError(code: Int, message: String?, data: Any?) {
              promise.reject("TIM_PUSH_$code", "TIMPush could not read the device ID ($code).")
            }
          })
        }

        override fun onError(code: Int, message: String?, data: Any?) {
          promise.reject("TIM_PUSH_$code", "TIMPush registration failed ($code).")
        }
      }
    )
  }

  @ReactMethod
  fun unregister(promise: Promise) {
    TIMPushManager.getInstance().unRegisterPush(object : TIMPushCallback<Any?>() {
      override fun onSuccess(data: Any?) {
        ConveneTimPushPackage.lastClick.set(null)
        ConveneTimPushPackage.pendingClick.set(null)
        promise.resolve(null)
      }

      override fun onError(code: Int, message: String?, data: Any?) {
        promise.reject("TIM_PUSH_$code", "TIMPush unregistration failed ($code).")
      }
    })
  }

  @ReactMethod
  fun takePendingClick(promise: Promise) {
    promise.resolve(ConveneTimPushPackage.pendingClick.getAndSet(null))
  }

  @ReactMethod
  fun readLastClick(promise: Promise) {
    promise.resolve(ConveneTimPushPackage.lastClick.get())
  }
}
