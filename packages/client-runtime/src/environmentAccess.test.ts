import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionProfile, type ConnectionRoute } from "./connection/catalog.ts";
import { BearerConnectionTarget, RelayConnectionTarget } from "./connection/model.ts";
import {
  canRevokeOtherClients,
  connectedPairingEndpoints,
  pairingShareOptions,
  resolveCurrentOriginPairingUrl,
  selectPairingShareOption,
  togglePairingScopeSelection,
} from "./environmentAccess.ts";
import { webhookAddress } from "./webhookAddress.ts";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("canRevokeOtherClients", () => {
  const signedIn = (method: "dpop-access-token" | "bearer-access-token", ...keys: string[]) =>
    ({
      clientSessions: [{ current: true, method }],
      connectDevices: keys.map((proofKeyThumbprint) => ({ proofKeyThumbprint })),
    }) as unknown as Parameters<typeof canRevokeOtherClients>[0];

  it.each([
    ["only this device's approval", signedIn("dpop-access-token", "own"), "own", false],
    ["another approved device", signedIn("dpop-access-token", "own", "other"), "own", true],
    [
      "an approval while this device's key is unknown",
      signedIn("dpop-access-token", "own"),
      null,
      true,
    ],
    ["an approval the server does not spare", signedIn("bearer-access-token", "own"), "own", true],
    ["nothing else", signedIn("bearer-access-token"), "own", false],
  ] as const)("with %s", (_label, lists, deviceKey, expected) => {
    expect(canRevokeOtherClients(lists, deviceKey)).toBe(expected);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["https://app.t3.codes/settings", null],
    ["https://platform.example/clients/a/_sessions/b/settings", null],
    ["http://127.0.0.1:3774/settings", null],
    ["http://127.0.0.2:3773/settings", null],
    ["http://[::ffff:127.0.0.1]:3773/settings", null],
    ["http://0.0.0.0:3773/settings", null],
    ["http://[::]:3773/settings", null],
    ["http://[::ffff:0.0.0.0]:3773/settings", null],
    ["http://t3.localhost:3773/settings/connections", null],
    ["http://t3.localhost.:3773/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("selectPairingShareOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectPairingShareOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

describe("connectedPairingEndpoints", () => {
  const environmentId = EnvironmentId.make("env");
  const bearer = (httpBaseUrl: string, learned = false) =>
    ({
      target: new BearerConnectionTarget({
        environmentId,
        label: "Host",
        connectionId: `bearer:${httpBaseUrl}`,
      }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId: `bearer:${httpBaseUrl}`,
          environmentId,
          label: "Host",
          httpBaseUrl,
          wsBaseUrl: httpBaseUrl.replace("http", "ws"),
          ...(learned ? { learned: true } : {}),
        }),
      ),
    }) satisfies ConnectionRoute;
  const relayTarget = new RelayConnectionTarget({ environmentId, label: "Host" });
  const share = (input: Parameters<typeof connectedPairingEndpoints>[0]) =>
    pairingShareOptions({
      endpoints: connectedPairingEndpoints(input),
      credential: "CODE",
      hostedAppUrl: "https://app.t3.codes",
    }).map(({ url }) => url);

  it("pairs directly over HTTPS when there is no configured hosted app", () => {
    const saved = bearer("https://host.example/");
    const endpoints = connectedPairingEndpoints({
      entry: { ...saved, enabled: true },
      directEndpoints: undefined,
      prepared: { target: saved.target, httpBaseUrl: "https://host.example/" },
      connectHttpBaseUrl: undefined,
    });
    expect(
      pairingShareOptions({ endpoints, credential: "CODE", hostedAppUrl: null }).map(
        ({ url }) => url,
      ),
    ).toEqual(["https://host.example/pair#token=CODE"]);
  });

  it("offers the address in use first, then each other address once", () => {
    const saved = bearer("http://192.168.1.5:3773/");
    expect(
      share({
        entry: {
          ...saved,
          enabled: true,
          alternateRoutes: [bearer("http://10.9.9.9:3773/", true)],
        },
        directEndpoints: [
          { kind: "lan", httpBaseUrl: "http://192.168.1.5:3773/" },
          { kind: "tailnet", httpBaseUrl: "http://100.80.1.2:3773/" },
        ],
        prepared: { target: relayTarget, httpBaseUrl: "https://host.t3.example/" },
        connectHttpBaseUrl: "https://host.t3.example/",
      }),
    ).toEqual([
      "https://host.t3.example/pair#token=CODE",
      "http://192.168.1.5:3773/pair#token=CODE",
      "http://100.80.1.2:3773/pair#token=CODE",
    ]);
  });

  it("never turns a Convene session or upstream endpoint into a pairing origin", () => {
    const session = "https://platform.example/clients/runner/_sessions/session/";
    const saved = bearer(session);
    expect(
      share({
        entry: { ...saved, enabled: true },
        prepared: { target: saved.target, httpBaseUrl: session },
        directEndpoints: [],
        connectHttpBaseUrl: "https://relay.t3.codes/",
      }),
    ).toEqual([]);
  });

  it("never publishes a webhook URL at a temporary local Convene proxy", () => {
    const httpBaseUrl = "http://127.0.0.1:45678/";
    const route = bearer(httpBaseUrl);
    const prepared = { target: route.target, httpBaseUrl };
    const hook = { path: "/api/hooks/task/fixture", url: null, hasSecret: false };
    const direct = { ...route, enabled: true };
    const convene = {
      ...direct,
      profile: Option.map(
        direct.profile,
        (profile) => new BearerConnectionProfile({ ...profile, authorization: "convene" }),
      ),
    };
    expect(webhookAddress(hook, prepared, convene)).toMatchObject({
      address: hook.path,
      copyable: false,
    });
    expect(webhookAddress(hook, prepared, direct)).toMatchObject({
      address: "http://127.0.0.1:45678/api/hooks/task/fixture",
      copyable: true,
    });
  });

  it("keeps the configured reverse proxy prefix in a webhook address", () => {
    const httpBaseUrl = "https://host.example/c3/";
    const route = bearer(httpBaseUrl);
    const hook = { path: "/api/hooks/task/fixture", url: null, hasSecret: false };
    expect(
      webhookAddress(hook, { target: route.target, httpBaseUrl }, { ...route, enabled: true }),
    ).toMatchObject({
      address: "https://host.example/c3/api/hooks/task/fixture",
      copyable: true,
    });
  });

  it("offers nothing when the environment is only known by a loopback address", () => {
    const saved = bearer("http://127.0.0.1:3773/");
    expect(
      share({
        entry: { ...saved, enabled: true },
        directEndpoints: undefined,
        prepared: { target: saved.target, httpBaseUrl: "http://127.0.0.1:3773/" },
        connectHttpBaseUrl: undefined,
      }),
    ).toEqual([]);
  });
});
