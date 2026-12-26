import { resolveChineseMessage } from "../i18n/gtCatalog.test-utils.ts";
import { describe, expect, it } from "vite-plus/test";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  codexFeedbackMessage,
  codexFeedbackNotice,
  submitCodexFeedback,
  type CodexFeedbackSubmission,
} from "./threadFeedback.ts";

describe("submitCodexFeedback", () => {
  const submission = {
    id: MessageId.make("feedback-message-1"),
    command: "/feedback The agent stopped early.",
    createdAt: "2026-08-23T00:00:00.000Z",
  } as const;

  it("reports upload progress and clears the draft before the upload finishes", async () => {
    let draft: string = submission.command;
    let finishUpload:
      | ((result: ReturnType<typeof AsyncResult.success<{ feedbackId: string }>>) => void)
      | undefined;
    const states: CodexFeedbackSubmission[] = [];
    const upload = new Promise<ReturnType<typeof AsyncResult.success<{ feedbackId: string }>>>(
      (resolve) => {
        finishUpload = resolve;
      },
    );

    const result = submitCodexFeedback({
      submission,
      clearDraft: () => {
        draft = "";
      },
      onUpdate: (state) => states.push(state),
      upload: () => {
        expect(draft).toBe("");
        return upload;
      },
    });

    expect(draft).toBe("");
    expect(states).toEqual([{ ...submission, status: "uploading" }]);
    expect(codexFeedbackNotice(states[0]!)).toEqual({
      title: "Sending feedback to OpenAI...",
      description: undefined,
    });

    draft = "Keep this newer message.";
    finishUpload?.(AsyncResult.success({ feedbackId: "codex-thread-1" }));
    await result;

    expect(draft).toBe("Keep this newer message.");
    expect(states.at(-1)).toEqual({
      ...submission,
      status: "sent",
      feedbackId: "codex-thread-1",
    });
    expect(codexFeedbackNotice(states.at(-1)!)?.description).toContain("codex-thread-1");
  });
});

it("localizes feedback notices while retaining commands, ids and raw errors", () => {
  const t = resolveChineseMessage;
  const submission = {
    id: MessageId.make("message:feedback"),
    command: "/feedback user reason 原文",
    createdAt: "2026-07-28T10:00:00Z",
    status: "sent" as const,
    feedbackId: "provider-thread-id",
  };
  expect(codexFeedbackNotice(submission, t)).toEqual({
    title: "已向 OpenAI 发送反馈",
    description: "会话 ID：provider-thread-id",
  });
  expect(codexFeedbackMessage(submission, "user", t).text).toBe(submission.command);
  expect(codexFeedbackMessage(submission, "assistant", t).text).toBe(
    "已向 OpenAI 发送反馈。\n\n会话 ID：`provider-thread-id`",
  );
  const failed = {
    ...submission,
    status: "failed" as const,
    errorMessage: "Raw provider diagnostic 原文",
  };
  expect(codexFeedbackNotice(failed, t)?.description).toBe(failed.errorMessage);
  expect(codexFeedbackMessage(failed, "assistant", t).text).toContain(failed.errorMessage);
});
