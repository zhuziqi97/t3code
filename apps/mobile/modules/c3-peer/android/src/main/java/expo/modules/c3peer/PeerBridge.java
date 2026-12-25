package expo.modules.c3peer;

import fi.iki.elonen.NanoWSD;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.Function;
import org.json.*;

final class PeerBridge extends NanoWSD {
  interface Stream extends Closeable {
    Pipe.Frame read(int seconds) throws IOException;

    void write(byte[] bytes, boolean binary) throws IOException;

    void close();

    default void send(JSONObject json) throws IOException {
      write(json.toString().getBytes(StandardCharsets.UTF_8), false);
    }

    default JSONObject control(String type) throws Exception {
      Pipe.Frame first = read(15);
      if (first == null) throw new IOException("Peer open timeout");
      JSONObject reply = new JSONObject(first.text());
      if (!type.equals(reply.getString("TYPE"))) throw new IOException("Peer rejected request");
      return reply;
    }
  }

  private final Function<String, Stream> open;
  private final String bearer;
  private final String prefix = "/" + UUID.randomUUID();

  PeerBridge(Function<String, Stream> open, String token) {
    super("127.0.0.1", 0);
    this.open = open;
    bearer = "Bearer " + token;
  }

  String base() {
    return "http://127.0.0.1:" + getListeningPort() + prefix + "/";
  }

  protected boolean useGzipWhenAccepted(Response response) {
    return false;
  }

  private String path(IHTTPSession request) {
    String query = request.getQueryParameterString();
    return request.getUri().substring(prefix.length()) + (query == null ? "" : "?" + query);
  }

  public Response serve(IHTTPSession request) {
    String uri = request.getUri();
    boolean socket = isWebsocketRequested(request);
    boolean media =
        socket
            ? (uri.startsWith(prefix + "/api/") && request.getParameters().containsKey("wsTicket"))
            : (request.getMethod() == Method.GET || request.getMethod() == Method.HEAD)
                && uri.startsWith(prefix + "/api/assets/");
    if (!uri.startsWith(prefix + "/")
        || (!media && !bearer.equals(request.getHeaders().get("authorization"))))
      return error(Response.Status.UNAUTHORIZED);
    try {
      return socket ? super.serve(request) : http(request);
    } catch (Exception e) {
      return error(Response.Status.INTERNAL_ERROR);
    }
  }

  private Response error(Response.Status status) {
    Response res = newFixedLengthResponse(status, "text/plain", "");
    res.closeConnection(true);
    return res;
  }

  private Response http(IHTTPSession request) throws Exception {
    Map<String, String> headers = request.getHeaders();
    if (headers.containsKey("transfer-encoding")) return error(Response.Status.LENGTH_REQUIRED);
    long left = Long.parseLong(headers.getOrDefault("content-length", "0"));
    JSONArray pass = new JSONArray();
    for (String name :
        Arrays.asList(
            "accept", "content-type", "range", "if-range", "if-none-match", "if-modified-since")) {
      if (headers.containsKey(name)) pass.put(new JSONArray().put(name).put(headers.get(name)));
    }
    Stream channel = open.apply("HTTP");
    try {
      channel.send(
          new JSONObject()
              .put("TYPE", "HTTP_OPEN")
              .put("METHOD", request.getMethod().name())
              .put("PATH", path(request))
              .put("ACCESS", "WEB")
              .put("HEADERS", pass));
      byte[] buffer = new byte[48 * 1024];
      while (left > 0) {
        int count = request.getInputStream().read(buffer, 0, (int) Math.min(left, buffer.length));
        if (count < 0) throw new EOFException();
        channel.write(Arrays.copyOf(buffer, count), true);
        left -= count;
      }
      channel.send(new JSONObject().put("TYPE", "HTTP_END"));
      JSONObject head = channel.control("HTTP_RESPONSE");
      int status = head.getInt("STATUS");
      JSONArray fields = head.getJSONArray("HEADERS");
      Response.Status result = Objects.requireNonNull(Response.Status.lookup(status));
      Response res;
      if (request.getMethod() == Method.HEAD || status == 204 || status == 304) {
        channel.control("HTTP_DONE");
        channel.close();
        res = newFixedLengthResponse(result, null, "");
      } else {
        res = newChunkedResponse(result, null, new Body(channel));
      }
      for (int i = 0; i < fields.length(); i++) {
        JSONArray pair = fields.getJSONArray(i);
        String name = pair.getString(0).toLowerCase(Locale.ROOT);
        if (name.equals("content-type")) res.setMimeType(pair.getString(1));
        else if (Arrays.asList(
                "content-range",
                "content-disposition",
                "accept-ranges",
                "cache-control",
                "etag",
                "last-modified",
                "content-encoding")
            .contains(name)) res.addHeader(name, pair.getString(1));
      }
      return res;
    } catch (Exception e) {
      channel.close();
      throw e;
    }
  }

  private static final class Body extends InputStream {
    final Stream stream;
    ByteArrayInputStream chunk = new ByteArrayInputStream(new byte[0]);

    Body(Stream stream) {
      this.stream = stream;
    }

    public int read() throws IOException {
      byte[] b = new byte[1];
      return read(b, 0, 1) == -1 ? -1 : b[0] & 255;
    }

    public int read(byte[] b, int off, int len) throws IOException {
      while (chunk.available() == 0) {
        Pipe.Frame frame = stream.read(60);
        if (frame == null) throw new EOFException();
        if (!frame.binary) {
          try {
            if ("HTTP_DONE".equals(new JSONObject(frame.text()).getString("TYPE"))) return -1;
          } catch (JSONException ignored) {
          }
          throw new IOException("Invalid peer response");
        }
        chunk = new ByteArrayInputStream(frame.bytes);
      }
      return chunk.read(b, off, len);
    }

    public void close() {
      stream.close();
    }
  }

  protected WebSocket openWebSocket(IHTTPSession request) {
    Stream channel = open.apply("WS");
    try {
      String protocol = request.getHeaders().get("sec-websocket-protocol");
      channel.send(
          new JSONObject()
              .put("TYPE", "WS_OPEN")
              .put("ACCESS", "WEB")
              .put("PATH", path(request))
              .put("PROTOCOL", protocol == null ? JSONObject.NULL : protocol.split(",")[0].trim()));
      channel.control("WS_ACCEPT");
    } catch (Exception e) {
      channel.close();
      throw new IllegalStateException("WebSocket refused");
    }
    return new WebSocket(request) {
      protected void onOpen() {
        new Thread(
                () -> {
                  try {
                    while (isOpen()) {
                      Pipe.Frame frame = channel.read(0);
                      if (frame.binary) send(frame.bytes);
                      else send(frame.text());
                    }
                  } catch (IOException e) {
                    fail();
                  } finally {
                    channel.close();
                  }
                },
                "C3Peer-WS")
            .start();
      }

      private void fail() {
        try {
          if (isOpen()) close(WebSocketFrame.CloseCode.InternalServerError, "", false);
        } catch (IOException ignored) {
        }
      }

      protected void onMessage(WebSocketFrame frame) {
        try {
          channel.write(
              frame.getBinaryPayload(), frame.getOpCode() == WebSocketFrame.OpCode.Binary);
        } catch (IOException e) {
          fail();
        }
      }

      protected void onClose(WebSocketFrame.CloseCode code, String reason, boolean remote) {
        channel.close();
      }

      protected void onException(IOException e) {
        channel.close();
      }

      protected void onPong(WebSocketFrame frame) {}
    };
  }
}
