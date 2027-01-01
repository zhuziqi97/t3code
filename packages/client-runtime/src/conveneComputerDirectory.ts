import { ConveneIceServers } from "@t3tools/contracts/convene";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Runner = Schema.Struct({
  runner_id: Schema.String.check(Schema.isUUID()),
  name: Schema.String,
  online: Schema.Boolean,
  connection_id: Schema.NullOr(Schema.String.check(Schema.isUUID())),
  client_version: Schema.NullOr(Schema.String),
  last_seen_at: Schema.NullOr(Schema.String),
  transport: Schema.NullOr(Schema.Literals(["PLATFORM", "CLOUD"])),
  ice_servers: Schema.optionalKey(ConveneIceServers),
  capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const decodeConveneRunners = Schema.decodeUnknownSync(Schema.Array(Runner));
export type ConveneRunner = typeof Runner.Type;

export const isCloudOpenNotStarted = Schema.is(
  Schema.Struct({
    success: Schema.Literal(false),
    error: Schema.Struct({
      code: Schema.Literal("RELAY_DIRECT_UNAVAILABLE"),
      detail: Schema.Struct({ attempt_state: Schema.Literal("not_started") }),
    }),
  }),
);

const canRetryCloudOpen = Schema.is(
  Schema.Struct({ status: Schema.Literal(503), cloudOpenNotStarted: Schema.Literal(true) }),
);

// Only the platform can confirm cleanup before issuing a handoff. Activation is single-use.
export async function openConveneCloud<T>(
  open: () => Promise<T>,
  current: () => boolean,
  signal?: AbortSignal,
) {
  if (signal?.aborted || !current()) throw new Error("Connection cancelled");
  try {
    return await open();
  } catch (error) {
    if (!canRetryCloudOpen(error) || !current()) throw error;
    // The Runner waits three seconds before its first handoff retry. Leave time for READY.
    await Effect.runPromise(Effect.sleep("5 seconds"), { signal }).catch(() => {
      throw error;
    });
    if (signal?.aborted || !current()) throw error;
    return open();
  }
}

export type ConveneRunnerPreference = {
  readonly environmentId?: EnvironmentId;
  readonly pinned?: boolean;
  readonly disabled?: boolean;
};

export function conveneComputerDirectory<
  T extends { readonly environmentId: EnvironmentId; readonly isPinned: boolean },
>(input: {
  readonly runners: ReadonlyArray<ConveneRunner>;
  readonly verifiedConnections: ReadonlyMap<string, { readonly environmentId: EnvironmentId }>;
  readonly preferences: Readonly<Record<string, ConveneRunnerPreference>> | undefined;
  readonly savedEnvironments: ReadonlyArray<T>;
}) {
  const savedById = new Map(input.savedEnvironments.map((entry) => [entry.environmentId, entry]));
  const matched = new Set<EnvironmentId>();
  const accountComputers = input.runners.map((runner) => {
    const preference = input.preferences?.[runner.runner_id];
    // The persisted ID is the last verified binding for this account and runner.
    const environmentId =
      input.verifiedConnections.get(runner.runner_id)?.environmentId ?? preference?.environmentId;
    const saved = environmentId === undefined ? undefined : savedById.get(environmentId);
    if (saved) matched.add(saved.environmentId);
    return {
      runner,
      environmentId,
      savedEnvironmentId: saved?.environmentId,
      pinned: saved?.isPinned ?? preference?.pinned ?? false,
      enabled: !preference?.disabled,
    };
  });
  accountComputers.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      Number(b.runner.online) - Number(a.runner.online) ||
      a.runner.name.localeCompare(b.runner.name),
  );
  return {
    accountComputers,
    standaloneEnvironments: input.savedEnvironments.filter(
      ({ environmentId }) => !matched.has(environmentId),
    ),
  };
}
