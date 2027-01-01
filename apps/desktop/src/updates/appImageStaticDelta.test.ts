// oxlint-disable effecttsgo/node-builtin-import -- Test creates isolated temp AppImage fixtures and runs real zstd over loopback HTTP.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import {
  replaceAppImageAtomically,
  sha256File,
  stageAppImageUpdate,
  type AppImageUpdateTarget,
} from "./appImageStaticDelta.ts";

function buildDeterministicPayload(seed: string, sizeBytes: number): Buffer {
  const out = Buffer.alloc(sizeBytes);
  for (let offset = 0; offset < sizeBytes; offset += 64) {
    NodeCrypto.createHash("sha512")
      .update(`${seed}:${offset}`)
      .digest()
      .copy(out, offset, 0, Math.min(64, sizeBytes - offset));
  }
  return out;
}

function makeZstdPatch(baselinePath: string, targetPath: string, patchPath: string): void {
  const res = NodeChildProcess.spawnSync(
    "zstd",
    ["-q", "-3", "-T1", `--patch-from=${baselinePath}`, targetPath, "-o", patchPath],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`zstd encode failed: ${res.stderr}`);
  }
}

async function startFixtureServer(routes: Record<string, (res: NodeHttp.ServerResponse) => void>) {
  const hits: Array<string> = [];
  const server = NodeHttp.createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    const handler = routes[path];
    if (!handler) {
      res.writeHead(404);
      res.end();
      return;
    }
    handler(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

it.live(
  "reconstructs an AppImage byte-for-byte from a static zstd delta and atomically replaces the installed file",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-delta-ok-"))),
          (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
        );
        const baselineBuf = buildDeterministicPayload("appimage-v1", 256 * 1024);
        const targetBuf = Buffer.from(baselineBuf);
        Buffer.from("C3-Code-0.1.18-3-payload".repeat(40)).copy(targetBuf, 8192);

        const installedPath = NodePath.join(dir, "C3-Code.AppImage");
        const targetPath = NodePath.join(dir, "target.AppImage");
        const patchPath = NodePath.join(dir, "delta.zst");
        const stagingDir = NodePath.join(dir, "staging");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(installedPath, baselineBuf);
          await NodeFSP.writeFile(targetPath, targetBuf);
          makeZstdPatch(installedPath, targetPath, patchPath);
        });

        const patchBuf = yield* Effect.promise(() => NodeFSP.readFile(patchPath));
        const baselineSha = yield* Effect.promise(() => sha256File(installedPath));
        const targetSha = yield* Effect.promise(() => sha256File(targetPath));
        const patchSha = yield* Effect.promise(() => sha256File(patchPath));
        assert.isBelow(patchBuf.length, targetBuf.length / 10);

        const server = yield* Effect.acquireRelease(
          Effect.promise(() =>
            startFixtureServer({
              "/delta.zst": (res) => {
                res.writeHead(200, { "Content-Length": String(patchBuf.length) });
                res.end(patchBuf);
              },
              "/full.AppImage": (res) => {
                res.writeHead(200, { "Content-Length": String(targetBuf.length) });
                res.end(targetBuf);
              },
            }),
          ),
          (srv) => Effect.promise(() => srv.close()),
        );

        const clientContext = yield* Layer.build(FetchHttpClient.layer);
        const http = Context.get(clientContext, HttpClient.HttpClient);
        const target: AppImageUpdateTarget = {
          downloadUrl: `${server.origin}/full.AppImage`,
          size: targetBuf.length,
          sha256: targetSha,
          deltas: [
            {
              format: "zstd-patch",
              fromSha256: baselineSha,
              downloadUrl: `${server.origin}/delta.zst`,
              size: patchBuf.length,
              sha256: patchSha,
            },
          ],
        };

        const staged = yield* stageAppImageUpdate({
          http,
          baselinePath: installedPath,
          stagingDir,
          target,
        });
        assert.equal(staged.route, "delta");
        assert.isNull(staged.fallbackReason);
        assert.equal(staged.downloadedBytes, patchBuf.length);
        assert.equal(staged.sha256, targetSha);
        assert.deepEqual(server.hits, ["/delta.zst"]);
        // Transient patch file must be cleaned up immediately after decode.
        assert.deepEqual(yield* Effect.promise(() => NodeFSP.readdir(stagingDir)), [
          "candidate.AppImage.part",
        ]);

        yield* replaceAppImageAtomically({
          candidatePath: staged.candidatePath,
          targetAppImagePath: installedPath,
          expectedSize: staged.size,
          expectedSha256: staged.sha256,
        });
        assert.equal(yield* Effect.promise(() => sha256File(installedPath)), targetSha);
        const mode = (yield* Effect.promise(() => NodeFSP.stat(installedPath))).mode & 0o777;
        assert.equal(mode, 0o755);
      }),
    ),
);

