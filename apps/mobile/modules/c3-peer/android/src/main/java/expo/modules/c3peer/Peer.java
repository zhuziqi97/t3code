package expo.modules.c3peer;

import android.content.Context;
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
  private final CompletableFuture<Void> gathered = new CompletableFuture<>();
  private final Set<Pipe> pipes = ConcurrentHashMap.newKeySet();
  private final Pipe session;
  private final String id;
  private volatile boolean iceFailed;
  private volatile String state = "active";
  private ScheduledFuture<?> expiry;
  private PeerBridge bridge;

  Peer(Context context, String id, List<String> servers) {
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
    pc.setLocalDescription(local);
    local.get(5, TimeUnit.SECONDS);
    long start = android.os.SystemClock.elapsedRealtime();
    try {
      gathered.get(3, TimeUnit.SECONDS);
    } catch (TimeoutException ignored) {
    }
    Log.i("C3Peer", "Gather ms=" + (android.os.SystemClock.elapsedRealtime() - start));
    synchronized (this) {
      if (!state.equals("active")) throw new IOException();
      String sdp = pc.getLocalDescription().description;
      if (!java.util.regex.Pattern.compile(
              "(?im)^a=candidate:\\S+ 1 udp \\d+ \\S+ [1-9]\\d* typ (host|srflx|prflx)\\b")
          .matcher(sdp)
          .find()) throw new IOException("No local candidate");
      return sdp;
    }
  }

  String connect(String answer, long deadline, String token) throws Exception {
    Description remote = new Description();
    synchronized (this) {
      if (!state.equals("active")) throw new IOException();
      pc.setRemoteDescription(
          remote, new SessionDescription(SessionDescription.Type.ANSWER, answer));
    }
    remote.get(5, TimeUnit.SECONDS);
    long start = android.os.SystemClock.elapsedRealtime();
    Pipe.Frame hello;
    try {
      hello = session.read(15);
    } catch (IOException e) {
      if (state.equals("ice-failed")) return "ice-failed";
      throw e;
    } finally {
      Log.i("C3Peer", "ICE/session ms=" + (android.os.SystemClock.elapsedRealtime() - start));
    }
    synchronized (this) {
      if (hello == null
          && state.equals("active")
          && pc.iceConnectionState() == IceConnectionState.CHECKING) return "ice-failed";
      if (!state.equals("active") || hello == null || deadline <= System.currentTimeMillis())
        throw new IOException("Peer identity unavailable");
      if (hello.binary || !id.equals(hello.text())) return "session-mismatch";
      bridge = new PeerBridge(this::channel, token);
      bridge.start(0, true);
      expiry.cancel(false);
      expiry =
          timer.schedule(
              () -> finish("expired"),
              deadline - System.currentTimeMillis(),
              TimeUnit.MILLISECONDS);
      Log.i("C3Peer", "Session verified");
      return bridge.base();
    }
  }

  String state() {
    return state;
  }

  public void close() {
    finish(iceFailed ? "ice-failed" : "closed");
  }

  private void finish(String reason) {
    synchronized (this) {
      if (!state.equals("active")) return;
      state = reason;
      if (expiry != null) expiry.cancel(false);
    }
    gathered.completeExceptionally(new IOException());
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
    if (state == IceGatheringState.COMPLETE) gathered.complete(null);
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

  public void onIceCandidate(IceCandidate candidate) {}

  public void onIceCandidatesRemoved(IceCandidate[] candidates) {}

  public void onAddStream(MediaStream stream) {}

  public void onRemoveStream(MediaStream stream) {}

  public void onRenegotiationNeeded() {}

  public void onSignalingChange(SignalingState state) {}
}
