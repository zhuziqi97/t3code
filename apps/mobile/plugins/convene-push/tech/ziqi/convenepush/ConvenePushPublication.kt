package tech.ziqi.convenepush

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import org.json.JSONObject

internal class ConvenePushPublication(private val device: String, private val generation: String) {
  private val seen = mutableMapOf<String, Long>()

  fun accept(data: ByteArray, now: Long): JSONObject? {
    val payload =
      runCatching { JSONObject(data.toString(Charsets.UTF_8)) }.getOrNull() ?: return null
    if (payload.optString("device_id") != device ||
      payload.optString("binding_generation") != generation
    ) {
      return null
    }

    val eventId = payload.optString("event_id")
    val expires = parsePushTime(payload.optString("expires_at"))
    if (eventId.isBlank() || expires == null || expires <= now ||
      payload.optString("title").isBlank()
    ) {
      return null
    }
    when (payload.optString("kind")) {
      "issue_mentioned" -> if (payload.optString("resource_uri").isBlank()) return null
      "approval_required", "user_input_required", "task_completed" ->
        if (payload.optString("runner_id").isBlank() ||
          payload.optString("thread_id").isBlank()
        ) {
          return null
        }
      else -> return null
    }
    seen.entries.removeAll { it.value <= now }
    if (seen.putIfAbsent(eventId, expires) != null) return null
    return payload
  }
}

internal fun parsePushTime(value: String): Long? {
  if (value.length != 24) return null
  return runCatching {
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).apply {
      isLenient = false
      timeZone = TimeZone.getTimeZone("UTC")
    }.parse(value)?.time
  }.getOrNull()
}
