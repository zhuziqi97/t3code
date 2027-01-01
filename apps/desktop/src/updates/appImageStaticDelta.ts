// oxlint-disable effecttsgo/node-builtin-import -- Streams downloaded AppImage files, SHA-256 digests, and zstd patch decoding on disk.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

const DEFAULT_APPIMAGE_DELTA_MEMORY_MB = 1024;

export interface AppImageDeltaOffer {
  readonly format: "zstd-patch";
  readonly fromSha256: string;
  readonly downloadUrl: string;
  readonly size: number;
  readonly sha256: string;
}

export interface AppImageUpdateTarget {
  readonly downloadUrl: string;
  readonly size: number;
  readonly sha256: string;
  readonly deltas: ReadonlyArray<AppImageDeltaOffer>;
}

export type AppImageDeltaFallbackReason =
  | "missing-baseline"
  | "baseline-mismatch"
  | "delta-not-smaller"
  | "delta-download-failed"
  | "delta-integrity-mismatch"
  | "zstd-unavailable"
  | "delta-apply-failed"
  | "target-integrity-mismatch";

export interface StagedAppImageUpdate {
  readonly candidatePath: string;
  readonly route: "delta" | "full";
  readonly fallbackReason: AppImageDeltaFallbackReason | null;
  readonly downloadedBytes: number;
  readonly size: number;
  readonly sha256: string;
}

