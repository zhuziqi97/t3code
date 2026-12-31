import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import Plist from "plist";

import release from "../../apps/mobile/convene-version.json" with { type: "json" };

export const app = "tech.ziqi.c3code.mobile";
export const share = app + ".sharing";
export class IosError extends Schema.TaggedError<IosError>()("IosError", {
  message: Schema.String,
}) {}

export const absolute = Effect.fn("ios.absolute")(function* (key: string, suffix: string) {
  const path = yield* Path.Path;
  const value = yield* Config.NonEmptyString(key);
  if (!path.isAbsolute(value) || !value.endsWith(suffix))
    return yield* new IosError({ message: "Invalid path: " + key });
  return value;
});

export const run = Effect.fn("ios.run")(function* (name: string, args: string[], capture = false) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(name, args, { stdout: capture ? "pipe" : "inherit", stderr: "inherit" }),
  );
  const output = capture ? yield* Stream.mkString(Stream.decodeText(child.stdout)) : "";
  const status = yield* child.exitCode;
  if (status !== 0) return yield* new IosError({ message: name + " failed (" + status + ")" });
  return output;
}, Effect.scoped);

export const plist = Effect.fn("ios.plist")(function* (name: string, args: string[]) {
  const xml = yield* run(name, args, true);
  return yield* Effect.try({
    try: () => Plist.parse(xml),
    catch: () => new IosError({ message: "Invalid plist from " + name }),
  });
});

export const one = Effect.fn("ios.one")(function* (dir: string, suffix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = (yield* fs.readDirectory(dir)).filter((x) => x.endsWith(suffix));
  if (entries.length !== 1 || !entries[0])
    return yield* new IosError({ message: "Expected one " + suffix + " in " + dir });
  return path.join(dir, entries[0]);
});

const decodePrivacy = Schema.decodeUnknownEffect(
  Schema.Struct({
    NSPrivacyAccessedAPITypes: Schema.Array(
      Schema.Struct({
        NSPrivacyAccessedAPIType: Schema.String,
        NSPrivacyAccessedAPITypeReasons: Schema.Array(Schema.String),
      }),
    ),
  }),
);
const version = {
  CFBundleShortVersionString: Schema.Literal(release.version),
  CFBundleVersion: Schema.Literal(String(release.build)),
  DTPlatformName: Schema.Literal("iphoneos"),
};
const decodeMain = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...version,
    CFBundleIdentifier: Schema.Literal(app),
    CFBundlePackageType: Schema.Literal("APPL"),
  }),
);
const decodeShare = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...version,
    CFBundleIdentifier: Schema.Literal(share),
    CFBundlePackageType: Schema.Literal("XPC!"),
    NSExtension: Schema.Struct({
      NSExtensionPointIdentifier: Schema.Literal("com.apple.share-services"),
    }),
  }),
);
export const inspectBundles = Effect.fn("ios.inspectBundles")(function* (dir: string) {
  const main = yield* one(dir, ".app");
  const extension = yield* one(main + "/PlugIns", ".appex");
  const bundles = [
    { id: app, file: main },
    { id: share, file: extension },
  ];
  for (const { id, file } of bundles) {
    const privacy = yield* plist("plutil", [
      "-convert",
      "xml1",
      "-o",
      "-",
      file + "/PrivacyInfo.xcprivacy",
    ]);
    const manifest = yield* decodePrivacy(privacy);
    if (
      !manifest.NSPrivacyAccessedAPITypes.some(
        (entry) =>
          entry.NSPrivacyAccessedAPIType === "NSPrivacyAccessedAPICategoryUserDefaults" &&
          entry.NSPrivacyAccessedAPITypeReasons.includes("1C8F.1"),
      )
    )
      return yield* new IosError({ message: "Missing App Group privacy reason 1C8F.1: " + id });
    const info = yield* plist("plutil", ["-convert", "xml1", "-o", "-", file + "/Info.plist"]);
    yield* (id === app ? decodeMain : decodeShare)(info);
  }
  return bundles;
});

export const archive = Effect.fn("ios.archive")(function* (
  destination: string,
  settings: string[],
) {
  const path = yield* Path.Path;
  const workspace = yield* one("apps/mobile/ios", ".xcworkspace");
  const scheme = path.basename(workspace, ".xcworkspace");
  yield* run("xcodebuild", [
    "-workspace",
    workspace,
    "-scheme",
    scheme,
    "-configuration",
    "Release",
    "-destination",
    "generic/platform=iOS",
    "-archivePath",
    destination,
    ...settings,
    "archive",
  ]);
  yield* inspectBundles(destination + "/Products/Applications");
});
