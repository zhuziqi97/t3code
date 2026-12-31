#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Command from "effect/cli/Command";
import { absolute, archive } from "./archive.ts";

export const unsigned = Effect.gen(function* () {
  yield* archive(yield* absolute("C3_ARCHIVE_PATH", ".xcarchive"), ["CODE_SIGNING_ALLOWED=NO"]);
});
if (import.meta.main) {
  Command.run(
    Command.make("archive-unsigned", {}, () => unsigned),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
