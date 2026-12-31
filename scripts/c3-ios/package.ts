#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import Plist from "plist";
import { absolute, app, share, archive, IosError, one, run } from "./archive.ts";
import { checkProfile, signing, verifyIpa } from "./verify.ts";

export const exportOptions = Config.schema(
  Schema.Literals(["internal", "release"]),
  "C3_DISTRIBUTION",
).pipe(
  Effect.map((distribution) => ({
    method: "app-store-connect",
    testFlightInternalTestingOnly: distribution === "internal",
    destination: "export",
    manageAppVersionAndBuildNumber: false,
  })),
);

export const packageIpa = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const distribution = yield* exportOptions;
  const ipa = yield* absolute("C3_IPA_PATH", ".ipa");
  const keychain = yield* absolute("C3_KEYCHAIN_PATH", "");
  const config = yield* signing;
  const home = yield* Config.NonEmptyString("HOME");
  if (yield* fs.exists(ipa)) return yield* new IosError({ message: "IPA output already exists" });
  const profiles = { [app]: config.main, [share]: config.extension };
  for (const [id, uuid] of Object.entries(profiles)) {
    yield* checkProfile(
      path.join(
        home,
        "Library/Developer/Xcode/UserData/Provisioning Profiles",
        uuid + ".mobileprovision",
      ),
      id,
    );
  }
  const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "c3-export-" });
  const bundle = tmp + "/C3.xcarchive";
  // Expand per bundle so the host, extension and Pods do not inherit one profile.
  yield* Console.log("C3 stage: archive");
  yield* archive(bundle, [
    "-quiet",
    "CODE_SIGN_STYLE=Manual",
    "DEVELOPMENT_TEAM=" + config.team,
    "CODE_SIGN_IDENTITY=" + config.certificate,
    'OTHER_CODE_SIGN_FLAGS=$(inherited) --keychain "' + keychain + '"',
    ...Object.entries(profiles).map(
      ([id, uuid]) => "C3_PROFILE_" + id.replaceAll(".", "_") + "=" + uuid,
    ),
    "PROVISIONING_PROFILE_SPECIFIER=$(C3_PROFILE_$(PRODUCT_BUNDLE_IDENTIFIER:c99extidentifier))",
  ]);
  const options = tmp + "/ExportOptions.plist";
  yield* fs.writeFileString(
    options,
    Plist.build({
      ...distribution,
      signingStyle: "manual",
      teamID: config.team,
      signingCertificate: config.certificate,
      provisioningProfiles: profiles,
    }),
  );
  const output = tmp + "/export";
  yield* Console.log("C3 stage: export");
  yield* run("xcodebuild", [
    "-exportArchive",
    "-archivePath",
    bundle,
    "-exportOptionsPlist",
    options,
    "-exportPath",
    output,
  ]);
  const file = yield* one(output, ".ipa");
  yield* Console.log("C3 stage: verify IPA");
  yield* verifyIpa(file);
  yield* fs.makeDirectory(path.dirname(ipa), { recursive: true });
  yield* fs.copyFile(file, ipa);
}).pipe(Effect.scoped);
if (import.meta.main) {
  Command.run(
    Command.make("package", {}, () => packageIpa),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
