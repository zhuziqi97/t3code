// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- HTTP and upgrade streams cross from an ephemeral loopback listener to the authorized TLS endpoint.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import type * as NodeStream from "node:stream";

import {
  type ConveneDesktopPeer,
  relayPeerHttp,
  relayPeerUpgrade,
  writeConveneResponse,
} from "./ConveneDesktopPeer.ts";

const WEBSOCKET_TICKET_LIFETIME_MS = 30_000;
const TICKET_PATH = "/api/auth/websocket-ticket";
const SIGNED_ASSET = /^\/api\/assets\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\/[^/]+$/;
const SIGNED_UPLOAD = /^\/api\/attachments\/upload\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const DEVICE_MEDIA = /^\/api\/device-hub\/vendor\/serve-(?:emu|sim)\//;

function signedResource(method: string | undefined, path: string) {
  return (
    ((method === "GET" || method === "HEAD") && SIGNED_ASSET.test(path)) ||
    (method === "POST" && SIGNED_UPLOAD.test(path))
  );
}

function relayMedia(method: string | undefined, path: string, url: URL, direct: boolean) {
  if (
    !url.searchParams.get("wsTicket")?.trim() ||
    (!direct && !url.searchParams.get("conveneMedia")?.startsWith("c."))
  ) {
    return false;
  }
  return (
    (method === "GET" && path === "/api/preview-stream/download") ||
    (method === "POST" && path === "/api/preview-stream/upload") ||
    (method === "WS" && (path === "/api/preview-stream/ws" || path === "/api/preview/tunnel")) ||
    ((method === "GET" || method === "POST" || method === "WS") && DEVICE_MEDIA.test(path))
  );
}

