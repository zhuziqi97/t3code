import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  resolveDirectPairingUrl,
  resolveHostedPairingUrl,
} from "@t3tools/client-runtime/environment-access";
import { configuredHostedAppOrigin } from "../../hostedPairing";

describe("settings pairing URL helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses direct backend pairing URLs for HTTP endpoints", () => {
    expect(
      resolveHostedPairingUrl("http://192.168.1.44:3773", "PAIRCODE", configuredHostedAppOrigin()),
    ).toBeNull();
    expect(resolveDirectPairingUrl("http://192.168.1.44:3773", "PAIRCODE")).toBe(
      "http://192.168.1.44:3773/pair#token=PAIRCODE",
    );
  });

  it("uses hosted pairing URLs for HTTPS endpoints", () => {
    vi.stubEnv("VITE_HOSTED_APP_URL", "https://preview.example.test");

    expect(
      resolveHostedPairingUrl(
        "https://host.tailnet.example.ts.net:3773",
        "PAIRCODE",
        configuredHostedAppOrigin(),
      ),
    ).toBe(
      "https://preview.example.test/pair?host=https%3A%2F%2Fhost.tailnet.example.ts.net%3A3773#token=PAIRCODE",
    );
  });
});