export class AppImageUpdateStageError extends Schema.TaggedError<AppImageUpdateStageError>()(
  "AppImageUpdateStageError",
  {
    stage: Schema.Literals(["download", "integrity", "replace"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `AppImage update ${this.stage} failed: ${this.detail}`;
  }
}

class DownloadStreamFailure {
  readonly _tag = "DownloadStreamFailure";
  readonly kind: "download" | "integrity";
  readonly detail: string;
  constructor(kind: "download" | "integrity", detail: string) {
    this.kind = kind;
    this.detail = detail;
  }
}

class PatchDecodeFailure {
  readonly _tag = "PatchDecodeFailure";
  readonly unavailable: boolean;
  readonly detail: string;
  constructor(unavailable: boolean, detail: string) {
    this.unavailable = unavailable;
    this.detail = detail;
  }
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function statRegularFile(filePath: string): Promise<NodeFS.Stats | null> {
  try {
    const info = await NodeFSP.stat(filePath);
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}

const downloadVerifiedFile = Effect.fn("appImageStaticDelta.downloadVerifiedFile")(
  function* (args: {
    readonly http: HttpClient.HttpClient;
    readonly url: string;
    readonly destination: string;
    readonly expectedSize: number;
    readonly expectedSha256: string;
    readonly onProgress?: (percent: number) => void;
  }) {
    const response = yield* args.http
      .get(args.url)
      .pipe(
        Effect.mapError(
          (cause) => new DownloadStreamFailure("download", `request failed: ${String(cause)}`),
        ),
      );
    if (response.status !== 200) {
      return yield* Effect.fail(
        new DownloadStreamFailure("download", `unexpected HTTP ${response.status}`),
      );
    }
    const declaredLength = response.headers["content-length"];
    if (declaredLength !== undefined) {
      const parsed = Number(declaredLength);
      if (!Number.isSafeInteger(parsed) || parsed !== args.expectedSize) {
        return yield* Effect.fail(
          new DownloadStreamFailure(
            "integrity",
            `declared Content-Length ${declaredLength} does not match expected ${args.expectedSize}`,
          ),
        );
      }
    }

    let received = 0;
    let lastPercent = -1;
    const hash = NodeCrypto.createHash("sha256");
    const handle = yield* Effect.tryPromise({
      try: () => NodeFSP.open(args.destination, "w", 0o600),
      catch: (cause) =>
        new DownloadStreamFailure("download", `could not open temp file: ${String(cause)}`),
    });

    const writeResult = yield* response.stream.pipe(
      Stream.mapError(
        (cause) => new DownloadStreamFailure("download", `stream interrupted: ${String(cause)}`),
      ),
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          received += chunk.byteLength;
          if (received > args.expectedSize) {
            return yield* Effect.fail(
              new DownloadStreamFailure("integrity", "download exceeded declared size"),
            );
          }
          hash.update(chunk);
          yield* Effect.tryPromise({
            try: () => handle.write(chunk),
            catch: (cause) =>
              new DownloadStreamFailure("download", `write failed: ${String(cause)}`),
          });
          if (args.onProgress) {
            const percent = Math.min(100, Math.floor((received * 100) / args.expectedSize));
            if (percent !== lastPercent) {
              lastPercent = percent;
              args.onProgress(percent);
            }
          }
        }),
      ),
      Effect.ensuring(Effect.promise(() => handle.close().catch(() => undefined))),
      Effect.onInterrupt(() =>
        Effect.promise(() => NodeFSP.rm(args.destination, { force: true }).catch(() => undefined)),
      ),
      Effect.result,
    );

    if (writeResult._tag === "Failure") {
      yield* Effect.promise(() =>
        NodeFSP.rm(args.destination, { force: true }).catch(() => undefined),
      );
      return yield* Effect.fail(writeResult.failure);
    }

    if (received !== args.expectedSize) {
      yield* Effect.promise(() =>
        NodeFSP.rm(args.destination, { force: true }).catch(() => undefined),
      );
      return yield* Effect.fail(
        new DownloadStreamFailure(
          "download",
          `download truncated at ${received} of ${args.expectedSize} bytes`,
        ),
      );
    }

    const actualSha256 = hash.digest("hex");
    if (actualSha256 !== args.expectedSha256) {
      yield* Effect.promise(() =>
        NodeFSP.rm(args.destination, { force: true }).catch(() => undefined),
      );
      return yield* Effect.fail(
        new DownloadStreamFailure("integrity", "downloaded file SHA-256 mismatch"),
      );
    }

    return received;
  },
);

function runZstdPatchDecode(args: {
  readonly zstdBin: string;
  readonly memoryMb: number;
  readonly baselinePath: string;
  readonly patchPath: string;
  readonly candidatePath: string;
}): Effect.Effect<void, PatchDecodeFailure> {
  return Effect.callback<void, PatchDecodeFailure>((resume) => {
    const child = NodeChildProcess.spawn(
      args.zstdBin,
      [
        "-q",
        "-d",
        `--memory=${args.memoryMb}MB`,
        `--patch-from=${args.baselinePath}`,
        args.patchPath,
        "-o",
        args.candidatePath,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      resume(
        Effect.fail(
          new PatchDecodeFailure(error.code === "ENOENT", error.message || String(error)),
        ),
      );
    });
    child.once("close", (code, signal) => {
      if (code === 0) {
        resume(Effect.void);
      } else {
        resume(
          Effect.fail(
            new PatchDecodeFailure(
              false,
              stderr.trim() || `zstd exited with ${signal ?? code ?? "unknown"}`,
            ),
          ),
        );
      }
    });
    return Effect.sync(() => {
      child.kill("SIGTERM");
    });
  });
}

/**
 * Stages an AppImage update in `stagingDir`, attempting a verified static zstd delta
 * against `baselinePath` and automatically cleaning up and falling back to the full
 * AppImage if the baseline is missing/mismatched/corrupted or the delta fails verification.
 */
export const stageAppImageUpdate = Effect.fn("appImageStaticDelta.stageAppImageUpdate")(
  function* (options: {
    readonly http: HttpClient.HttpClient;
    readonly baselinePath: string | null;
    readonly stagingDir: string;
    readonly target: AppImageUpdateTarget;
    readonly zstdBin?: string;
    readonly memoryMb?: number;
    readonly onProgress?: (percent: number) => void;
  }) {
    const zstdBin = options.zstdBin ?? "zstd";
    const memoryMb = options.memoryMb ?? DEFAULT_APPIMAGE_DELTA_MEMORY_MB;
    const patchPath = NodePath.join(options.stagingDir, "delta.zst.part");
    const candidatePath = NodePath.join(options.stagingDir, "candidate.AppImage.part");
    const cleanTransient = Effect.promise(async () => {
      await NodeFSP.rm(patchPath, { force: true }).catch(() => undefined);
      await NodeFSP.rm(candidatePath, { force: true }).catch(() => undefined);
    });

    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(options.stagingDir, { recursive: true }),
      catch: (cause) =>
        new AppImageUpdateStageError({
          stage: "download",
          detail: `could not prepare staging directory: ${String(cause)}`,
        }),
    });
    yield* cleanTransient;

    let fallbackReason: AppImageDeltaFallbackReason | null = null;
    let totalDownloaded = 0;

    if (options.target.deltas.length > 0) {
      const baselinePath = options.baselinePath;
      const baselineInfo = baselinePath
        ? yield* Effect.promise(() => statRegularFile(baselinePath))
        : null;
      if (!baselinePath || !baselineInfo) {
        fallbackReason = "missing-baseline";
      } else {
        const baselineSha = yield* Effect.promise(() => sha256File(baselinePath).catch(() => null));
        if (baselineSha === null) {
          fallbackReason = "missing-baseline";
        } else {
          const matched = options.target.deltas.find((delta) => delta.fromSha256 === baselineSha);
          if (!matched) {
            fallbackReason = "baseline-mismatch";
          } else if (matched.size >= options.target.size) {
            fallbackReason = "delta-not-smaller";
          } else {
            const patchDownload = yield* downloadVerifiedFile({
              http: options.http,
              url: matched.downloadUrl,
              destination: patchPath,
              expectedSize: matched.size,
              expectedSha256: matched.sha256,
              ...(options.onProgress ? { onProgress: options.onProgress } : {}),
            }).pipe(Effect.result);

            if (patchDownload._tag === "Failure") {
              fallbackReason =
                patchDownload.failure.kind === "integrity"
                  ? "delta-integrity-mismatch"
                  : "delta-download-failed";
              yield* cleanTransient;
            } else {
              totalDownloaded += patchDownload.success;
              const decoded = yield* runZstdPatchDecode({
                zstdBin,
                memoryMb,
                baselinePath,
                patchPath,
                candidatePath,
              }).pipe(
                Effect.ensuring(
                  Effect.promise(() =>
                    NodeFSP.rm(patchPath, { force: true }).catch(() => undefined),
                  ),
                ),
                Effect.result,
              );

              if (decoded._tag === "Failure") {
                fallbackReason = decoded.failure.unavailable
                  ? "zstd-unavailable"
                  : "delta-apply-failed";
                yield* cleanTransient;
              } else {
                const candidateInfo = yield* Effect.promise(() => statRegularFile(candidatePath));
                const candidateSha = candidateInfo
                  ? yield* Effect.promise(() => sha256File(candidatePath).catch(() => null))
                  : null;
                if (
                  !candidateInfo ||
                  candidateInfo.size !== options.target.size ||
                  candidateSha !== options.target.sha256
                ) {
                  fallbackReason = "target-integrity-mismatch";
                  yield* cleanTransient;
                } else {
                  yield* Effect.tryPromise({
                    try: () => NodeFSP.chmod(candidatePath, 0o755),
                    catch: (cause) =>
                      new AppImageUpdateStageError({
                        stage: "replace",
                        detail: `could not mark AppImage executable: ${String(cause)}`,
                      }),
                  });
                  return {
                    candidatePath,
                    route: "delta" as const,
                    fallbackReason: null,
                    downloadedBytes: totalDownloaded,
                    size: options.target.size,
                    sha256: options.target.sha256,
                  } satisfies StagedAppImageUpdate;
                }
              }
            }
          }
        }
      }
    }

    // Automatic full-package download fallback after cleaning any partial delta artifacts.
    yield* cleanTransient;
    const fullBytes = yield* downloadVerifiedFile({
      http: options.http,
      url: options.target.downloadUrl,
      destination: candidatePath,
      expectedSize: options.target.size,
      expectedSha256: options.target.sha256,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    }).pipe(
      Effect.onInterrupt(() => cleanTransient),
      Effect.mapError(
        (failure) =>
          new AppImageUpdateStageError({
            stage: failure.kind,
            detail: failure.detail,
          }),
      ),
    );
    totalDownloaded += fullBytes;
    yield* Effect.tryPromise({
      try: () => NodeFSP.chmod(candidatePath, 0o755),
      catch: (cause) =>
        new AppImageUpdateStageError({
          stage: "replace",
          detail: `could not mark AppImage executable: ${String(cause)}`,
        }),
    });

    return {
      candidatePath,
      route: "full" as const,
      fallbackReason,
      downloadedBytes: totalDownloaded,
      size: options.target.size,
      sha256: options.target.sha256,
    } satisfies StagedAppImageUpdate;
  },
);

