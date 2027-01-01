import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ConvenePeerTarget, PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { EnvironmentPresentation } from "../../state/environments";
import { EnvironmentsMap } from "./EnvironmentsMap";
import { FleetDetails } from "./EnvironmentsMapDetails";
import {
  buildFleetGraph,
  type FleetEnvironmentInput,
  fleetEnvironmentNodeId,
  fleetStacks,
  isLinkEdge,
} from "@t3tools/client-runtime/environments-map";

const mocks = vi.hoisted(() => ({
  environments: [] as EnvironmentPresentation[],
  writable: new Set<EnvironmentId>(),
  lookup:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: { environmentIds: ReadonlyArray<EnvironmentId> };
      }) => ReadonlyArray<ConvenePeerTarget>
    >(),
}));

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => false,
}));
vi.mock(import("@t3tools/client-runtime/state/peerLinks"), async (original) => {
  const actual = await original();
  const [Atom, AsyncResult] = await Promise.all([
    import("effect/reactivity/Atom"),
    import("effect/reactivity/AsyncResult"),
  ]);
  const emptyLinks = Atom.make(AsyncResult.success({ links: [] }));
  const createPeerLinkEnvironmentAtoms: typeof actual.createPeerLinkEnvironmentAtoms = (
    runtime,
  ) => ({
    ...actual.createPeerLinkEnvironmentAtoms(runtime),
    list: () => emptyLinks,
    conveneTargets: (request) => Atom.make(AsyncResult.success({ targets: mocks.lookup(request) })),
  });
  return { ...actual, createPeerLinkEnvironmentAtoms };
});
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentsWithScope: () => mocks.writable,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useRelayEnvironmentDiscovery: () => ({
    environments: new Map(),
    listed: false,
    refreshing: false,
    offline: true,
    error: Option.none(),
  }),
  useEnvironments: () => ({
    isReady: true,
    environments:
      mocks.environments.length > 0 ? mocks.environments : [savedMachine("desk", "Desk")],
    presentationById: new Map(),
  }),
}));

function savedMachine(
  id: string,
  label: string,
  httpBaseUrl = "http://localhost:12345",
): EnvironmentPresentation {
  const environmentId = EnvironmentId.make(id);
  return {
    environmentId,
    label,
    displayUrl: httpBaseUrl,
    relayManaged: false,
    pinned: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label,
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws") + "/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: {
      environment: {
        platform: { machine: "laptop" },
        capabilities: { peerLinks: true, convenePeerTargetLookup: true },
      },
    } as ServerConfig,
  };
}

