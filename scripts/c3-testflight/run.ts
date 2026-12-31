#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Host from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { inspectBundles } from "../c3-ios/archive.ts";
import release from "../../apps/mobile/convene-version.json" with { type: "json" };

class FlightError extends Schema.TaggedError<FlightError>()("FlightError", {
  message: Schema.String,
}) {}
const fail = (message: string) => new FlightError({ message });
type Word = string | Redacted.Redacted<string>;
type Invocation = { command: string; args: Word[]; env: NodeJS.ProcessEnv; cwd?: string };

const execute = Effect.fn("testflight.execute")(function* ({
  command,
  args,
  env,
  cwd,
}: Invocation) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const packaging = args[0] === "scripts/c3-ios/package.ts";
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      env,
      ...(cwd ? { cwd } : {}),
      stdout: "pipe",
      stderr: packaging ? "pipe" : "ignore",
    }),
  );
  const [output, errors] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      packaging ? Stream.mkString(Stream.decodeText(child.stderr)) : Effect.succeed(""),
    ],
    { concurrency: 2 },
  );
  if ((yield* child.exitCode) !== 0) {
    if (packaging) {
      const diagnostic = (output + "\n" + errors)
        .split("\n")
        .filter((line) =>
          /error: |IosError: |ARCHIVE FAILED|EXPORT FAILED|^C3 stage:|^.*?: errSec|code object is not signed|invalid signature|sealed resource|resource envelope|In subcomponent:|bundle format|not signed at all|unrecognized option|invalid option|CSSMERR_|not valid for use|a sealed resource|resource fork|No such file or directory/i.test(
            line,
          ),
        )
        .filter((line) => !/password|secret|token|base64|private.key|BEGIN .*KEY/i.test(line))
        .slice(-12)
        .map((line) =>
          line
            .replace(/"?(Apple Distribution|iPhone Distribution):.*/g, "distribution identity")
            .replace(/[a-zA-Z0-9+/=]{32,}/g, "[redacted]")
            .slice(0, 320),
        );
      return yield* fail("iOS package failed\n" + diagnostic.join("\n"));
    }
    return yield* fail(command + " failed");
  }
  return output;
}, Effect.scoped);

