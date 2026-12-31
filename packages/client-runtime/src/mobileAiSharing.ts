import type { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { textGeneratorForSelection } from "@t3tools/contracts/settings";
import {
  resolveReviewGuideModelSelection,
  resolveSpeechPostProcessingModelSelection,
  resolveSourceControlWriterModelSelection,
} from "@t3tools/shared/serverSettings";
import type { ServerConfig } from "@t3tools/contracts/server";
import { CLOUD_SPEECH_PROVIDER_NAMES, type CloudSpeechProvider } from "@t3tools/contracts/speech";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import { msg, type M } from "gt-i18n";
import * as Schema from "effect/Schema";
import { MarkedText, translatableMessage } from "./errors/translatable.ts";

type Sharing = {
  environmentId: EnvironmentId;
} & (
  | {
      kind: "chat" | "task";
      selection: ModelSelection | null;
      projectId?: ProjectId;
      title?: boolean;
      branch?: boolean;
    }
  | { kind: "title" | "review"; projectId: ProjectId }
  | { kind: "git"; projectId: ProjectId | null }
  | { kind: "cleanup" }
  | { kind: "dictation" | "speech"; provider: CloudSpeechProvider; model: string | undefined }
);

type SharingConfig = {
  environment: { label: string };
  providers: ServerConfig["providers"];
  settings: ServerConfig["settings"];
};

type Mobile = {
  thread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => { projectId: ProjectId; modelSelection: ModelSelection } | null;
  config: (id: EnvironmentId) => SharingConfig | null;
  unavailable?: () => void;
  confirm: (
    copy: (m: M) => { title: string; message: string; confirmTitle: string },
  ) => Promise<boolean>;
};

let mobile: Mobile | undefined;
let grants = new Map<string, string>();
let pending = Promise.resolve();

export function installMobileAiSharing(client: Mobile | undefined) {
  mobile = client;
  revokeMobileAiSharing();
}

export function revokeMobileAiSharing() {
  grants = new Map();
}

export function mobileSharingThread(environmentId: EnvironmentId, threadId: ThreadId) {
  return mobile?.thread(environmentId, threadId);
}

export function usesMobileAiSharing() {
  return mobile !== undefined;
}

function recipients(request: Sharing, config: SharingConfig) {
  if (request.kind === "dictation" || request.kind === "speech") {
    const name = CLOUD_SPEECH_PROVIDER_NAMES[request.provider];
    return [
      request.provider === "openrouter" && request.model ? name + " / " + request.model : name,
    ];
  }
  const projectId = "projectId" in request ? (request.projectId ?? null) : null;
  const settings = resolveProjectSettings(config.settings, projectId).settings;
  const selections: ModelSelection[] = [];
  switch (request.kind) {
    case "cleanup":
      selections.push(resolveSpeechPostProcessingModelSelection(settings, config.providers));
      break;
    case "review":
      selections.push(resolveReviewGuideModelSelection(settings, config.providers, projectId));
      break;
    case "title":
      selections.push(settings.textGenerationModelSelection);
      break;
    case "git":
      selections.push(
        resolveSourceControlWriterModelSelection(settings, config.providers, projectId),
      );
      break;
    case "chat":
    case "task":
      if (!request.selection) return [];
      selections.push(request.selection);
      if (request.title) selections.push(settings.textGenerationModelSelection);
      if (request.branch)
        selections.push(
          resolveSourceControlWriterModelSelection(settings, config.providers, projectId),
        );
      break;
  }
  const names = new Set<string>();
  for (const selection of selections) {
    const generator = textGeneratorForSelection(settings, selection.instanceId);
    if (generator) {
      names.add(
        [generator.label, selection.instanceId, generator.baseUrl].filter(Boolean).join(" / "),
      );
      continue;
    }
    const provider = config.providers.find((p) => p.instanceId === selection.instanceId);
    if (!provider) return [];
    names.add(
      [
        ...new Set([provider.displayName, provider.driver, provider.instanceId].filter(Boolean)),
      ].join(" / "),
    );
  }
  return [...names];
}

function disclosure(m: M, kind: Sharing["kind"]) {
  switch (kind) {
    case "git":
      return m(
        msg(
          "Code changes and commit history may be shared to write commit messages, branch names or pull requests.",
        ),
      );
    case "review":
      return m(
        msg(
          "Pull request discussion, code changes and repository files may be shared to write a review guide.",
        ),
      );
    case "dictation":
      return m(msg("Your recording and speech hints will be shared for transcription."));
    case "speech":
      return m(msg("The text being read will be shared to generate speech."));
    case "cleanup":
      return m(msg("Your transcript, draft and vocabulary will be shared to edit the transcript."));
    case "title":
      return m(
        msg(
          "Conversation context, project name and attachments may be shared to generate a title.",
        ),
      );
    case "task":
      return m(
        msg(
          "The task prompt, conversation and project files may be shared each time the task runs, even when this app is closed. Disable the task to stop future runs.",
        ),
      );
    case "chat":
      return m(
        msg(
          "Messages, replies, attachments, conversation history and project files may be shared to run the agent and generate titles or branch names.",
        ),
      );
  }
}

function allowMobileAiSharing(request: Sharing): Promise<boolean> {
  const client = mobile;
  if (!client) return Promise.resolve(true);
  const session = grants;
  const check = async () => {
    if (session !== grants) return false;
    const config = client.config(request.environmentId);
    const names = config ? recipients(request, config) : [];
    if (!config || names.length === 0) {
      if (request.kind === "task" || request.kind === "review") client.unavailable?.();
      return false;
    }
    const host = config.environment.label;
    const services = names.join(", ");
    const key = request.environmentId + ":" + request.kind;
    const route = JSON.stringify([host, ...names]);
    if (session.get(key) === route) return true;
    const accepted = await client.confirm((m) => ({
      title: m(msg("Allow sharing with AI services?")),
      message: [
        m(msg`Via ${{ host }} to: ${{ services }}.`),
        disclosure(m, request.kind),
        m(
          msg(
            "Custom providers and proxies may forward data to other services. You can decline and keep reading. Revoke this session’s permission in Settings → About.",
          ),
        ),
      ].join("\n\n"),
      confirmTitle: m(msg("Allow sharing")),
    }));
    if (!accepted || session !== grants) return false;
    session.set(key, route);
    return true;
  };
  const result = pending.then(check).catch(() => false);
  pending = result.then(() => undefined);
  return result;
}

export const SHARING_DENIED_MESSAGE = msg(
  "AI sharing was not authorized. Check the receiving service and try again.",
);

class MobileSharingDenied extends Schema.TaggedError<MobileSharingDenied>()("MobileSharingDenied", {
  message: Schema.String,
  i18nMessage: MarkedText,
}) {}

export const requireMobileAiSharing = Effect.fn("MobileAiSharing.require")(function* (
  request: Sharing,
) {
  if (!mobile) return;
  if (!(yield* Effect.promise(() => allowMobileAiSharing(request)))) {
    return yield* new MobileSharingDenied(translatableMessage(SHARING_DENIED_MESSAGE));
  }
});

export function allowMobileTask(
  environmentId: EnvironmentId,
  task: ScheduledTaskUpsertInput,
  bound?: ModelSelection | null,
) {
  const threadId = task.threadMode === "new_thread" ? null : task.threadId;
  return allowMobileAiSharing({
    environmentId,
    kind: "task",
    projectId: task.projectId,
    selection: threadId
      ? (bound ?? mobileSharingThread(environmentId, threadId)?.modelSelection ?? null)
      : task.modelSelection,
    branch: !threadId && task.workspaceStrategy.type === "worktree",
  });
}

export function allowMobileReview(environmentId: EnvironmentId, projectId: ProjectId) {
  return allowMobileAiSharing({ kind: "review", environmentId, projectId });
}
