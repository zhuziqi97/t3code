import { describe, expect, it } from "vite-plus/test";

import {
  abortComposerDraftOperations,
  startComposerDraftOperation,
} from "./composerDraftOperations";

describe("composer draft operations", () => {
  it("aborts every running operation for the draft and leaves other drafts alone", () => {
    const first = startComposerDraftOperation("thread-a");
    const second = startComposerDraftOperation("thread-a");
    const other = startComposerDraftOperation("thread-b");

    abortComposerDraftOperations("thread-a");

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    other.finish();
  });
});

it("keeps an edit revision after an attachment operation finishes or is aborted", async () => {
  const { composerDraftOperationRevision } = await import("./composerDraftOperations");
  const key = "prediction-operation";
  const before = composerDraftOperationRevision(key);
  startComposerDraftOperation(key).finish();
  startComposerDraftOperation(key);
  abortComposerDraftOperations(key);
  expect(composerDraftOperationRevision(key)).toBe(before + 2);
});
