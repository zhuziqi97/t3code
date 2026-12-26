package expo.modules.c3peer;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.webrtc.DataChannel;

final class Pipe implements PeerBridge.Stream, DataChannel.Observer {
  static final class Frame {
    final byte[] bytes;
    final boolean binary;

    Frame(byte[] bytes, boolean binary) {
      this.bytes = bytes;
      this.binary = binary;
    }

    String text() throws IOException {
      if (binary) throw new IOException("Expected control message");
      return new String(bytes, StandardCharsets.UTF_8);
    }
  }

  private static final Frame END = new Frame(new byte[0], false);
  private final LinkedBlockingQueue<Frame> queue = new LinkedBlockingQueue<>();
  private final AtomicInteger pending = new AtomicInteger();
  private final DataChannel dc;
  private final Set<Pipe> pipes;
  private final Runnable ended;
  private final Semaphore changed = new Semaphore(0);
  private volatile boolean closed;

  Pipe(DataChannel dc, Set<Pipe> pipes, Runnable ended) {
    this.dc = dc;
    this.pipes = pipes;
    this.ended = ended;
    pipes.add(this);
    dc.registerObserver(this);
    onStateChange();
  }

  public void onStateChange() {
    DataChannel.State state = dc.state();
    if (state == DataChannel.State.CLOSING || state == DataChannel.State.CLOSED) {
      Peer.timer.execute(this::close);
    }
    changed.release();
  }

  public void onBufferedAmountChange(long previous) {
    changed.release();
  }

  public void onMessage(DataChannel.Buffer data) {
    int size = data.data.remaining();
    if (pending.addAndGet(size) > 32 * 1024 * 1024 || queue.size() >= 4096) {
      Peer.timer.execute(this::close);
      return;
    }
    byte[] copy = new byte[size];
    data.data.get(copy);
    queue.offer(new Frame(copy, data.binary));
  }

  public Frame read(int seconds) throws IOException {
    return readMillis(seconds * 1000L);
  }

  Frame readMillis(long millis) throws IOException {
    try {
      Frame frame = millis == 0 ? queue.take() : queue.poll(millis, TimeUnit.MILLISECONDS);
      if (frame == END) throw new IOException("Peer closed");
      if (frame != null) pending.addAndGet(-frame.bytes.length);
      return frame;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IOException(e);
    }
  }

  public void write(byte[] bytes, boolean binary) throws IOException {
    while (true) {
      synchronized (this) {
        if (closed) throw new IOException("Peer closed");
        changed.drainPermits();
        if (dc.state() == DataChannel.State.OPEN && dc.bufferedAmount() < 512 * 1024) {
          if (!dc.send(new DataChannel.Buffer(ByteBuffer.wrap(bytes), binary)))
            throw new IOException("Send failed");
          return;
        }
      }
      try {
        if (!changed.tryAcquire(15, TimeUnit.SECONDS)) throw new IOException("Peer stalled");
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new IOException(e);
      }
    }
  }

  public synchronized void close() {
    if (closed) return;
    closed = true;
    queue.offer(END);
    changed.release();
    dc.unregisterObserver();
    dc.close();
    dc.dispose();
    pipes.remove(this);
    if (ended != null) Peer.timer.execute(ended);
  }
}
