import { MarkedText, messageFromError, translatableMessage } from "@t3tools/client-runtime/errors";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { CONVENE_CLI_INSTALL_GUIDANCE, cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";

export interface EnvironmentReleaseCheck {
  readonly fromVersion: string;
  readonly targetVersion: string | null;
}

export class EnvironmentUpdateCheckError extends Schema.TaggedError<EnvironmentUpdateCheckError>()(
  "EnvironmentUpdateCheckError",
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const asError = (cause: unknown) =>
  new EnvironmentUpdateCheckError({
    ...(cause instanceof Error
      ? messageFromError(cause)
      : translatableMessage(msg("Could not check for updates."))),
    cause,
  });

export const environmentReleaseCheckAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.fn((fromVersion: string) =>
    Effect.tryPromise({
      try: async (signal) => {
        const capabilities = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))
          ?.environment.capabilities;
        if (capabilities?.cliArchiveReleaseLookup !== true) {
          throw new Error(CONVENE_CLI_INSTALL_GUIDANCE);
        }
        const spec = cliReleaseChannelOf(fromVersion) === "nightly" ? "nightly" : "latest";
        const release = await executeAtomQuery(
          appAtomRegistry,
          serverEnvironment.npmRelease({ environmentId, input: { spec } }),
          { reportDefect: false, reportFailure: false, signal },
        );
        if (release._tag === "Failure") throw squashAtomCommandFailure(release);
        const version = release.value?.version;
        return {
          fromVersion,
          targetVersion:
            version && compareSemverVersions(version, fromVersion) > 0 ? version : null,
        } satisfies EnvironmentReleaseCheck;
      },
      catch: asError,
    }).pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () =>
          Effect.fail(
            new EnvironmentUpdateCheckError({
              ...translatableMessage(msg("Checking for updates timed out. Try again.")),
            }),
          ),
      }),
    ),
  ).pipe(Atom.withLabel(`mobile:environment-release-check:${environmentId}`)),
);

export function releaseCheckValue(
  result: AsyncResult.AsyncResult<EnvironmentReleaseCheck, Error>,
): EnvironmentReleaseCheck | null {
  return AsyncResult.getOrElse(result, () => null);
}
