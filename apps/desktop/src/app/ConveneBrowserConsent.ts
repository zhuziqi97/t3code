// oxlint-disable effecttsgo/node-builtin-import -- The desktop consent callback owns an ephemeral loopback listener and a PKCE verifier.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

function consentPage(result: "approved" | "cancelled" | "invalid", zh: boolean) {
  const [title, detail] = {
    approved: zh
      ? ["已确认授权", "可以关闭此标签页。登录结果以 C3 Code 桌面端显示为准。"]
      : [
          "Authorization confirmed",
          "You can close this tab. Check the C3 Code desktop app for the final sign-in result.",
        ],
    cancelled: zh
      ? ["已取消授权", "可以关闭此标签页。需要登录时，请在 C3 Code 中重新发起授权。"]
      : ["Authorization cancelled", "You can close this tab. To sign in, start again in C3 Code."],
    invalid: zh
      ? ["无效请求", "无法验证此次请求。请先返回 C3 Code 查看登录状态。若未登录，再发起授权。"]
      : [
          "Invalid request",
          "This request could not be verified. Check your sign-in status in C3 Code first. Start authorization again only if you’re not signed in.",
        ],
  }[result];
  const icon = { approved: "✓", cancelled: "−", invalid: "!" }[result];
  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · C3 Code</title>
<style>
:root{color-scheme:light dark;font:16px/1.65 system-ui,sans-serif}
body{margin:0;min-height:100svh;display:grid;place-items:center}
main{text-align:center;max-width:26rem;padding:2rem 1.5rem}
strong{font-size:.9rem;letter-spacing:.03em}
span{display:grid;place-items:center;width:3rem;height:3rem;margin:1.5rem auto 1rem;border-radius:50%;background:color-mix(in srgb,currentColor 10%,transparent);font:bold 1.6rem system-ui}
.approved{color:light-dark(#137452,#65dca7)}.invalid{color:light-dark(#b33c24,#ffa990)}
h1{font-size:1.5rem;line-height:1.3;margin:0}p{margin:.75rem 0;opacity:.78}
</style></head><body><main><strong>C3 Code</strong><span aria-hidden="true" class="${result}">${icon}</span><h1>${title}</h1><p>${detail}</p></main></body></html>`;
}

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
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    response.setHeader("Referrer-Policy", "no-referrer");
    const zh = request.headers["accept-language"]?.toLowerCase().startsWith("zh") ?? false;
    const code = callback.searchParams.get("code");
    const error = callback.searchParams.get("error");
    if (
      signal.aborted ||
      ["state", "code", "error"].some((key) => callback.searchParams.getAll(key).length > 1) ||
      callback.searchParams.get("state") !== state ||
      !(
        (code && /^[A-Za-z0-9_-]{43}$/.test(code) && error === null) ||
        (code === null && error === "access_denied")
      )
    ) {
      response.writeHead(400).end(consentPage("invalid", zh));
      return;
    }
    response.writeHead(200).end(consentPage(code ? "approved" : "cancelled", zh));
    consent.resolve(code);
  });

  const cancel = () => {
    if (signal.reason instanceof DOMException && signal.reason.name === "TimeoutError") {
      consent.reject(new Error("Convene sign-in timed out."));
    } else {
      consent.resolve(null);
    }
  };
  try {
    if (signal.aborted) return null;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    if (signal.aborted) return null;
    signal.addEventListener("abort", cancel, { once: true });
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
    void openBrowser(`${baseUrl}/desktop/authorize?${query}`).catch(consent.reject);
    const code = await consent.promise;
    return code ? { code, code_verifier } : null;
  } finally {
    signal.removeEventListener("abort", cancel);
    server.close();
  }
}