export async function openConveneDesktopSession(
  input: { readonly allowedOrigins: ReadonlyArray<string> } & (
    | {
        readonly httpBaseUrl: string;
        readonly expiresAt: number;
        readonly accessToken: string;
        readonly onDescriptorDenied: () => Promise<void>;
      }
    | {
        readonly peer: ConveneDesktopPeer;
        readonly recover: (signal: AbortSignal) => Promise<ConveneDesktopPeer | undefined>;
      }
  ),
) {
  let peer = "peer" in input ? input.peer : undefined;
  let onDescriptorDenied = "peer" in input ? undefined : input.onDescriptorDenied;
  const lifetime = new AbortController();
  let recovering: Promise<void> | undefined;
  let expiry: AbortSignal | undefined;
  const upstream = new URL("httpBaseUrl" in input ? input.httpBaseUrl : "http://127.0.0.1/");
  const localToken = "convene-desktop-local-" + NodeCrypto.randomBytes(32).toString("base64url");
  const tickets = new Map<string, number>();
  const sockets = new Set<NodeStream.Duplex>();
  let localHost = "";

  function target(request: NodeHttp.IncomingMessage) {
    if (request.headers.host !== localHost || !request.url?.startsWith("/")) return null;
    const url = URL.parse(request.url, upstream.origin);
    if (url?.origin !== upstream.origin || !url.pathname.startsWith(upstream.pathname)) return null;
    return { url, path: "/" + url.pathname.slice(upstream.pathname.length) };
  }

  function isAppRequest(request: NodeHttp.IncomingMessage) {
    const origin = request.headers.origin;
    return origin === undefined || input.allowedOrigins.includes(origin);
  }

  function relayHeaders(request: NodeHttp.IncomingMessage, upgrade: boolean, media: boolean) {
    const headers = { ...request.headers };
    delete headers.host;
    delete headers.origin;
    delete headers.cookie;
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    for (const key of Object.keys(headers)) {
      if (key.startsWith("sec-fetch-")) delete headers[key];
    }
    if (!upgrade) {
      delete headers.connection;
      delete headers.upgrade;
    }
    if (media || "peer" in input) delete headers.authorization;
    else headers.authorization = `Bearer ${input.accessToken}`;
    return headers;
  }

  const server = NodeHttp.createServer(async (request, response) => {
    const destination = target(request);
    if (!destination || !isAppRequest(request)) {
      response.writeHead(404).end();
      return;
    }
    const origin = request.headers.origin ?? input.allowedOrigins[0];
    if (origin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Expose-Headers", "*");
    }
    if (request.method === "OPTIONS") {
      response.setHeader(
        "Access-Control-Allow-Methods",
        "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      );
      response.setHeader(
        "Access-Control-Allow-Headers",
        request.headers["access-control-request-headers"] ?? "",
      );
      response.setHeader("Access-Control-Allow-Private-Network", "true");
      response.writeHead(204).end();
      return;
    }
    const authenticated = request.headers.authorization === `Bearer ${localToken}`;
    const media =
      !authenticated && relayMedia(request.method, destination.path, destination.url, !!peer);
    if (!authenticated && !media && !signedResource(request.method, destination.path)) {
      response.writeHead(401).end();
      return;
    }
    const descriptor =
      authenticated &&
      request.method === "GET" &&
      destination.path === "/.well-known/t3/environment";
    if (peer?.closed.aborted && "peer" in input) {
      // Only the supervisor's authenticated discovery can resume a binding. Never queue writes.
      if (!server.listening || !descriptor) {
        response.writeHead(503).end();
        return;
      }
      recovering ??= input
        .recover(lifetime.signal)
        .then((next) => {
          if (!next) return;
          if (lifetime.signal.aborted || next.closed.aborted) {
            next.close();
            throw new Error("Desktop session ended.");
          }
          expiry?.removeEventListener("abort", close);
          peer = next;
          peer.closed.addEventListener("abort", disconnected, { once: true });
        })
        .finally(() => {
          recovering = undefined;
        });
      try {
        await recovering;
      } catch {
        response.writeHead(403).end();
        close();
        return;
      }
      if (response.destroyed) return;
      if (peer.closed.aborted) {
        response.writeHead(503).end();
        return;
      }
    }
    if (
      request.method === "POST" &&
      (destination.path === TICKET_PATH || destination.path === TICKET_PATH + "/rpc")
    ) {
      const now = Date.now();
      for (const [ticket, expiry] of tickets) {
        if (expiry <= now) tickets.delete(ticket);
      }
      const ticket = NodeCrypto.randomBytes(32).toString("base64url");
      const expiresAt = now + WEBSOCKET_TICKET_LIFETIME_MS;
      tickets.set(ticket, expiresAt);
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ ticket, expiresAt: new Date(expiresAt).toISOString() }));
      return;
    }

    if (peer) {
      void relayPeerHttp(
        peer,
        request,
        response,
        destination.path + destination.url.search,
        relayHeaders(request, false, media),
      );
      return;
    }

    const remote = NodeHttps.request(
      destination.url,
      {
        method: request.method,
        headers: relayHeaders(request, false, media),
      },
      (incoming) => {
        writeConveneResponse(response, incoming.statusCode ?? 502, incoming.headers);
        incoming.on("error", () => response.destroy());
        if (descriptor && (incoming.statusCode === 401 || incoming.statusCode === 403)) {
          // Revocation closes the loopback sockets. Deliver the original denial first.
          response.once("finish", () => {
            if (!server.listening || !onDescriptorDenied) return;
            void onDescriptorDenied().catch(() => {});
            onDescriptorDenied = undefined;
          });
        }
        incoming.pipe(response);
      },
    );
    remote.on("error", () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.on("close", () => remote.destroy());
    request.pipe(remote);
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request, socket, head) => {
    const destination = target(request);
    const media =
      destination !== null && relayMedia("WS", destination.path, destination.url, !!peer);
    const ticket = destination?.url.searchParams.get("wsTicket");
    const expiry = ticket ? tickets.get(ticket) : undefined;
    if (
      !destination ||
      !isAppRequest(request) ||
      (!media &&
        (destination.path !== "/ws" || !ticket || expiry === undefined || expiry <= Date.now()))
    ) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    if (!media && ticket) {
      tickets.delete(ticket);
      destination.url.searchParams.delete("wsTicket");
    }
    if (peer) {
      void relayPeerUpgrade(peer, request, socket, head, destination.path + destination.url.search);
      return;
    }
    const remote = NodeHttps.request(destination.url, {
      method: "GET",
      headers: relayHeaders(request, true, media),
    });
    remote.on("response", (response) => {
      response.resume();
      socket.end(
        `HTTP/1.1 ${response.statusCode ?? 502} Upgrade refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    });
    remote.on("error", () => socket.destroy());
    socket.on("error", () => remote.destroy());
    socket.on("close", () => remote.destroy());
    remote.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      const headers = Object.entries(response.headers)
        .filter(
          ([name]) =>
            name === "connection" || name === "upgrade" || name.startsWith("sec-websocket-"),
        )
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers}\r\n`);
      if (upstreamHead.length > 0) socket.write(upstreamHead);
      if (head.length > 0) upstreamSocket.write(head);
      socket.on("close", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => socket.destroy());
      upstreamSocket.on("error", () => socket.destroy());
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    remote.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Could not start the desktop session listener.");
  }
  localHost = `127.0.0.1:${address.port}`;
  function disconnectSockets() {
    for (const socket of sockets) socket.destroy();
    tickets.clear();
  }
  function disconnected() {
    disconnectSockets();
    const remaining = peer ? peer.expiresAt - Date.now() : 0;
    if (remaining <= 0) return close();
    expiry = AbortSignal.timeout(remaining);
    expiry.addEventListener("abort", close, { once: true });
  }
  function stopRecovery() {
    peer?.closed.removeEventListener("abort", disconnected);
    expiry?.removeEventListener("abort", close);
    if (recovering) lifetime.abort();
  }
  const close = () => {
    stopRecovery();
    server.close();
    disconnectSockets();
    peer?.close();
  };
  let deadline = "expiresAt" in input ? input.expiresAt : input.peer.expiresAt;
  if ("expiresAt" in input) {
    const remaining = input.expiresAt - Date.now();
    if (remaining <= 0) {
      close();
      throw new Error("Desktop session expired.");
    }
    expiry = AbortSignal.timeout(remaining);
    expiry.addEventListener("abort", close, { once: true });
  }
  peer?.closed.addEventListener("abort", disconnected, { once: true });
  if (peer?.closed.aborted) {
    close();
    throw new Error("The desktop peer ended before the local listener opened.");
  }
  return {
    httpBaseUrl: `http://${localHost}${upstream.pathname}`,
    accessToken: localToken,
    sessionId: peer?.sessionId,
    get expiresAt() {
      return peer?.expiresAt ?? deadline;
    },
    isOpen: () => server.listening && (peer?.expiresAt ?? deadline) > Date.now(),
    extend(until: number) {
      if (!server.listening || Date.now() >= deadline || until <= deadline) return false;
      if (peer) {
        if (!peer.extend(until)) return false;
      } else {
        expiry?.removeEventListener("abort", close);
        expiry = AbortSignal.timeout(until - Date.now());
        expiry.addEventListener("abort", close, { once: true });
      }
      deadline = until;
      return true;
    },
    close,
    drain: () =>
      new Promise<void>((resolve) => {
        stopRecovery();
        // Let the renderer's normal WebSocket close reach the Runner before tearing down the lease.
        const deadline = AbortSignal.timeout(750);
        deadline.addEventListener("abort", close, { once: true });
        server.close(() => {
          deadline.removeEventListener("abort", close);
          tickets.clear();
          peer?.close();
          resolve();
        });
      }),
  };
}
