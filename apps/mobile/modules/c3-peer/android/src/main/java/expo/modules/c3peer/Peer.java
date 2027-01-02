package expo.modules.c3peer;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;
import java.io.IOException;
import java.util.*;
import java.util.concurrent.*;
import org.webrtc.*;
import org.webrtc.PeerConnection.*;

final class Peer implements PeerConnection.Observer, AutoCloseable {
  private static PeerConnectionFactory factory;

  private static synchronized PeerConnectionFactory factory(Context context) {
    if (factory == null) {
      PeerConnectionFactory.initialize(
          PeerConnectionFactory.InitializationOptions.builder(context)
              .createInitializationOptions());
      factory = PeerConnectionFactory.builder().createPeerConnectionFactory();
    }
    return factory;
  }

  static final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
  private final PeerConnection pc;
  final IceGathering gathering = new IceGathering();
  private final boolean trickle;
  private final CompletableFuture<Void> confirmed = new CompletableFuture<>();
  private ScheduledFuture<?> cutoff;
  private long gatherDeadline;
  private boolean gatheringComplete;
  private boolean offerReady;
  private final Set<Pipe> pipes = ConcurrentHashMap.newKeySet();
  private final Pipe session;
  private final String id;
  private volatile boolean iceFailed;
  private volatile String state = "active";
  private ScheduledFuture<?> expiry;
  private PeerBridge bridge;

  Peer(Context context, String id, List<String> servers, boolean trickle) {
    this.trickle = trickle;
    if (!trickle) confirmed.complete(null);
    this.id = id;
    List<IceServer> ice = new ArrayList<>();
    for (String server : servers) {
      if (!server.startsWith("stun:")) throw new IllegalArgumentException();
      ice.add(IceServer.builder(server).createIceServer());
    }
    pc =
        Objects.requireNonNull(
            factory(context).createPeerConnection(new RTCConfiguration(ice), this));
    session = channel("session");
    expiry = timer.schedule(this::close, 45, TimeUnit.SECONDS);
  }

  synchronized Pipe channel(String label) {
    if (!state.equals("active")) throw new IllegalStateException();
    Pipe pipe =
        new Pipe(
            pc.createDataChannel(label, new DataChannel.Init()),
            pipes,
            label.equals("session") ? this::close : null);
    return pipe;
  }

  private static final class Description extends CompletableFuture<Void> implements SdpObserver {
    public void onCreateSuccess(SessionDescription sdp) {}

    public void onSetSuccess() {
      complete(null);
    }

    public void onSetFailure(String ignored) {
      completeExceptionally(new IOException("Invalid SDP"));
    }

    public void onCreateFailure(String ignored) {
      onSetFailure(ignored);
    }
  }

  String offer() throws Exception {
    Description local = new Description();
    synchronized (this) {
      if (!state.equals("active")) throw new IOException();
      pc.setLocalDescription(local);
    }
    local.get(5, TimeUnit.SECONDS);
    long start = SystemClock.elapsedRealtime();
    synchronized (this) {
      if (!state.equals("active")) throw new IOException();
      gatherDeadline = start + 3000;
      cutoff = timer.schedule(() -> seal(), 3000, TimeUnit.MILLISECONDS);
    }
    try {
      gathering.awaitOffer(gatherDeadline - SystemClock.elapsedRealtime());
    } catch (TimeoutException ignored) {
      seal();
    }
    while (true) {
      long remaining;
      synchronized (this) {
        if (!state.equals("active")) throw new IOException();
        String sdp = pc.getLocalDescription().description;
        long now = SystemClock.elapsedRealtime();
        remaining = gatherDeadline - now;
        // COMPLETE and the first candidate can both precede the readable local SDP.
        if (gathering.tryOffer(sdp, now)) {
          offerReady = true;
          if (gatheringComplete || remaining <= 0) seal(sdp);
          Log.i("C3Peer", "Gather ms=" + (now - start));
          return sdp;
        }
        if (remaining <= 0) throw new IOException("No local candidate");
      }
      gathering.awaitSnapshot(remaining);
    }
  }

  private synchronized void onComplete() {
    if (!state.equals("active")) return;
    gatheringComplete = true;
    gathering.completed();
    if (offerReady) seal();
  }

  private synchronized void seal() {
    if (!state.equals("active")) return;
    seal(pc.getLocalDescription().description);
  }

  private void seal(String sdp) {
    if (cutoff != null) cutoff.cancel(false);
    gathering.seal(sdp,
        Math.min(SystemClock.elapsedRealtime(), gatherDeadline));
  }

  void confirm() {
    confirmed.complete(null);
  }

