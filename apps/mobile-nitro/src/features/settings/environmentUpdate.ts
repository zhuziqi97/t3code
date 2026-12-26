import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  createRuntimeCommand,
  executeAtomQuery,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CONVENE_CLI_INSTALL_GUIDANCE, cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { connectionAtomRuntime } from "../../connection/runtime.ts";

class EnvironmentUpdateCheckError extends Schema.TaggedError<EnvironmentUpdateCheckError>()(
  "EnvironmentUpdateCheckError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

const isEnvironmentUpdateCheckError = Schema.is(EnvironmentUpdateCheckError);

export const checkEnvironmentUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:settings:check-environment-update",
  concurrency: {
    mode: "singleFlight",
    key: (input: { environmentId: EnvironmentId; currentVersion: string }) => input.environmentId,
  },
  execute: ({ environmentId, currentVersion }) =>
    Effect.tryPromise({
      try: async (signal) => {
        const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
        if (config?.environment.capabilities.cliArchiveReleaseLookup !== true) {
          throw new EnvironmentUpdateCheckError({ message: CONVENE_CLI_INSTALL_GUIDANCE });
        }
        const spec = cliReleaseChannelOf(currentVersion) === "nightly" ? "nightly" : "latest";
        const result = await executeAtomQuery(
          appAtomRegistry,
          serverEnvironment.npmRelease({ environmentId, input: { spec } }),
          { reportDefect: false, reportFailure: false, signal },
        );
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        const version = result.value?.version;
        return version && compareSemverVersions(version, currentVersion) > 0 ? version : null;
      },
      catch: (cause) =>
        isEnvironmentUpdateCheckError(cause)
          ? cause
          : new EnvironmentUpdateCheckError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
    }),
});