const linkedAt = DateTime.makeUnsafe("2026-11-19T12:00:00.000Z");
const hubLinks: ReadonlyArray<PeerLinkSummary> = Array.from({ length: 10 }, (_, index) => ({
  environmentId: EnvironmentId.make(`vm-${index + 1}`),
  label: `vm-${index + 1}`,
  urls: [],
  access: "approval-required",
  linkedAt,
  expiresAt: DateTime.makeUnsafe("2027-01-01T00:00:00.000Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
}));
const hub: FleetEnvironmentInput = {
  environmentId: EnvironmentId.make("hub"),
  label: "hub",
  machine: "server",
  phase: "connected",
  enabled: true,
  routes: [],
  activeRouteId: null,
  refusedRouteIds: [],
  offersLinks: true,
  canWriteAccess: true,
  hasLinkAddress: true,
  outgoing: { state: "loaded", links: hubLinks },
};

describe("EnvironmentsMap", () => {
  it.each([
    ["available", false, true, true],
    ["unavailable", true, true, true],
    ["denied", true, true, false],
    ["identity-mismatch", true, true, false],
    ["available", false, false, false],
  ] as const)(
    "offers Link back based on the reverse Runner lookup %s, direct address %s, and access %s",
    async (status, hasDirectAddress, canWrite, offersLinkBack) => {
      const local = savedMachine(
        `hub-${status}-${canWrite}`,
        "Hub",
        hasDirectAddress ? "https://hub.example" : undefined,
      );
      const box = savedMachine(`box-${status}-${canWrite}`, "Box");
      mocks.environments = [local, box];
      mocks.writable = new Set(
        canWrite ? [local.environmentId, box.environmentId] : [box.environmentId],
      );
      mocks.lookup.mockReset();
      mocks.lookup.mockReturnValue([{ environmentId: local.environmentId, status }]);
      const graph = buildFleetGraph({
        clientLabel: "This browser",
        environments: [
          {
            ...hub,
            environmentId: local.environmentId,
            hasLinkAddress: hasDirectAddress,
            canWriteAccess: canWrite,
            outgoing: {
              state: "loaded",
              links: [{ ...hubLinks[0]!, environmentId: box.environmentId, label: box.label }],
            },
          },
          {
            ...hub,
            environmentId: box.environmentId,
            label: box.label,
            hasLinkAddress: false,
            outgoing: { state: "loaded", links: [] },
          },
        ],
        now: linkedAt,
      });
      const edge = graph.edges.find(isLinkEdge)!;
      const onLinkBack = vi.fn();
      try {
        await using _screen = await render(
          <FleetDetails
            graph={graph}
            stacks={fleetStacks(graph, new Set())}
            environments={mocks.environments}
            connectProblem={null}
            selection={{ kind: "edge", id: edge.id }}
            found={null}
            onSelect={() => {}}
            onLinkFrom={() => {}}
            onLinkBack={onLinkBack}
            onToggleStack={() => {}}
            renderSavedEnvironment={() => null}
            renderConnectMachine={() => null}
            onAddEnvironment={() => {}}
          />,
        );
        const shortcut = page.getByRole("button", { name: "Link back…" });
        if (offersLinkBack) {
          await shortcut.click();
          expect(onLinkBack).toHaveBeenCalledExactlyOnceWith(edge);
          expect(mocks.lookup).toHaveBeenCalledWith({
            environmentId: box.environmentId,
            input: { environmentIds: [local.environmentId] },
          });
        } else {
          await expect.element(shortcut).not.toBeInTheDocument();
          expect(onLinkBack).not.toHaveBeenCalled();
        }
      } finally {
        mocks.environments = [];
        mocks.writable.clear();
      }
    },
  );

  it("shows saved machines without a Connect offline warning when Connect is unavailable", async () => {
    await using _screen = await render(
      <EnvironmentsMap
        onAddEnvironment={() => {}}
        renderSavedEnvironment={() => null}
        renderConnectMachine={() => null}
      />,
    );

    await expect.element(page.getByText("Desk", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Could not load T3 Connect environments"))
      .not.toBeInTheDocument();
  });

  it("adds a machine known only through a link as that machine, at its address", async () => {
    const vm = EnvironmentId.make("vm-1");
    const graph = buildFleetGraph({
      clientLabel: "This browser",
      environments: [
        {
          ...hub,
          outgoing: {
            state: "loaded",
            links: [{ ...hubLinks[0]!, urls: ["https://vm.example.ts.net"] }],
          },
        },
      ],
      connectMachines: [],
      now: linkedAt,
    });
    const onAddEnvironment = vi.fn();
    await using _screen = await render(
      <FleetDetails
        graph={graph}
        stacks={fleetStacks(graph, new Set())}
        environments={[]}
        connectProblem={null}
        selection={{ kind: "node", id: fleetEnvironmentNodeId(vm) }}
        found={null}
        onSelect={() => {}}
        onLinkFrom={() => {}}
        onLinkBack={() => {}}
        onToggleStack={() => {}}
        renderSavedEnvironment={() => null}
        renderConnectMachine={() => null}
        onAddEnvironment={onAddEnvironment}
      />,
    );

    await page.getByRole("button", { name: "Add environment" }).click();

    // The pairing code goes only to an address that still answers as this machine.
    expect(onAddEnvironment).toHaveBeenCalledWith({
      environmentId: vm,
      label: "vm-1",
      host: "https://vm.example.ts.net",
    });
  });
});
