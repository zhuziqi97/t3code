// oxlint-disable effecttsgo/node-builtin-import -- The desktop consent callback owns an ephemeral loopback listener and a PKCE verifier.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

export async function requestConveneConsent(
  baseUrl: string,
  name: string,
  openBrowser: (authorizationUrl: string) => Promise<void>,
  signal: AbortSignal,
): Promise<{ readonly code: string; readonly code_verifier: string } | null> {
  const state = NodeCrypto.randomBytes(32).toString("base64url");
  const code_verifier = NodeCrypto.randomBytes(32).toString("base64url");
  const code_challenge = NodeCrypto.createHash("sha256").update(code_verifier).digest("base64url");
  const consent = Promise.withResolvers<string | null>();
  const server = NodeHttp.createServer((request, response) => {
    const callback = URL.parse(request.url ?? "", "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Connection", "close");
    if (request.method !== "GET" || callback?.pathname !== "/callback") {
      response.writeHead(404).end();
      return;
    }
    const code = callback.searchParams.get("code");
    const error = callback.searchParams.get("error");
    if (
      callback.searchParams.get("state") !== state ||
      !(
        (code && /^[A-Za-z0-9_-]{43}$/.test(code) && error === null) ||
        (code === null && error === "access_denied")
      )
    ) {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("You can close this tab and return to C3 Code.");
    consent.resolve(code);
  });

  const cancel = () => consent.reject(new Error("Convene sign-in did not finish."));
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const code = await Promise.all([
      consent.promise,
      (async () => {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        if (signal.aborted) return;
        const bound = server.address();
        if (!bound || typeof bound === "string")
          throw new Error("Could not start the sign-in callback.");
        const query = new URLSearchParams({
          name,
          state,
          code_challenge,
          code_challenge_method: "S256",
          redirect_uri: `http://127.0.0.1:${bound.port}/callback`,
        });
        await openBrowser(`${baseUrl}/desktop/authorize?${query}`);
      })(),
    ]).then(([value]) => value);
    return code ? { code, code_verifier } : null;
  } finally {
    signal.removeEventListener("abort", cancel);
    server.close();
  }
}
