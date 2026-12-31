package expo.modules.c3peer;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;

// WebRTC callbacks must not call back into the peer while another thread reads its SDP.
final class IceGathering {
  private static final Pattern UDP =
      Pattern.compile("(?i)^candidate:\\S+ 1 udp \\d+ \\S+ [1-9]\\d* typ (host|srflx|prflx)\\b");
  private final CompletableFuture<Void> first = new CompletableFuture<>();
  private final Map<String, String> pending = new LinkedHashMap<>();
  private final Set<String> sent = new HashSet<>();
  private boolean closed;
  private boolean sealed;
  private long sealedAt;
  private long offeredAt;
  private String mid;

  synchronized void candidate(String line, String media) {
    if (sealed || closed) return;
    String value = line.startsWith("a=") ? line.substring(2).trim() : line.trim();
    if (!UDP.matcher(value).find() || sent.contains(value)) return;
    pending.put(value, media);
    first.complete(null);
    notifyAll();
  }

  void awaitOffer(long remainingMs) throws Exception {
    first.get(remainingMs, TimeUnit.MILLISECONDS);
  }

  synchronized void awaitSnapshot(long remainingMs) throws Exception {
    if (closed) throw new IOException("Peer closed");
    if (remainingMs > 0) wait(Math.min(20, remainingMs));
  }

  void completed() {
    first.complete(null);
  }

  synchronized boolean tryOffer(String sdp, long now) throws IOException {
    if (closed) throw new IOException("Peer closed");
    sent.clear();
    for (String line : sdp.split("\\r?\\n")) {
      if (line.startsWith("a=mid:")) mid = line.substring(6);
      if (line.startsWith("a=candidate:")) sent.add(line.substring(2));
    }
    if (sent.stream().noneMatch(line -> UDP.matcher(line).find())) return false;
    pending.keySet().removeAll(sent);
    offeredAt = now;
    return true;
  }

  synchronized void seal(String sdp, long now) {
    if (closed || sealed) return;
    // Completion can precede the last candidate callback. The session has one data m-line.
    for (String line : sdp.split("\\r?\\n")) {
      if (line.startsWith("a=candidate:")) candidate(line, mid);
    }
    sealedAt = now;
    sealed = true;
    first.complete(null);
    notifyAll();
  }

  synchronized long savedMs() {
    return Math.max(0, Math.min(3000, sealedAt - offeredAt));
  }

  synchronized Map<String, Object> next() throws Exception {
    while (!closed && !sealed && pending.isEmpty()) wait();
    if (closed) throw new IOException("Peer closed");
    List<Map<String, String>> batch = new ArrayList<>();
    for (Map.Entry<String, String> entry : pending.entrySet()) {
      String media = entry.getValue();
      if (media == null || media.isEmpty()) media = mid;
      if (media == null || media.isEmpty()) throw new IOException("Missing candidate mid");
      Map<String, String> item = new HashMap<>();
      item.put("candidate", entry.getKey());
      item.put("mid", media);
      batch.add(item);
      sent.add(entry.getKey());
    }
    pending.clear();
    Map<String, Object> result = new HashMap<>();
    result.put("end", sealed);
    result.put("candidates", batch);
    return result;
  }

  synchronized void close() {
    closed = true;
    first.completeExceptionally(new IOException("Peer closed"));
    notifyAll();
  }
}
