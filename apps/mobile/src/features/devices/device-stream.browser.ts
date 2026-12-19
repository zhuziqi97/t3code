import {
  createDeviceStreamClient,
  type DeviceScreenSize,
} from "@t3tools/client-runtime/device/stream";

import JMuxer from "jmuxer";
import type { DeviceStreamConfiguration } from "./device-stream-document";

declare global {
  interface Window {
    ReactNativeWebView: { postMessage: (message: string) => void };
  }
}

let activeClient: ReturnType<typeof createDeviceStreamClient> | null = null;

// The WebView has no catalogs: status details leave marked, and React Native resolves them.
const keepMarked = ((message: string) => message) as NonNullable<
  Parameters<typeof createDeviceStreamClient>[3]
>;

export function stop() {
  activeClient?.stop();
  activeClient = null;
}

export function command(button: "home" | "back" | "appSwitcher" | "rotate") {
  if (button === "rotate") activeClient?.rotate();
  else activeClient?.pressButton(button);
}

export function start(configuration: DeviceStreamConfiguration) {
  stop();
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- The native WebView bridge takes one string.
  const post = (message: object) => window.ReactNativeWebView.postMessage(JSON.stringify(message));
  const { colors, platform } = configuration;
  Object.assign(document.documentElement.style, { height: "100%", overflow: "hidden" });
  Object.assign(document.body.style, {
    margin: "0",
    height: "100%",
    overflow: "hidden",
    background: colors.background,
    color: colors.foreground,
    fontFamily: "system-ui",
  });
  const container = document.createElement("div");
  Object.assign(container.style, {
    position: "fixed",
    inset: "0",

    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  });
  const frame = document.createElement("div");
  frame.setAttribute("role", "application");
  frame.setAttribute("aria-label", configuration.labels.screen);
  frame.tabIndex = 0;
  Object.assign(frame.style, {
    position: "relative",
    touchAction: "none",
    userSelect: "none",
    webkitUserSelect: "none",
    webkitTouchCallout: "none",
    outline: "none",
  });
  const canvas = document.createElement("canvas");
  const image = document.createElement("img");
  image.alt = "";
  image.draggable = false;
  image.style.display = "none";
  const inputStatus = document.createElement("div");
  inputStatus.setAttribute("role", "status");
  inputStatus.textContent = configuration.labels.reconnectingControls;
  Object.assign(inputStatus.style, {
    position: "fixed",
    bottom: "12px",
    left: "0",
    right: "0",
    textAlign: "center",
    pointerEvents: "none",
    fontSize: "13px",
    color: colors.muted,
    background: colors.background,
  });
  frame.append(canvas, image);
  container.append(frame);
  document.body.replaceChildren(container, inputStatus);

  let pointerId: number | null = null;
  let inputConnected = false;
  let streaming = false;
  const reportStatus = (status: "connecting" | "streaming" | "error", detail?: string) => {
    if (activeClient !== client) return;
    streaming = status === "streaming";
    inputStatus.style.display = streaming && !inputConnected ? "block" : "none";
    post({ type: "status", status, detail });
  };
  const layout = (screen: DeviceScreenSize | null) => {
    const landscape =
      screen?.orientation === "landscape_left" || screen?.orientation === "landscape_right";
    const aspect = screen
      ? landscape
        ? Math.max(screen.width, screen.height) / Math.min(screen.width, screen.height)
        : Math.min(screen.width, screen.height) / Math.max(screen.width, screen.height)
      : 9 / 19.5;
    const rotation =
      platform === "ios" && screen && screen.width <= screen.height
        ? screen.orientation === "landscape_left"
          ? 90
          : screen.orientation === "landscape_right"
            ? -90
            : screen.orientation === "portrait_upside_down"
              ? 180
              : 0
        : 0;
    const sideways = Math.abs(rotation) === 90;
    frame.style.width = `min(100vw, ${aspect * 100}vh)`;
    frame.style.height = `min(100vh, ${100 / aspect}vw)`;
    for (const media of [canvas, image]) {
      Object.assign(media.style, {
        position: "absolute",
        width: sideways ? `${100 / aspect}%` : "100%",
        height: sideways ? `${100 * aspect}%` : "100%",
        left: "50%",
        top: "50%",
        transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
        pointerEvents: "none",
      });
    }
  };
  layout(null);
  const unauthorized = () => {
    if (activeClient === client) post({ type: "unauthorized" });
  };
  const client = createDeviceStreamClient(
    configuration,
    canvas,
    {
      createAndroidFallback:
        typeof MediaSource === "undefined" ? undefined : createMediaSourceDecoder,
      onStatus: reportStatus,
      onScreen: layout,
      onMjpegFallback: () => {
        canvas.style.display = "none";
        image.style.display = "block";
      },
      onCanvasVideo: () => {
        image.style.display = "none";
        canvas.style.display = "";
      },
      onUnauthorized: unauthorized,
      onInputConnected: (connected) => {
        inputConnected = connected;
        inputStatus.style.display = streaming && !connected ? "block" : "none";
        post({ type: "input", connected });
      },
    },
    keepMarked,
  );
  activeClient = client;
  client.setMjpegImage(image);
  const touch = (event: PointerEvent, phase: "begin" | "move" | "end") => {
    const rect = frame.getBoundingClientRect();
    client.sendTouch(
      phase,
      Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    );
  };
  frame.addEventListener("pointerdown", (event) => {
    if (!inputConnected || pointerId !== null) return;
    event.preventDefault();
    pointerId = event.pointerId;
    frame.setPointerCapture(event.pointerId);
    frame.focus();
    touch(event, "begin");
  });
  frame.addEventListener("pointermove", (event) => {
    if (pointerId === event.pointerId) touch(event, "move");
  });
  const endTouch = (event: PointerEvent) => {
    if (pointerId !== event.pointerId) return;
    pointerId = null;
    touch(event, "end");
  };
  frame.addEventListener("pointerup", endTouch);
  frame.addEventListener("pointercancel", endTouch);
  frame.addEventListener("lostpointercapture", endTouch);
  frame.addEventListener("keydown", (event) => {
    if (!inputConnected) return;
    event.preventDefault();
    client.sendKey(event, "down");
  });
  frame.addEventListener("keyup", (event) => client.sendKey(event, "up"));
  window.addEventListener("pagehide", stop, { once: true });
  post({ type: "input", connected: false });
  client.start();
}

