import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { hostedAppUrlConfig, relayUrlConfig, makeCloudCliOAuthConfig } from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect.each(["http://runtime.example.test", "https://relay.t3.codes"])(
  "rejects an insecure or upstream runtime relay override %s",
  (url) => relayUrlConfig.pipe(provideEnv({ T3CODE_RELAY_URL: url }), Effect.flip),
);

it.effect("requires a configured Convene hosted app URL", () =>
  Effect.gen(function* () {
    for (const value of [
      "",
      "app.t3.codes",
      "https://app.t3.codes",
      "http://hosted.example.test",
      "https://hosted.example.test/nested",
      "https://hosted.example.test?alias=true",
    ]) {
      const result = yield* hostedAppUrlConfig.pipe(
        provideEnv({ T3CODE_HOSTED_APP_URL: value }),
        Effect.result,
      );
      assert.isTrue(Result.isFailure(result), value);
    }
    const origin = yield* hostedAppUrlConfig.pipe(
      provideEnv({ T3CODE_HOSTED_APP_URL: "https://hosted.example.test/" }),
    );
    assert.equal(origin, "https://hosted.example.test");
  }),
);

it.effect("derives direct Clerk OAuth endpoints from statically injected public config", () =>
  Effect.gen(function* () {
    const config = yield* makeCloudCliOAuthConfig({
      clerkPublishableKeyFallback: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
      clerkCliOAuthClientIdFallback: "oauth_client_embedded",
    }).pipe(provideEnv({}));

    assert.deepEqual(config, {
      tokenEndpoint: "https://clerk.example.test/oauth/token",
      deviceAuthorizationEndpoint: "https://clerk.example.test/oauth/device_authorization",
      clientId: "oauth_client_embedded",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);
