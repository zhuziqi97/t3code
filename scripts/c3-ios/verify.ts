#!/usr/bin/env node
import * as Clock from "effect/Clock";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import { absolute, app, inspectBundles, IosError, plist, run } from "./archive.ts";

export const signing = Config.all({
  team: Config.NonEmptyString("C3_TEAM_ID"),
  main: Config.NonEmptyString("C3_APP_PROFILE_UUID"),
  extension: Config.NonEmptyString("C3_SHARE_PROFILE_UUID"),
  certificate: Config.NonEmptyString("C3_SIGNING_SHA1"),
});

const groupKey = "com.apple.security.application-groups";
const teamKey = "com.apple.developer.team-identifier";
const group = "group." + app;
const rights = Schema.Struct({
  "application-identifier": Schema.String,
  [teamKey]: Schema.String,
  [groupKey]: Schema.Array(Schema.String),
  "get-task-allow": Schema.optional(Schema.Boolean),
  "aps-environment": Schema.optional(Schema.String),
  "beta-reports-active": Schema.optional(Schema.Boolean),
});
const profileSchema = Schema.Struct({
  UUID: Schema.String,
  TeamIdentifier: Schema.Array(Schema.String),
  ApplicationIdentifierPrefix: Schema.Array(Schema.String),
  Platform: Schema.Array(Schema.String),
  ExpirationDate: Schema.Date,
  ProvisionedDevices: Schema.optional(Schema.Unknown),
  ProvisionsAllDevices: Schema.optional(Schema.Boolean),
  DeveloperCertificates: Schema.Array(Schema.Uint8Array),
  Entitlements: rights,
});

const identity = (data: Uint8Array) =>
  Effect.promise(async () =>
    Buffer.from(new Uint8Array(await crypto.subtle.digest("SHA-1", new Uint8Array(data))))
      .toString("hex")
      .toUpperCase(),
  );

export const checkProfile = Effect.fn("ios.checkProfile")(function* (file: string, id: string) {
  const config = yield* signing;
  const decoded = yield* plist("security", ["cms", "-D", "-i", file]);
  const invalid = new IosError({
    message: "Invalid App Store profile or signing capabilities: " + id,
  });
  const profile = yield* Schema.decodeUnknownEffect(profileSchema)(decoded).pipe(
    Effect.mapError(() => invalid),
  );
  const expected = id === app ? config.main : config.extension;
  const prefix = profile.ApplicationIdentifierPrefix[0];
  const ent = profile.Entitlements;
  if (
    profile.UUID !== expected ||
    !profile.TeamIdentifier.includes(config.team) ||
    !profile.Platform.includes("iOS") ||
    !prefix ||
    !(profile.ExpirationDate.getTime() > (yield* Clock.currentTimeMillis)) ||
    profile.ProvisionedDevices !== undefined ||
    profile.ProvisionsAllDevices ||
    ent[teamKey] !== config.team ||
    ent["application-identifier"] !== prefix + "." + id ||
    ent["get-task-allow"] !== false ||
    ent["beta-reports-active"] !== true ||
    !ent[groupKey].includes(group) ||
    (id === app && ent["aps-environment"] !== "production") ||
    !(yield* Effect.forEach(profile.DeveloperCertificates, identity)).includes(
      config.certificate.toUpperCase(),
    )
  )
    return yield* invalid;
  return ent;
});

export const verifyIpa = Effect.fn("ios.verifyIpa")(function* (ipa: string) {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* signing;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "c3-ipa-" });
  yield* run("ditto", ["-x", "-k", ipa, dir]);
  for (const { file, id } of yield* inspectBundles(dir + "/Payload")) {
    yield* Console.log("C3 stage: verify signature " + id);
    yield* run("codesign", ["--verify", "--deep", "--strict", "--verbose=4", file]);
    const profile = yield* checkProfile(file + "/embedded.mobileprovision", id);
    const leaf = dir + "/" + id + "-cert";
    yield* Console.log("C3 stage: extract signing certificate " + id);
    yield* run("codesign", ["-d", "--extract-certificates=" + leaf, file]);
    yield* Console.log("C3 stage: read entitlements " + id);
    const raw = yield* plist("codesign", ["-d", "--entitlements", "-", "--xml", file]);
    const invalid = new IosError({ message: "Invalid exported signature: " + id });
    const ent = yield* Schema.decodeUnknownEffect(rights)(raw).pipe(Effect.mapError(() => invalid));
    if (
      (yield* identity(yield* fs.readFile(leaf + "0"))) !== config.certificate.toUpperCase() ||
      ent["application-identifier"] !== profile["application-identifier"] ||
      ent[teamKey] !== config.team ||
      ent["get-task-allow"] ||
      ent[groupKey].length !== 1 ||
      ent[groupKey][0] !== group ||
      (id === app ? ent["aps-environment"] !== "production" : ent["aps-environment"] !== undefined)
    )
      return yield* invalid;
  }
}, Effect.scoped);

if (import.meta.main) {
  Command.run(
    Command.make("verify", {}, () => Effect.flatMap(absolute("C3_IPA_PATH", ".ipa"), verifyIpa)),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
