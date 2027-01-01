import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "./assets.ts";
import { RunId } from "./baseSchemas.ts";
import { ComposerPredictionResult, ComposerPredictionStatus } from "./composerPrediction.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

describe("WebSocket RPC contracts", () => {
  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });

  it("keeps ComposerPredictionResult wire-compatible across old and new clients and servers", () => {
    const legacySchema = Schema.Struct({
      requestId: Schema.String,
      sourceRunId: RunId,
      status: ComposerPredictionStatus,
      reason: Schema.optionalKey(Schema.Literal("plan_mode")),
      text: Schema.NullOr(Schema.String),
    });
    const decodeLegacy = Schema.decodeUnknownExit(legacySchema);
    const decodeCurrent = Schema.decodeUnknownExit(ComposerPredictionResult);
    const base = { requestId: "req-1", sourceRunId: "run-1", text: null };

    // New server -> old client: extra optional unsupportedReason passes legacy decoding cleanly.
    for (const unsupportedReason of [
      "model_unsupported",
      "account_unsupported",
      "provider_unsupported",
    ] as const) {
      const payload = { ...base, status: "unsupported", unsupportedReason };
      const legacy = decodeLegacy(payload);
      const current = decodeCurrent(payload);
      expect(Exit.isSuccess(legacy)).toBe(true);
      expect(Exit.isSuccess(current)).toBe(true);
      if (Exit.isSuccess(legacy)) {
        expect(legacy.value).toEqual({ ...base, status: "unsupported" });
      }
      if (Exit.isSuccess(current)) {
        expect(current.value).toMatchObject({ status: "unsupported", unsupportedReason });
        expect(current.value.reason).toBeUndefined();
      }
    }

    // Legacy plan_mode and plain unsupported payloads decode cleanly in both directions.
    const planPayload = { ...base, status: "not_idle", reason: "plan_mode" };
    const plainUnsupported = { ...base, status: "unsupported" };
    expect(Exit.isSuccess(decodeLegacy(planPayload))).toBe(true);
    expect(Exit.isSuccess(decodeCurrent(planPayload))).toBe(true);
    expect(Exit.isSuccess(decodeLegacy(plainUnsupported))).toBe(true);
    expect(Exit.isSuccess(decodeCurrent(plainUnsupported))).toBe(true);

    // Wire `reason` stays strictly "plan_mode" so new servers can never emit incompatible reason literals.
    expect(
      Exit.isFailure(
        decodeCurrent({ ...base, status: "unsupported", reason: "model_unsupported" }),
      ),
    ).toBe(true);
  });
});
