import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { makeEnvironmentHttpApiGroupClient, makeEnvironmentHttpApiUrlBuilder } from "./http.ts";

const recordingClient = (requested: Array<string>) =>
  HttpClient.make((request, url) => {
    requested.push(url.toString());
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })));
  });

const metadataClient = (httpClient: HttpClient.HttpClient, httpBaseUrl: string) =>
  makeEnvironmentHttpApiGroupClient(httpBaseUrl, "metadata").pipe(
    Effect.provideService(HttpClient.HttpClient, httpClient),
  );

describe("environment HTTP API clients", () => {
  it.effect("reuses each HTTP client's normalized base URL and preserves mounted paths", () =>
    Effect.gen(function* () {
      const toFirst: Array<string> = [];
      const toSecond: Array<string> = [];
      const first = recordingClient(toFirst);
      const second = recordingClient(toSecond);

      const mounted = "https://a.test/some/path";
      const client = yield* metadataClient(first, mounted);
      expect(yield* metadataClient(first, `${mounted}/`)).toBe(client);
      const rootClient = yield* metadataClient(first, "https://a.test/");
      const otherTransportClient = yield* metadataClient(second, mounted);
      expect(rootClient).not.toBe(client);
      expect(otherTransportClient).not.toBe(client);

      yield* Effect.ignore(client.descriptor());
      yield* Effect.ignore(rootClient.descriptor());
      yield* Effect.ignore((yield* metadataClient(first, "https://b.test/")).descriptor());
      yield* Effect.ignore(otherTransportClient.descriptor());
      expect(toFirst).toEqual([
        "https://a.test/some/path/.well-known/t3/environment",
        "https://a.test/.well-known/t3/environment",
        "https://b.test/.well-known/t3/environment",
      ]);
      expect(toSecond).toEqual(["https://a.test/some/path/.well-known/t3/environment"]);

      const urls = makeEnvironmentHttpApiUrlBuilder(mounted);
      expect(makeEnvironmentHttpApiUrlBuilder(`${mounted}/`)).toBe(urls);
      expect(makeEnvironmentHttpApiUrlBuilder("https://a.test/")).not.toBe(urls);
      expect(urls.metadata.descriptor()).toBe(
        "https://a.test/some/path/.well-known/t3/environment",
      );
    }),
  );
});