  String connect(String answer, long deadline, String token) throws Exception {
    Description remote = new Description();
    synchronized (this) {
      if (!state.equals("active")) throw new IOException();
      pc.setRemoteDescription(
          remote, new SessionDescription(SessionDescription.Type.ANSWER, answer));
    }
    remote.get(5, TimeUnit.SECONDS);
    long start = SystemClock.elapsedRealtime();
    Pipe.Frame hello;
    try {
      hello = session.read(15);
      if (hello == null && trickle && confirmed.isDone()) {
        long extra;
        synchronized (this) {
          extra = state.equals("active") && pc.iceConnectionState() == IceConnectionState.CHECKING
              ? Math.min(gathering.savedMs(), deadline - System.currentTimeMillis()) : 0;
        }
        if (extra > 0) hello = session.readMillis(extra);
      }
    } catch (IOException e) {
      if (state.equals("ice-failed")) return "ice-failed";
      throw e;
    } finally {
      Log.i("C3Peer", "ICE/session ms=" + (SystemClock.elapsedRealtime() - start));
    }
    synchronized (this) {
      if (hello == null
          && state.equals("active")
          && pc.iceConnectionState() == IceConnectionState.CHECKING) return "ice-failed";
      if (!state.equals("active") || hello == null || deadline <= System.currentTimeMillis())
        throw new IOException("Peer identity unavailable");
      if (hello.binary || !id.equals(hello.text())) return "session-mismatch";
    }
    if (trickle) seal();
    // A fast identity must not extend the answer's budget while a batch is outstanding.
    confirmed.get(15_000 - (SystemClock.elapsedRealtime() - start), TimeUnit.MILLISECONDS);
    synchronized (this) {
      if (!state.equals("active") || deadline <= System.currentTimeMillis())
        throw new IOException("Peer grant ended");
      bridge = new PeerBridge(this::channel, token);
      bridge.start(0, true);
      armExpiry(deadline);
      Log.i("C3Peer", "Session verified");
      return bridge.base();
    }
  }

  private long expiresAt;

  private void armExpiry(long deadline) {
    expiry.cancel(false);
    expiresAt = deadline;
    expiry = timer.schedule(
        () -> finish("expired", deadline),
        deadline - System.currentTimeMillis(),
        TimeUnit.MILLISECONDS);
  }

  synchronized boolean renew(long deadline) {
    if (!state.equals("active") || bridge == null || expiresAt <= System.currentTimeMillis()
        || deadline <= expiresAt) return false;
    armExpiry(deadline);
    return true;
  }

  String state() {
    return state;
  }

  public void close() {
    finish(iceFailed ? "ice-failed" : "closed", 0);
  }

  private void finish(String reason, long deadline) {
    synchronized (this) {
      if (!state.equals("active") || (deadline != 0 && deadline != expiresAt)) return;
      state = reason;
      if (expiry != null) expiry.cancel(false);
    }
    if (cutoff != null) cutoff.cancel(false);
    gathering.close();
    confirmed.completeExceptionally(new IOException());
    for (Pipe pipe : pipes) pipe.close();
    if (bridge != null) bridge.stop();
    pc.dispose();
    Log.i("C3Peer", "Peer closed");
  }

  public void onIceConnectionChange(IceConnectionState state) {
    if (state == IceConnectionState.FAILED) {
      iceFailed = true;
      Log.i("C3Peer", "ICE failed");
      timer.execute(this::close);
    }
  }

  public void onConnectionChange(PeerConnectionState state) {
    if (state == PeerConnectionState.FAILED || state == PeerConnectionState.CLOSED)
      timer.execute(this::close);
  }

  public void onIceGatheringChange(IceGatheringState state) {
    if (state == IceGatheringState.COMPLETE) timer.execute(this::onComplete);
  }

  private static String type(IceCandidate candidate) {
    for (String kind : new String[] {"host", "srflx", "prflx", "relay"})
      if (candidate.sdp.contains(" typ " + kind)) return kind;
    return "unknown";
  }

  public void onSelectedCandidatePairChanged(CandidatePairChangeEvent event) {
    Log.i("C3Peer", "Selected " + type(event.local) + "/" + type(event.remote));
  }

  public void onDataChannel(DataChannel dc) {
    timer.execute(dc::close);
  }

  public void onIceConnectionReceivingChange(boolean active) {}

  public void onIceCandidate(IceCandidate candidate) {
    if (trickle) gathering.candidate(candidate.sdp, candidate.sdpMid);
  }

  public void onIceCandidatesRemoved(IceCandidate[] candidates) {}

  public void onAddStream(MediaStream stream) {}

  public void onRemoveStream(MediaStream stream) {}

  public void onRenegotiationNeeded() {}

  public void onSignalingChange(SignalingState state) {}
}