it.live(
  "falls back automatically to the full AppImage on missing, mismatched, or corrupted baselines and faulty deltas",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-delta-fb-"))),
          (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
        );
        const baselineBuf = buildDeterministicPayload("base-v2", 192 * 1024);
        const differentBuf = buildDeterministicPayload("older-v1", 192 * 1024);
        const corruptedBaselineBuf = Buffer.from(baselineBuf);
        corruptedBaselineBuf[1024] = (corruptedBaselineBuf[1024] ?? 0) ^ 0xff;
        const targetBuf = Buffer.from(baselineBuf);
        Buffer.from("C3-Code-0.1.18-3-target".repeat(20)).copy(targetBuf, 2048);
        const wrongTargetBuf = Buffer.from(baselineBuf);
        Buffer.from("C3-Code-WRONG-TARGET".repeat(20)).copy(wrongTargetBuf, 2048);

        const baselinePath = NodePath.join(dir, "base.AppImage");
        const differentPath = NodePath.join(dir, "different.AppImage");
        const corruptedPath = NodePath.join(dir, "corrupted.AppImage");
        const targetPath = NodePath.join(dir, "target.AppImage");
        const wrongTargetPath = NodePath.join(dir, "wrong-target.AppImage");
        const validPatchPath = NodePath.join(dir, "valid.zst");
        const wrongTargetPatchPath = NodePath.join(dir, "wrong-target.zst");
        const stagingDir = NodePath.join(dir, "staging");

        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(baselinePath, baselineBuf);
          await NodeFSP.writeFile(differentPath, differentBuf);
          await NodeFSP.writeFile(corruptedPath, corruptedBaselineBuf);
          await NodeFSP.writeFile(targetPath, targetBuf);
          await NodeFSP.writeFile(wrongTargetPath, wrongTargetBuf);
          makeZstdPatch(baselinePath, targetPath, validPatchPath);
          makeZstdPatch(baselinePath, wrongTargetPath, wrongTargetPatchPath);
        });

        const validPatchBuf = yield* Effect.promise(() => NodeFSP.readFile(validPatchPath));
        const corruptPatchBuf = Buffer.from(validPatchBuf);
        const corruptIndex = Math.floor(corruptPatchBuf.length / 2);
        corruptPatchBuf[corruptIndex] = (corruptPatchBuf[corruptIndex] ?? 0) ^ 0x01;
        const wrongTargetPatchBuf = yield* Effect.promise(() =>
          NodeFSP.readFile(wrongTargetPatchPath),
        );

        const baselineSha = yield* Effect.promise(() => sha256File(baselinePath));
        const targetSha = yield* Effect.promise(() => sha256File(targetPath));
        const validPatchSha = yield* Effect.promise(() => sha256File(validPatchPath));
        const wrongTargetPatchSha = yield* Effect.promise(() => sha256File(wrongTargetPatchPath));

        const server = yield* Effect.acquireRelease(
          Effect.promise(() =>
            startFixtureServer({
              "/full.AppImage": (res) => {
                res.writeHead(200, { "Content-Length": String(targetBuf.length) });
                res.end(targetBuf);
              },
              "/valid.zst": (res) => {
                res.writeHead(200, { "Content-Length": String(validPatchBuf.length) });
                res.end(validPatchBuf);
              },
              "/corrupt.zst": (res) => {
                res.writeHead(200, { "Content-Length": String(corruptPatchBuf.length) });
                res.end(corruptPatchBuf);
              },
              "/truncated.zst": (res) => {
                res.writeHead(200, { "Content-Length": String(validPatchBuf.length) });
                res.write(validPatchBuf.subarray(0, Math.floor(validPatchBuf.length / 2)));
                res.destroy();
              },
              "/wrong-target.zst": (res) => {
                res.writeHead(200, { "Content-Length": String(wrongTargetPatchBuf.length) });
                res.end(wrongTargetPatchBuf);
              },
            }),
          ),
          (srv) => Effect.promise(() => srv.close()),
        );

        const clientContext = yield* Layer.build(FetchHttpClient.layer);
        const http = Context.get(clientContext, HttpClient.HttpClient);

        const makeTarget = (
          deltaUrl: string,
          deltaSize: number,
          deltaSha: string,
        ): AppImageUpdateTarget => ({
          downloadUrl: `${server.origin}/full.AppImage`,
          size: targetBuf.length,
          sha256: targetSha,
          deltas: [
            {
              format: "zstd-patch",
              fromSha256: baselineSha,
              downloadUrl: `${server.origin}${deltaUrl}`,
              size: deltaSize,
              sha256: deltaSha,
            },
          ],
        });

        const scenarios = [
          {
            name: "missing baseline",
            baselinePath: NodePath.join(dir, "does-not-exist.AppImage"),
            target: makeTarget("/valid.zst", validPatchBuf.length, validPatchSha),
            zstdBin: "zstd",
            expectedReason: "missing-baseline",
          },
          {
            name: "mismatched baseline version",
            baselinePath: differentPath,
            target: makeTarget("/valid.zst", validPatchBuf.length, validPatchSha),
            zstdBin: "zstd",
            expectedReason: "baseline-mismatch",
          },
          {
            name: "corrupted baseline bytes",
            baselinePath: corruptedPath,
            target: makeTarget("/valid.zst", validPatchBuf.length, validPatchSha),
            zstdBin: "zstd",
            expectedReason: "baseline-mismatch",
          },
          {
            name: "corrupted delta bytes",
            baselinePath,
            target: makeTarget("/corrupt.zst", validPatchBuf.length, validPatchSha),
            zstdBin: "zstd",
            expectedReason: "delta-integrity-mismatch",
          },
          {
            name: "interrupted delta stream",
            baselinePath,
            target: makeTarget("/truncated.zst", validPatchBuf.length, validPatchSha),
            zstdBin: "zstd",
            expectedReason: "delta-download-failed",
          },
          {
            name: "valid delta decoding to wrong target hash",
            baselinePath,
            target: makeTarget(
              "/wrong-target.zst",
              wrongTargetPatchBuf.length,
              wrongTargetPatchSha,
            ),
            zstdBin: "zstd",
            expectedReason: "target-integrity-mismatch",
          },
          {
            name: "missing zstd binary",
            baselinePath,
            target: makeTarget("/valid.zst", validPatchBuf.length, validPatchSha),
            zstdBin: "nonexistent-zstd-binary-for-test",
            expectedReason: "zstd-unavailable",
          },
        ] as const;

        for (const scenario of scenarios) {
          const staged = yield* stageAppImageUpdate({
            http,
            baselinePath: scenario.baselinePath,
            stagingDir,
            target: scenario.target,
            zstdBin: scenario.zstdBin,
          });
          assert.equal(staged.route, "full", scenario.name);
          assert.equal(staged.fallbackReason, scenario.expectedReason, scenario.name);
          assert.equal(
            yield* Effect.promise(() => sha256File(staged.candidatePath)),
            targetSha,
            scenario.name,
          );
          assert.deepEqual(
            yield* Effect.promise(() => NodeFSP.readdir(stagingDir)),
            ["candidate.AppImage.part"],
            scenario.name,
          );
        }
      }),
    ),
);