export const removeAppImageStagingDir = (dir: string) =>
  Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => undefined));

/**
 * Verifies the staged AppImage once more, stages a sibling temp file in the target's
 * directory so rename stays atomic on the same filesystem, and swaps it into place.
 */
export const replaceAppImageAtomically = Effect.fn("appImageStaticDelta.replaceAppImageAtomically")(
  function* (options: {
    readonly candidatePath: string;
    readonly targetAppImagePath: string;
    readonly expectedSize: number;
    readonly expectedSha256: string;
  }) {
    const info = yield* Effect.promise(() => statRegularFile(options.candidatePath));
    if (!info || info.size !== options.expectedSize) {
      return yield* new AppImageUpdateStageError({
        stage: "integrity",
        detail: "staged AppImage is missing or has an unexpected size",
      });
    }
    const actualSha256 = yield* Effect.promise(() =>
      sha256File(options.candidatePath).catch(() => null),
    );
    if (actualSha256 !== options.expectedSha256) {
      return yield* new AppImageUpdateStageError({
        stage: "integrity",
        detail: "staged AppImage SHA-256 verification failed before install",
      });
    }

    const targetDir = NodePath.dirname(options.targetAppImagePath);
    const siblingTemp = NodePath.join(
      targetDir,
      `.${NodePath.basename(options.targetAppImagePath)}.c3-update-${NodeCrypto.randomBytes(6).toString("hex")}.tmp`,
    );

    yield* Effect.tryPromise({
      try: async () => {
        try {
          await NodeFSP.copyFile(options.candidatePath, siblingTemp);
          await NodeFSP.chmod(siblingTemp, 0o755);
          const fd = await NodeFSP.open(siblingTemp, "r+");
          try {
            await fd.sync();
          } finally {
            await fd.close();
          }
          await NodeFSP.rename(siblingTemp, options.targetAppImagePath);
        } catch (error) {
          await NodeFSP.rm(siblingTemp, { force: true }).catch(() => undefined);
          throw error;
        }
        await NodeFSP.rm(options.candidatePath, { force: true }).catch(() => undefined);
      },
      catch: (cause) =>
        new AppImageUpdateStageError({
          stage: "replace",
          detail: `atomic AppImage replacement failed: ${String(cause)}`,
        }),
    });
  },
);