const decodeBytes = Schema.decodeResult(Schema.Uint8ArrayFromBase64);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const perform = Effect.fn("testflight.perform")(function* (
  { action, confirm, distribution }: { action: string; confirm: string; distribution: string },
  invoke: typeof execute = execute,
  inspect: typeof inspectBundles = inspectBundles,
) {
  const env = yield* Host.Environment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ipa = env.C3_IPA_PATH;
  if (
    confirm !== action + " " + distribution + " " + release.version + "(" + release.build + ")" ||
    !["internal", "release"].includes(distribution) ||
    !["sign", "upload"].includes(action)
  )
    return yield* fail("Confirm the exact action, distribution and mobile build.");
  if ((yield* Host.Platform) !== "darwin" || !ipa || !path.isAbsolute(ipa) || !ipa.endsWith(".ipa"))
    return yield* fail("Requires macOS and an absolute C3_IPA_PATH ending in .ipa");
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("C3_")));
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "c3-flight-" });
  const decode = Effect.fn("testflight.decode")(function* (name: string) {
    const result = decodeBytes((env[name] ?? "").replace(/\s/g, ""));
    if (Result.isFailure(result) || !result.success.length)
      return yield* fail("Missing or invalid " + name);
    return result.success;
  });
  if (action === "upload") {
    const id = env.C3_ASC_KEY_ID;
    const issuer = env.C3_ASC_ISSUER_ID;
    if (
      !id ||
      !/^[A-Z0-9]{10}$/.test(id) ||
      !issuer ||
      !uuid.test(issuer) ||
      !(yield* fs.exists(ipa))
    )
      return yield* fail("Missing IPA or invalid App Store Connect key ID or issuer.");
    const keyData = yield* decode("C3_ASC_KEY_BASE64");
    // A local upload may run separately from signing and point at a different IPA.
    yield* invoke({
      command: "ditto",
      args: ["-x", "-k", ipa, path.join(temp, "ipa")],
      env: clean,
    });
    for (const { file } of yield* inspect(path.join(temp, "ipa", "Payload"))) {
      yield* invoke({
        command: "codesign",
        args: ["--verify", "--deep", "--strict", file],
        env: clean,
      });
    }
    const keys = path.join(temp, "private_keys");
    yield* fs.makeDirectory(keys, { mode: 0o700 });
    yield* fs.writeFile(path.join(keys, "AuthKey_" + id + ".p8"), keyData, { mode: 0o600 });
    yield* invoke({
      command: "xcrun",
      args: [
        "altool",
        "--upload-app",
        "--type",
        "ios",
        "--file",
        ipa,
        "--apiKey",
        Redacted.make(id),
        "--apiIssuer",
        Redacted.make(issuer),
      ],
      cwd: temp,
      env: { ...clean, API_PRIVATE_KEYS_DIR: keys },
    });
    return;
  }
  const team = env.C3_TEAM_ID;
  const pass = env.C3_P12_PASSWORD;
  if (!team || !/^[A-Z0-9]{10}$/.test(team) || !pass || (yield* fs.exists(ipa)))
    return yield* fail("Check C3_TEAM_ID, C3_P12_PASSWORD and unused IPA destination.");
  const security = (...args: Word[]) => invoke({ command: "security", args, env: clean });
  const p12 = path.join(temp, "distribution.p12");
  yield* fs.writeFile(p12, yield* decode("C3_P12_BASE64"), { mode: 0o600 });
  const profiles = path.join(
    yield* Host.HomeDirectory,
    "Library/Developer/Xcode/UserData/Provisioning Profiles",
  );
  const install = Effect.fn("testflight.install")(function* (name: string) {
    const data = yield* decode(name);
    const input = path.join(temp, name + ".mobileprovision");
    const plist = input + ".plist";
    yield* fs.writeFile(input, data, { mode: 0o600 });
    yield* security("cms", "-D", "-i", input, "-o", plist);
    const id = (yield* invoke({
      command: "plutil",
      args: ["-extract", "UUID", "raw", plist],
      env: clean,
    })).trim();
    if (!uuid.test(id)) return yield* fail("Invalid profile UUID");
    const destination = path.join(profiles, id + ".mobileprovision");
    yield* fs.makeDirectory(profiles, { recursive: true });
    yield* Effect.acquireRelease(fs.writeFile(destination, data, { flag: "wx", mode: 0o600 }), () =>
      fs.remove(destination, { force: true }).pipe(Effect.orDie),
    );
    return id;
  });
  const app = yield* install("C3_APP_PROFILE_BASE64");
  const share = yield* install("C3_SHARE_PROFILE_BASE64");
  const previous = (yield* security("list-keychains", "-d", "user"))
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  if (!previous.length) return yield* fail("No user keychain search list to restore.");
  const keychain = path.join(temp, "c3.keychain-db");
  const password = Redacted.make(yield* (yield* SecureRandom.SecureRandom).uuidV4());
  yield* Effect.acquireRelease(security("create-keychain", "-p", password, keychain), () =>
    security("delete-keychain", keychain).pipe(Effect.orDie),
  );
  yield* Effect.addFinalizer(() =>
    security("list-keychains", "-d", "user", "-s", ...previous).pipe(Effect.orDie),
  );
  yield* security("list-keychains", "-d", "user", "-s", keychain, ...previous);
  yield* security("set-keychain-settings", "-lut", "7200", keychain);
  yield* security("unlock-keychain", "-p", password, keychain);
  yield* security(
    "import",
    p12,
    "-k",
    keychain,
    "-P",
    Redacted.make(pass),
    "-T",
    "/usr/bin/codesign",
  );
  yield* security(
    "set-key-partition-list",
    "-S",
    "apple-tool:,apple:,codesign:",
    "-s",
    "-k",
    password,
    keychain,
  );
  const identities = yield* security("find-identity", "-v", "-p", "codesigning", keychain);
  const ids = [...identities.matchAll(/\b([A-F0-9]{40}) "Apple Distribution: /g)];
  const sha = ids[0]?.[1];
  if (ids.length !== 1 || !sha) return yield* fail("Expected one Apple Distribution identity.");
  yield* invoke({
    command: yield* Host.ExecutablePath,
    args: ["scripts/c3-ios/package.ts"],
    env: {
      ...clean,
      APP_VARIANT: "convene",
      C3_MOBILE_REVISION: env.C3_MOBILE_REVISION,
      C3_DISTRIBUTION: distribution,
      C3_IPA_PATH: ipa,
      C3_TEAM_ID: team,
      C3_APP_PROFILE_UUID: app,
      C3_SHARE_PROFILE_UUID: share,
      C3_KEYCHAIN_PATH: keychain,
      C3_SIGNING_SHA1: sha,
    },
  });
}, Effect.scoped);

if (import.meta.main) {
  Command.run(
    Command.make(
      "c3-testflight",
      {
        action: Flag.Literals("action", ["sign", "upload"]).pipe(Flag.withDefault("sign")),
        distribution: Flag.Literals("distribution", ["internal", "release"]),
        confirm: Flag.String("confirm"),
      },
      (options) => perform(options),
    ),
    { version: "1.0.0" },
  ).pipe(
    Effect.provide(Layer.merge(SecureRandom.layerWebCrypto, NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
