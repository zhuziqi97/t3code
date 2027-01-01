import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeTest from "node:test";
import { prepareConveneRelease } from "./prepare-convene-release.mjs";

async function fixture(t) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "convene-release-"));
  t.after(() => NodeFSP.rm(root, { recursive: true, force: true }));
  const artifacts = NodePath.join(root, "actions");
  const output = NodePath.join(root, "published");
  const version = "0.0.45-convene.23";
  const files = [
    ["desktop-linux-x64", `C3-Code-${version}-amd64.deb`],
    ["desktop-linux-x64", `C3-Code-${version}-x86_64.AppImage`],
    ["desktop-win-x64", `C3-Code-${version}-x64.exe`],
    ["desktop-mac-arm64", `C3-Code-${version}-arm64.dmg`],
  ];
  for (const [artifact, name] of files) {
    await NodeFSP.mkdir(NodePath.join(artifacts, artifact), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(artifacts, artifact, name), name);
  }
  const build = {
    build_id: "convene-123-1",
    version,
    source_commit: "accepted-commit",
    github_run_id: "123",
  };
  for (const directory of ["convene-web", ...new Set(files.map(([dir]) => dir))]) {
    await NodeFSP.mkdir(NodePath.join(artifacts, directory), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(artifacts, directory, "convene-build.json"),
      JSON.stringify(build),
    );
  }
  return { artifacts, output, version, commit: "accepted-commit", runId: "123", files };
}

NodeTest.test(
  "collects four packages with metadata usable by the platform publisher",
  async (t) => {
    const input = await fixture(t);
    await NodeFSP.writeFile(
      NodePath.join(input.artifacts, "desktop-mac-arm64", "unused-updater.zip"),
      "ignored",
    );
    await prepareConveneRelease(input);
    const linux = JSON.parse(
      await NodeFSP.readFile(NodePath.join(input.output, "linux-x64", "build-info.json"), "utf8"),
    );
    NodeAssert.equal(linux.product, "C3 Code");
    NodeAssert.equal(linux.source_commit, input.commit);
    NodeAssert.equal(linux.github_run_id, input.runId);
    NodeAssert.deepEqual(linux.integration_protocols, [{ major: 1, max_minor: 4 }]);
    NodeAssert.deepEqual(
      linux.packages.map((p) => p.format),
      ["deb", "appimage"],
    );
    const mac = JSON.parse(
      await NodeFSP.readFile(NodePath.join(input.output, "macos-arm64", "build-info.json"), "utf8"),
    );
    NodeAssert.equal(mac.packages.length, 1);
    for (const [artifact, name] of input.files) {
      const platform = artifact
        .replace("desktop-win-", "windows-")
        .replace("desktop-mac-", "macos-")
        .replace("desktop-", "");
      NodeAssert.equal(
        await NodeFSP.readFile(NodePath.join(input.output, platform, name), "utf8"),
        name,
      );
    }
  },
);

NodeTest.test("missing AppImage rejects before emitting a partial publication", async (t) => {
  const input = await fixture(t);
  await NodeFSP.unlink(NodePath.join(input.artifacts, ...input.files[1]));
  await NodeAssert.rejects(prepareConveneRelease(input), /expected one/);
  await NodeAssert.rejects(
    NodeFSP.readFile(NodePath.join(input.output, "linux-x64", "build-info.json")),
    {
      code: "ENOENT",
    },
  );
});

NodeTest.test("mixed versions cannot be labelled as one accepted candidate", async (t) => {
  const input = await fixture(t);
  await NodeAssert.rejects(
    prepareConveneRelease({ ...input, version: "0.0.45-convene.24" }),
    /Web build metadata/,
  );
});

NodeTest.test("rejects a desktop package built against a different Web", async (t) => {
  const input = await fixture(t);
  await NodeFSP.writeFile(
    NodePath.join(input.artifacts, "desktop-win-x64", "convene-build.json"),
    JSON.stringify({ build_id: "other" }),
  );
  await NodeAssert.rejects(prepareConveneRelease(input), /Web build mismatch/);
});

NodeTest.test(
  "a Linux-only publication requires both Linux packages and emits no unselected platform",
  async (t) => {
    const input = await fixture(t);
    await NodeFSP.rm(NodePath.join(input.artifacts, "desktop-win-x64"), { recursive: true });
    await NodeFSP.rm(NodePath.join(input.artifacts, "desktop-mac-arm64"), { recursive: true });
    await prepareConveneRelease({ ...input, platforms: ["linux-x64"] });
    const output = await NodeFSP.readdir(input.output);
    NodeAssert.deepEqual(output.sort(), ["linux-x64", "web"]);
    const info = JSON.parse(
      await NodeFSP.readFile(NodePath.join(input.output, "linux-x64", "build-info.json")),
    );
    NodeAssert.deepEqual(
      info.packages.map((p) => p.format),
      ["deb", "appimage"],
    );
  },
);

NodeTest.test("an empty or unknown publication selection never writes output", async (t) => {
  const input = await fixture(t);
  for (const platforms of [[], ["unknown"]]) {
    await NodeAssert.rejects(
      prepareConveneRelease({ ...input, platforms }),
      /supported publication platform/,
    );
  }
  await NodeAssert.rejects(NodeFSP.stat(input.output), { code: "ENOENT" });
});

NodeTest.test(
  "emits verified AppImage static deltas when previous AppImage baselines are provided",
  async (t) => {
    const input = await fixture(t);
    const baseBuf = Buffer.alloc(128 * 1024);
    for (let i = 0; i < baseBuf.length; i += 64) {
      NodeCrypto.createHash("sha512").update(`app-${i}`).digest().copy(baseBuf, i, 0, 64);
    }
    const nextBuf = Buffer.from(baseBuf);
    Buffer.from("updated-appimage-section").copy(nextBuf, 1024);

    const previousPath = NodePath.join(NodePath.dirname(input.output), "prev.AppImage");
    await NodeFSP.writeFile(previousPath, baseBuf);
    await NodeFSP.writeFile(NodePath.join(input.artifacts, ...input.files[1]), nextBuf);

    await prepareConveneRelease({
      ...input,
      platforms: ["linux-x64"],
      previousAppImages: [previousPath],
    });
    const info = JSON.parse(
      await NodeFSP.readFile(NodePath.join(input.output, "linux-x64", "build-info.json"), "utf8"),
    );
    const appImageEntry = info.packages.find((pkg) => pkg.format === "appimage");
    NodeAssert.equal(appImageEntry.deltas.length, 1);
    NodeAssert.equal(appImageEntry.deltas[0].format, "zstd-patch");
    NodeAssert.ok(appImageEntry.deltas[0].size < nextBuf.length);
    const emittedPatch = NodePath.join(input.output, "linux-x64", appImageEntry.deltas[0].name);
    NodeAssert.equal((await NodeFSP.stat(emittedPatch)).size, appImageEntry.deltas[0].size);
  },
);
