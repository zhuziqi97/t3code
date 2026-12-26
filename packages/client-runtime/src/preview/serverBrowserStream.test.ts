import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE } from "@t3tools/contracts/preview";

import {
  createPreviewStreamClient,
  previewStreamControlLabel,
  previewStreamHostSetupMessage,
  type PreviewStreamControl,
} from "./serverBrowserStream.ts";

import { createI18n } from "../i18n/createI18n.ts";

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static current: FakeSocket;
  readyState = 1;
  binaryType = "";
  readonly sent: string[] = [];
  readonly closes: Array<number | undefined> = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.current = this;
  }
  send(value: string) {
    this.sent.push(value);
  }
  close(code?: number) {
    this.closes.push(code);
    this.readyState = 3;
  }
  message(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  control(value: PreviewStreamControl) {
    this.message(JSON.stringify({ type: "control", ...value }));
  }
}

const target = {
  access: {
    httpBase: "http://preview.test/api/preview-stream",
    wsBase: "ws://preview.test/api/preview-stream",
    query: {},
    credentials: true,
  },
  threadId: "thread",
  tabId: "tab",
  maxWidth: 800,
  maxHeight: 600,
};

describe("preview stream control", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
  afterEach(() => vi.unstubAllGlobals());
  const connect = () => {
    const onFrame = vi.fn();
    const onControl = vi.fn();
    const client = createPreviewStreamClient(target, {
      onFrame,
      onControl,
      onViewport: vi.fn(),
      onConnectedChange: vi.fn(),
      onUnauthorized: vi.fn(),
    });
    return { client, socket: FakeSocket.current, onFrame, onControl };
  };
  const agent: PreviewStreamControl = {
    canOperate: true,
    controller: "agent",
    generation: 1,
    dialog: null,
  };

  it("pauses and resumes frame streaming regardless of control and syncs pause across open/reconnect", () => {
    vi.useFakeTimers();
    try {
      const onFrame = vi.fn();
      const client = createPreviewStreamClient(
        { ...target, paused: true },
        {
          onFrame,
          onControl: vi.fn(),
          onViewport: vi.fn(),
          onConnectedChange: vi.fn(),
          onUnauthorized: vi.fn(),
        },
      );
      const firstSocket = FakeSocket.current;
      expect(new URL(firstSocket.url).searchParams.get("paused")).toBe("true");
      firstSocket.readyState = 0; // CONNECTING
      client.setPaused(false);
      expect(firstSocket.sent).toEqual([]);
      firstSocket.readyState = FakeSocket.OPEN;
      firstSocket.dispatchEvent(new Event("open"));
      expect(firstSocket.sent).toEqual(['{"type":"resume"}']);

      // Read-only / non-controlling viewers can pause and resume their own stream.
      firstSocket.control({ ...agent, canOperate: false });
      client.setPaused(true);
      expect(firstSocket.sent).toEqual(['{"type":"resume"}', '{"type":"pause"}']);

      // In-flight binary frames arriving while paused are acked without painting.
      firstSocket.message(new ArrayBuffer(4));
      expect(onFrame).not.toHaveBeenCalled();
      expect(firstSocket.sent).toEqual(['{"type":"resume"}', '{"type":"pause"}', '{"type":"ack"}']);

      // Reconnecting while paused includes paused=true on the new WebSocket URL.
      firstSocket.dispatchEvent(Object.assign(new Event("close"), { code: 1012 }));
      vi.advanceTimersByTime(500);
      expect(FakeSocket.current).not.toBe(firstSocket);
      expect(new URL(FakeSocket.current.url).searchParams.get("paused")).toBe("true");
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes the frame cap in place only on a server that supports it", () => {
    vi.useFakeTimers();
    try {
      const { client, socket } = connect();
      socket.control(agent);
      // An older server never says it supports the message, so the caller must reconnect.
      expect(client.setFrameCap(1200, 900)).toBe(false);
      expect(socket.sent).toEqual([]);

      socket.message(JSON.stringify({ type: "frameCapSupported" }));
      expect(client.setFrameCap(1600, 1200)).toBe(true);
      expect(socket.sent).toEqual(['{"type":"frameCap","maxWidth":1600,"maxHeight":1200}']);
      expect(client.setFrameCap(1600, 1200)).toBe(true);
      expect(socket.sent).toHaveLength(1);

      socket.dispatchEvent(Object.assign(new Event("close"), { code: 1012 }));
      vi.advanceTimersByTime(500);
      const params = new URL(FakeSocket.current.url).searchParams;
      expect([params.get("maxWidth"), params.get("maxHeight")]).toEqual(["1600", "1200"]);
      // Support is per connection.
      expect(client.setFrameCap(1800, 1300)).toBe(false);
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("paints the latest frame an older server sent while paused on resume, never across reconnects", () => {
    vi.useFakeTimers();
    try {
      const { client, socket, onFrame } = connect();
      const frame = (value: number) => new Uint8Array([value]).buffer;
      const first = frame(1);
      socket.message(first);
      client.setPaused(true);
      // An older server ignores pause and keeps streaming; every frame is still acked.
      socket.message(frame(9));
      const second = frame(2);
      socket.message(second);
      expect(onFrame).toHaveBeenCalledTimes(1);
      expect(socket.sent.filter((sent) => sent === '{"type":"ack"}')).toHaveLength(3);
      client.setPaused(false);
      expect(onFrame).toHaveBeenNthCalledWith(2, second);
      client.setPaused(true);
      client.setPaused(false);
      expect(onFrame).toHaveBeenCalledTimes(2);

      client.setPaused(true);
      socket.message(frame(3));
      socket.dispatchEvent(Object.assign(new Event("close"), { code: 1012 }));
      vi.advanceTimersByTime(500);
      client.setPaused(false);
      expect(onFrame).toHaveBeenCalledTimes(2);

      client.setPaused(true);
      FakeSocket.current.message(frame(4));
      client.stop();
      client.setPaused(false);
      expect(onFrame).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps read-only frames flowing while refusing takeover and every mutation", () => {
    const { client, socket, onFrame } = connect();
    socket.control({ ...agent, canOperate: false });
    const frame = new ArrayBuffer(3);
    socket.message(frame);
    expect(onFrame).toHaveBeenCalledWith(frame);
    expect(client.send({ type: "takeControl" })).toBe(false);
    expect(client.send({ type: "resize", width: 390, height: 844 })).toBe(false);
    expect(client.send({ type: "reload" })).toBe(false);
    expect(socket.sent).toEqual(['{"type":"ack"}']);
    client.stop();
  });

  it("revokes input immediately on release and exposes pending dialog state", () => {
    const { client, socket, onControl } = connect();
    const owned = {
      ...agent,
      controller: "you" as const,
      dialog: { type: "prompt", message: "Name?", defaultValue: "initial" },
    };
    socket.control(owned);
    expect(onControl).toHaveBeenLastCalledWith(owned);
    expect(client.send({ type: "dialog", accept: true, promptText: "answer" })).toBe(true);
    expect(client.send({ type: "releaseControl" })).toBe(true);
    socket.control({ ...agent, generation: 2 });
    expect(client.send({ type: "text", text: "late input" })).toBe(false);
    expect(client.send({ type: "dialog", accept: false })).toBe(false);
    client.stop();
  });
});

describe("preview stream downloads", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
  afterEach(() => vi.unstubAllGlobals());

  it("reports why the server's browser cannot start and does not reconnect", () => {
    vi.useFakeTimers();
    try {
      const onUnavailable = vi.fn();
      const onUnauthorized = vi.fn();
      createPreviewStreamClient(target, {
        onFrame: vi.fn(),
        onControl: vi.fn(),
        onViewport: vi.fn(),
        onConnectedChange: vi.fn(),
        onUnauthorized,
        onUnavailable,
      });
      const socket = FakeSocket.current;
      const reason = "T3 is installing its headless browser (unpacking). Try again in a minute.";
      socket.message(JSON.stringify({ type: "unavailable", message: reason }));
      socket.dispatchEvent(
        Object.assign(new Event("close"), {
          code: PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
          reason: "truncated",
        }),
      );
      vi.advanceTimersByTime(10_000);
      expect(onUnavailable).toHaveBeenCalledWith(reason);
      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(FakeSocket.current).toBe(socket);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a download at a URL carrying the stream's ticket", () => {
    const onDownload = vi.fn();
    createPreviewStreamClient(
      {
        ...target,
        access: { ...target.access, query: { wsTicket: "ticket" }, credentials: false },
      },
      {
        onFrame: vi.fn(),
        onDownload,
        onViewport: vi.fn(),
        onConnectedChange: vi.fn(),
        onUnauthorized: vi.fn(),
      },
    );
    FakeSocket.current.message(
      JSON.stringify({ type: "download", id: "d1", fileName: "a b.csv", sizeBytes: 3 }),
    );
    expect(onDownload).toHaveBeenCalledExactlyOnceWith({
      fileName: "a b.csv",
      sizeBytes: 3,
      url: "http://preview.test/api/preview-stream/download?threadId=thread&tabId=tab&id=d1&wsTicket=ticket",
    });
  });
});

describe("preview stream agent pointer", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
  afterEach(() => vi.unstubAllGlobals());

  it("reports where the agent moves and clicks, ignoring malformed points", () => {
    const onPointer = vi.fn();
    createPreviewStreamClient(target, {
      onFrame: vi.fn(),
      onPointer,
      onViewport: vi.fn(),
      onConnectedChange: vi.fn(),
      onUnauthorized: vi.fn(),
    });
    FakeSocket.current.message(
      JSON.stringify({ type: "pointer", phase: "drag", x: 1, y: 2, sequence: 1 }),
    );
    FakeSocket.current.message(
      JSON.stringify({ type: "pointer", phase: "click", x: 140, y: 50, sequence: 2 }),
    );
    expect(onPointer).toHaveBeenCalledExactlyOnceWith({
      phase: "click",
      x: 140,
      y: 50,
      sequence: 2,
    });
  });
});

describe("viewer presentation", () => {
  it("translates control states without changing the control or default English for other clients", () => {
    const zh = createI18n({ lng: "zh" }).t;
    const control: PreviewStreamControl = {
      canOperate: true,
      controller: "you",
      generation: 7,
      dialog: { type: "prompt", message: "raw 页面", defaultValue: "原文" },
    };
    expect(previewStreamControlLabel(null)).toBe("Connecting...");
    expect(previewStreamControlLabel(null, zh)).toBe("正在连接…");
    expect(previewStreamControlLabel(control)).toBe("You have control");
    expect(previewStreamControlLabel(control, zh)).toBe("你拥有控制权");
    expect(previewStreamControlLabel({ ...control, canOperate: false }, zh)).toBe("只读");
    expect(previewStreamControlLabel({ ...control, controller: "another-viewer" }, zh)).toBe(
      "其他查看者拥有控制权",
    );
    expect(previewStreamControlLabel({ ...control, controller: "unclaimed" }, zh)).toBe("正在查看");
    expect(control).toEqual({
      canOperate: true,
      controller: "you",
      generation: 7,
      dialog: { type: "prompt", message: "raw 页面", defaultValue: "原文" },
    });
    const setup = { need: "sandbox", command: "sudo npx t3 browser setup --原文" } as const;
    expect(previewStreamHostSetupMessage(setup, zh)).toContain("沙箱");
    expect(previewStreamHostSetupMessage(setup)).toContain("This server's host blocks the sandbox");
    expect(setup.command).toBe("sudo npx t3 browser setup --原文");
  });
});

describe("preview connection failures and readiness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const connect = () => {
    const events = {
      onFrame: vi.fn(),
      onViewport: vi.fn(),
      onConnectedChange: vi.fn(),
      onUnauthorized: vi.fn(),
      onConnectionFailure: vi.fn(),
      onStatus: vi.fn(),
    };
    const client = createPreviewStreamClient(target, events);
    return { client, events, socket: FakeSocket.current };
  };
  it("sends normal closure once when an established viewer intentionally stops", () => {
    const { client, events, socket } = connect();
    socket.dispatchEvent(new Event("open"));

    client.stop();
    client.stop();
    socket.dispatchEvent(Object.assign(new Event("close"), { code: 1000, reason: "" }));
    vi.runAllTimers();

    expect(socket.closes).toEqual([1000]);
    expect(events.onConnectionFailure).not.toHaveBeenCalled();
    expect(events.onUnauthorized).not.toHaveBeenCalled();
    expect(FakeSocket.current).toBe(socket);
  });

  it("cancels a pending handshake without requesting normal closure", () => {
    const { client, events, socket } = connect();
    socket.readyState = FakeSocket.CONNECTING;
    client.stop();

    expect(socket.closes).toEqual([undefined]);
    expect(events.onConnectionFailure).not.toHaveBeenCalled();
  });

  it("keeps an errored socket on the connection failure path", () => {
    const { client, events, socket } = connect();
    socket.dispatchEvent(new Event("error"));
    socket.dispatchEvent(Object.assign(new Event("close"), { code: 1006, reason: "" }));
    client.stop();

    expect(socket.closes).toEqual([undefined]);
    expect(events.onConnectionFailure).toHaveBeenCalledOnce();
  });

  it("does not replace a reported launch failure with normal closure on teardown", () => {
    const { client, events, socket } = connect();
    events.onStatus.mockImplementation(() => client.stop());
    socket.message(
      JSON.stringify({ type: "status", status: { state: "failed", reason: "launch" } }),
    );

    expect(socket.closes).toEqual([undefined]);
  });

  it.each([1005, 1006, 1011, 1012])(
    "requests fresh access for transport close %s without claiming unauthorized",
    (code) => {
      const { client, events, socket } = connect();
      socket.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
      expect(events.onUnauthorized).not.toHaveBeenCalled();
      expect(events.onConnectionFailure).toHaveBeenCalledOnce();
      vi.runAllTimers();
      expect(FakeSocket.current).toBe(socket);
      expect(client.send({ type: "text", text: "dropped" })).toBe(false);
      client.stop();
    },
  );
  it.each([1008, 4401])("preserves explicit authorization denial %s", (code) => {
    const { events, socket, client } = connect();
    socket.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
    expect(events.onUnauthorized).toHaveBeenCalledOnce();
    expect(events.onConnectionFailure).not.toHaveBeenCalled();
    client.stop();
  });
  it("reports preparation then readiness, and does not retry known launch failures", () => {
    const { events, socket, client } = connect();
    for (const state of ["preparing", "ready"])
      socket.message(JSON.stringify({ type: "status", status: { state } }));
    socket.message(
      JSON.stringify({ type: "status", status: { state: "failed", reason: "launch" } }),
    );
    socket.dispatchEvent(Object.assign(new Event("close"), { code: 1011, reason: "" }));
    vi.runAllTimers();
    expect(events.onStatus.mock.calls.map(([value]) => value.state)).toEqual([
      "preparing",
      "ready",
      "failed",
    ]);
    expect(events.onUnauthorized).not.toHaveBeenCalled();
    expect(events.onConnectionFailure).not.toHaveBeenCalled();
    expect(FakeSocket.current).toBe(socket);
    client.stop();
  });
});