it.live("cleans staging artifacts and preserves the existing AppImage if full fallback fails", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-delta-fail-"))),
        (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
      );
      const baselineBuf = buildDeterministicPayload("keep-intact", 64 * 1024);
      const baselinePath = NodePath.join(dir, "C3-Code.AppImage");
      const stagingDir = NodePath.join(dir, "staging");
      yield* Effect.promise(() => NodeFSP.writeFile(baselinePath, baselineBuf));
      const baselineSha = yield* Effect.promise(() => sha256File(baselinePath));

      const server = yield* Effect.acquireRelease(
        Effect.promise(() =>
          startFixtureServer({
            "/full.AppImage": (res) => {
              res.writeHead(503);
              res.end();
            },
          }),
        ),
        (srv) => Effect.promise(() => srv.close()),
      );

      const clientContext = yield* Layer.build(FetchHttpClient.layer);
      const http = Context.get(clientContext, HttpClient.HttpClient);

      const outcome = yield* stageAppImageUpdate({
        http,
        baselinePath,
        stagingDir,
        target: {
          downloadUrl: `${server.origin}/full.AppImage`,
          size: 64 * 1024,
          sha256: "f".repeat(64),
          deltas: [],
        },
      }).pipe(Effect.result);

      assert.equal(outcome._tag, "Failure");
      assert.equal(yield* Effect.promise(() => sha256File(baselinePath)), baselineSha);
      assert.deepEqual(yield* Effect.promise(() => NodeFSP.readdir(stagingDir)), []);
    }),
  ),
);
