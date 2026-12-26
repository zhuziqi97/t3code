// oxlint-disable effecttsgo/node-builtin-import -- Bridge the Electron loopback HTTP/WS server to native data channels.
// oxlint-disable-next-line t3code/namespace-node-imports -- The Node types expose these helpers as named exports.
import { on, once } from "node:events";
import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";

import * as NodeWS from "@effect/platform-node/NodeWS";
import { ConveneHttpOpen } from "@t3tools/contracts/convene";
import type { openConvenePeer } from "@t3tools/shared/convenePeer";
import * as Schema from "effect/Schema";

export type ConveneDesktopPeer = Awaited<ReturnType<typeof openConvenePeer>>;
const isHttpOpen = Schema.is(ConveneHttpOpen);
const decodeHttpResponse = Schema.decodeUnknownSync(
  Schema.Struct({
    TYPE: Schema.Literal("HTTP_RESPONSE"),
    STATUS: Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 599 })),
    HEADERS: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  }),
);
const CHUNK_BYTES = 48 * 1024;
const webSockets = new NodeWS.WebSocketServer({ noServer: true, clientTracking: false });

export function writeConveneResponse(
  response: NodeHttp.ServerResponse,
  status: number,
  headers: NodeHttp.IncomingHttpHeaders,
) {
  for (const [key, value] of Object.entries(headers)) {
    if (
      value !== undefined &&
      !["set-cookie", "connection", "keep-alive", "vary"].includes(key) &&
      !key.startsWith("access-control-")
    ) {
      response.setHeader(key, value);
    }
  }
  response.writeHead(status);
}

export async function relayPeerHttp(
  peer: ConveneDesktopPeer,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  path: string,
  headers: NodeHttp.IncomingHttpHeaders,
) {
  const open = {
    TYPE: "HTTP_OPEN",
    METHOD: request.method,
    PATH: path,
    HEADERS: Object.entries(headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value]],
    ),
    ACCESS: "WEB",
  };
  if (!isHttpOpen(open)) {
    response.writeHead(405).end();
    return;
  }
  const abort = new AbortController();
  const stop = () => abort.abort();
  response.once("close", stop);
  try {
    const channel = await peer.open("HTTP", abort.signal);
    await channel.write(JSON.stringify(open));
    const upload = async () => {
      for await (const chunk of request) {
        if (!Buffer.isBuffer(chunk)) throw new Error("Invalid request body.");
        for (let offset = 0; offset < chunk.length; offset += CHUNK_BYTES) {
          await channel.write(chunk.subarray(offset, offset + CHUNK_BYTES));
        }
      }
      await channel.write(JSON.stringify({ TYPE: "HTTP_END" }));
    };
    const download = async () => {
      const first = await channel.read();
      const reply = decodeHttpResponse(typeof first === "string" ? JSON.parse(first) : null);
      writeConveneResponse(response, reply.STATUS, Object.fromEntries(reply.HEADERS));
      while (true) {
        const frame = await channel.read();
        if (typeof frame === "string") {
          if (JSON.parse(frame).TYPE !== "HTTP_DONE") throw new Error("Invalid peer response.");
          response.end();
          return;
        }
        if (!response.write(frame)) await once(response, "drain", { signal: abort.signal });
      }
    };
    await Promise.all([upload(), download()]);
  } catch {
    if (response.writableEnded || response.destroyed) return;
    if (response.headersSent) response.destroy();
    else response.writeHead(502).end();
  } finally {
    response.off("close", stop);
    abort.abort();
  }
}

export async function relayPeerUpgrade(
  peer: ConveneDesktopPeer,
  request: NodeHttp.IncomingMessage,
  socket: NodeStream.Duplex,
  head: Buffer,
  path: string,
) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  socket.once("close", stop);
  socket.on("error", stop);
  try {
    const channel = await peer.open("WS", abort.signal);
    await channel.write(
      JSON.stringify({
        TYPE: "WS_OPEN",
        PATH: path,
        PROTOCOL: request.headers["sec-websocket-protocol"]?.split(",", 1)[0]?.trim() || null,
        ACCESS: "WEB",
      }),
    );
    const reply = await channel.read();
    if (typeof reply !== "string" || JSON.parse(reply).TYPE !== "WS_ACCEPT") {
      throw new Error("Peer did not accept the socket.");
    }
    webSockets.handleUpgrade(request, socket, head, (ws) => {
      const incoming = async () => {
        for await (const [data, binary] of on(ws, "message", {
          signal: abort.signal,
          highWaterMark: 16,
          lowWaterMark: 4,
        }) as AsyncIterableIterator<[NodeWS.RawData, boolean]>) {
          const bytes = Buffer.isBuffer(data)
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.from(data);
          await channel.write(binary ? bytes : bytes.toString());
        }
      };
      const outgoing = async () => {
        while (true) {
          const frame = await channel.read();
          await new Promise<void>((resolve, reject) => {
            ws.send(frame, (error) => (error ? reject(error) : resolve()));
          });
        }
      };
      ws.on("error", stop);
      ws.once("close", stop);
      void Promise.race([incoming(), outgoing()])
        .finally(() => {
          if (ws.readyState === NodeWS.WebSocket.OPEN) ws.close(1011);
          abort.abort();
        })
        .catch(() => {});
    });
  } catch {
    abort.abort();
    if (!socket.destroyed)
      socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  }
}