// Old Android WebViews can decode H.264 in a video element but lack WebCodecs.
function createMediaSourceDecoder(
  paint: (video: HTMLVideoElement, width: number, height: number) => void,
  onError: () => void,
) {
  const video = document.createElement("video");
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.style.cssText = "position:absolute; width:1px; height:1px; opacity:0; pointer-events:none";
  document.body.append(video);
  let closed = false;
  // JMuxer emits its buffer creation event only once. Keep the first SPS until sourceopen.
  const pending: Uint8Array[] = [];
  let ready = false;
  const feed = (data: Uint8Array) => {
    muxer.feed({ video: data, duration: 33, isLastVideoFrameComplete: true });
  };
  const muxer = new JMuxer({
    node: video,
    mode: "video",
    flushingTime: 0,
    maxDelay: 200,
    onError,
    onUnsupportedCodec: onError,
    onReady() {
      if (closed) return;
      ready = true;
      for (const data of pending) feed(data);
      pending.length = 0;
      void video.play().catch(() => {
        if (!closed) onError();
      });
    },
  });
  const draw = () => {
    if (closed) return;
    paint(video, video.videoWidth, video.videoHeight);
    if (!closed) video.requestVideoFrameCallback(draw);
  };
  video.requestVideoFrameCallback(draw);
  video.onerror = onError;
  return {
    feed(data: Uint8Array) {
      if (ready) feed(data);
      else pending.push(data);
    },
    close() {
      closed = true;
      video.onerror = null;
      video.pause();
      muxer.destroy();
      video.remove();
    },
  };
}
