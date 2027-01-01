import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  APPIMAGE_DELTA_FORMAT,
  generateAppImageDelta,
  generateAppImageDeltas,
  sha256File,
} from "./build-appimage-delta.mjs";

NodeTest.test(
  "generates and roundtrip-verifies a smaller zstd AppImage static delta",
  async (t) => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-delta-build-"));
    t.after(() => NodeFSP.rm(dir, { recursive: true, force: true }));

    // Deterministic pseudo-random shared payload (256 KiB) with a small 2 KiB change.
    const shared = NodeCrypto.createHash("sha512").update("seed").digest();
    const baseBuf = Buffer.alloc(256 * 1024);
    for (let i = 0; i < baseBuf.length; i += shared.length) {
      const block = NodeCrypto.createHash("sha512").update(`chunk-${i}`).digest();
      block.copy(baseBuf, i, 0, Math.min(block.length, baseBuf.length - i));
    }
    const targetBuf = Buffer.from(baseBuf);
    Buffer.from("new-release-payload-0.1.18-3".repeat(40)).copy(targetBuf, 4096);

    const baselinePath = NodePath.join(dir, "C3-Code-0.1.18-2-x86_64.AppImage");
    const targetPath = NodePath.join(dir, "C3-Code-0.1.18-3-x86_64.AppImage");
    const outDir = NodePath.join(dir, "out");
    await NodeFSP.writeFile(baselinePath, baseBuf);
    await NodeFSP.writeFile(targetPath, targetBuf);

    const delta = await generateAppImageDelta({
      targetPath,
      baselinePath,
      outputDir: outDir,
      fromVersion: "0.1.18-2",
      fromBuildId: "convene-old-1",
      versionKeyPrefix: "versions/0.1.18-3/convene-new-1/linux-x64",
    });
    NodeAssert.ok(delta);
    NodeAssert.equal(delta.format, APPIMAGE_DELTA_FORMAT);
    NodeAssert.equal(delta.from_sha256, await sha256File(baselinePath));
    NodeAssert.equal(delta.target_sha256, await sha256File(targetPath));
    NodeAssert.equal(delta.from_version, "0.1.18-2");
    NodeAssert.equal(delta.from_build_id, "convene-old-1");
    NodeAssert.ok(delta.size < targetBuf.length / 10, `expected small delta, got ${delta.size}`);
    NodeAssert.equal(delta.sha256, await sha256File(delta.path));
    NodeAssert.equal(delta.version_key, `versions/0.1.18-3/convene-new-1/linux-x64/${delta.name}`);
  },
);

NodeTest.test(
  "skips identical baselines and drops deltas that are not smaller than full",
  async (t) => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-delta-skip-"));
    t.after(() => NodeFSP.rm(dir, { recursive: true, force: true }));

    const a = NodePath.join(dir, "old.AppImage");
    const b = NodePath.join(dir, "new.AppImage");
    const outDir = NodePath.join(dir, "out");
    await NodeFSP.writeFile(a, NodeCrypto.randomBytes(64));
    await NodeFSP.writeFile(b, NodeCrypto.randomBytes(64));

    NodeAssert.equal(
      await generateAppImageDelta({ targetPath: a, baselinePath: a, outputDir: outDir }),
      null,
    );
    // Two tiny unrelated random buffers produce a zstd frame >= 64 bytes, so delta is omitted.
    const omitted = await generateAppImageDelta({
      targetPath: b,
      baselinePath: a,
      outputDir: outDir,
    });
    NodeAssert.equal(omitted, null);
    const files = await NodeFSP.readdir(outDir);
    NodeAssert.deepEqual(files, []);

    // Deduplicates identical baselines in batch mode.
    const dupCopy = NodePath.join(dir, "dup.AppImage");
    await NodeFSP.copyFile(a, dupCopy);
    NodeAssert.deepEqual(
      await generateAppImageDeltas({ targetPath: b, baselines: [a, dupCopy], outputDir: outDir }),
      [],
    );
  },
);
