package tech.ziqi.convenepush

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import org.json.JSONObject

internal class ConvenePushPublication(private val device: String, private val generation: String) {
  private val seen = mutableMapOf<String, Long>()

  fun accept(data: ByteArray, now: Long): JSONObject? =
    parsePayload(data)?.takeIf { acceptPayload(it, now) }

  private fun parsePayload(data: ByteArray): JSONObject? =
    runCatching { JSONObject(data.toString(Charsets.UTF_8)) }.getOrNull()

  private fun acceptPayload(payload: JSONObject, now: Long): Boolean =
    matchesBinding(payload) && acceptBoundPayload(payload, now)

  private fun matchesBinding(payload: JSONObject): Boolean =
    payload.optString("device_id") == device &&
      payload.optString("binding_generation") == generation

  private fun acceptBoundPayload(payload: JSONObject, now: Long): Boolean {
    val eventId = payload.optString("event_id")
    val expires = parsePushTime(payload.optString("expires_at"))
    val validEvent =
      isValidEventId(eventId, expires, now) && payload.optString("title").isNotBlank()
    return validEvent && isValidKind(payload) && recordEvent(eventId, expires, now)
  }

  private fun isValidEventId(eventId: String, expires: Long?, now: Long): Boolean =
    eventId.isNotBlank() && expires != null && expires > now

  private fun isValidKind(payload: JSONObject): Boolean =
    when (payload.optString("kind")) {
      "issue_mentioned", "issue_commented", "issue_status_changed", "issue_assigned" ->
        payload.optString("resource_uri").isNotBlank()
      "approval_required", "user_input_required", "task_completed" ->
        payload.optString("runner_id").isNotBlank() &&
          payload.optString("thread_id").isNotBlank()
      else -> false
    }

  private fun recordEvent(eventId: String, expires: Long?, now: Long): Boolean {
    if (expires == null) return false
    seen.entries.removeAll { it.value <= now }
    return seen.putIfAbsent(eventId, expires) == null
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
