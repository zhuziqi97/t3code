import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

// React Native declares its three-argument constructor separately from the DOM types.
const NativeWebSocket = globalThis.WebSocket as new (
  url: string,
  protocols?: string | string[],
  options?: { headers: Readonly<Record<string, string>> },
) => Socket.WebSocketLike;

export const layer = Layer.succeed(Socket.WebSocketConstructor, (url, options) => {
  if (options === undefined || typeof options === "string" || Array.isArray(options)) {
    return new NativeWebSocket(url, options);
  }
  return new NativeWebSocket(
    url,
    options.protocols,
    options.headers ? { headers: options.headers } : undefined,
  );
});
