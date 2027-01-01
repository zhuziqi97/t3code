import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { type ComposerPredictionInput } from "@t3tools/contracts/composerPrediction";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import "~/index.css";
import * as Effect from "effect/Effect";
import { createMemoryHistory } from "@tanstack/react-router";

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

function createCodexThread(id: string) {
  const instance = ProviderInstanceId.make("codex");
  const driver = ProviderDriverKind.make("codex");
  const stored = { instanceId: instance, model: "gpt-5.4" };
  const thread = threadWithHistory(id, 1, stored);
  const at = DateTime.makeUnsafe("2026-11-19T02:00:00Z");
  const native: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make(`${id}-native-thread`),
    driver,
    providerInstanceId: instance,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: `${id}-native`, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [native] };
}

it.each(["native", "button"] as const)(
  "retries a prediction cancelled by %s once through Alt+Enter",
  async (cancelledBy) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(cancelledBy === "button" ? 390 : 1280, 844);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    const fullThread = createCodexThread("prediction-model-switch");
    const requests: ComposerPredictionInput[] = [];
    const firstReply = Promise.withResolvers<void>();
    const cancellations: string[] = [];
    using _environment = installFakeEnvironment([fullThread], {
      acceptCommands: true,
      providers: [CODEX_PROVIDER],
    });
    using _request = answerRpc(
      WS_METHODS.composerRequestPrediction,
      (input: ComposerPredictionInput) => {
        requests.push(input);
        const resultId = { requestId: input.requestId, sourceRunId: input.sourceRunId };
        if (input.intent === "auto") {
          return Effect.promise(() => firstReply.promise).pipe(
            Effect.as({ ...resultId, status: "cancelled" as const }),
          );
        }
        return Effect.succeed({
          ...resultId,
          status: "suggestion" as const,
          text: "Verify the manual suggestion",
        });
      },
    );
    using _cancel = answerRpc(
      WS_METHODS.composerCancelPrediction,
      (input: { requestId: string }) => {
        cancellations.push(input.requestId);
        firstReply.resolve();
        return Effect.void;
      },
    );
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      languagePreference: "en",
      codexNativePredictions: "auto",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${fullThread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    try {
      await vi.waitFor(() => expect(requests.map((request) => request.intent)).toEqual(["auto"]));
      const pending = page.getByText("Requesting a prediction…", { exact: true }).first();
      await expect.element(pending).not.toBeInTheDocument();

      if (cancelledBy === "button") {
        // Explicit shortcut promotes the in-flight auto request into the floating pending pill.
        await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
        await expect.element(pending).toBeVisible();
        const cancel = page.getByRole("button", { name: "Cancel prediction", exact: true });
        expect(
          cancel.element().closest('[data-chat-composer-collapsed-controls="true"]'),
        ).not.toBeNull();
        await cancel.click();
        await vi.waitFor(() => expect(cancellations).toEqual([requests[0]?.requestId]));
        await expect.element(pending).not.toBeInTheDocument();
      } else {
        firstReply.resolve();
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        await expect
          .element(page.getByText("Prediction cancelled.", { exact: true }))
          .not.toBeInTheDocument();
      }
      if (cancelledBy === "native") {
        await page.getByRole("button", { name: /^GPT-5\.4(?:,|$)/ }).click();
      }
      await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
      await expect
        .element(page.getByText("Verify the manual suggestion", { exact: true }).first())
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Dismiss suggestion", exact: true }))
        .not.toBeInTheDocument();
      await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
      expect(requests.map((request) => request.intent)).toEqual(["auto", "manual"]);
      expect(requests[1]?.sourceRunId).toBe(requests[0]?.sourceRunId);
      expect(requests[1]?.requestId).not.toBe(requests[0]?.requestId);
    } finally {
      firstReply.resolve();
    }
  },
);

it("keeps auto unsupported silent, shows transient floating manual feedback without height shift, and preserves first typed character", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const fullThread = createCodexThread("prediction-auto-silent");
  const requests: ComposerPredictionInput[] = [];
  using _environment = installFakeEnvironment([fullThread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  using _request = answerRpc(
    WS_METHODS.composerRequestPrediction,
    (input: ComposerPredictionInput) => {
      requests.push(input);
      return Effect.succeed({
        requestId: input.requestId,
        sourceRunId: input.sourceRunId,
        status: "unsupported" as const,
        unsupportedReason: "model_unsupported" as const,
        text: null,
      });
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    languagePreference: "en",
    codexNativePredictions: "auto",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${fullThread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await vi.waitFor(() => expect(requests).toHaveLength(1));
  const surface = document.querySelector('[data-chat-composer-main-surface="true"]');
  expect(surface).not.toBeNull();
  const baselineHeight = surface!.getBoundingClientRect().height;

  // Passive auto unsupported stays completely silent with no Dismiss suggestion button.
  await expect
    .element(page.getByText("Predictions are unavailable for this model.", { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Dismiss suggestion", exact: true }))
    .not.toBeInTheDocument();

  // Explicit shortcut reveals the floating reason pill without re-requesting or shifting composer height.
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  const notice = page.getByText("Predictions are unavailable for this model.", { exact: true });
  await expect.element(notice).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(surface!.getBoundingClientRect().height).toBe(baselineHeight);
  await expect
    .element(page.getByRole("button", { name: "Dismiss notice", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Dismiss suggestion", exact: true }))
    .not.toBeInTheDocument();

  // Typing immediately dismisses the notice and preserves the first character.
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await userEvent.keyboard("h");
  await expect.element(notice).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("h");
});

it("supports manual inline hint, Esc hide/restore without re-sampling, and Tab accept into editable draft", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const fullThread = createCodexThread("prediction-manual-flow");
  const requests: ComposerPredictionInput[] = [];
  using _environment = installFakeEnvironment([fullThread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  using _request = answerRpc(
    WS_METHODS.composerRequestPrediction,
    (input: ComposerPredictionInput) => {
      requests.push(input);
      return Effect.succeed({
        requestId: input.requestId,
        sourceRunId: input.sourceRunId,
        status: "suggestion" as const,
        text: "Run focused tests next",
      });
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    languagePreference: "en",
    codexNativePredictions: "manual",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${fullThread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await vi.waitFor(() => {
    expect(document.querySelector('[data-composer-prediction-hint="true"]')).not.toBeNull();
  });
  expect(requests).toHaveLength(0);

  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  const ghost = page.getByText("Run focused tests next", { exact: true }).first();
  await expect.element(ghost).toBeVisible();
  expect(requests).toHaveLength(1);

  // Esc hides ghost text while caching it; Alt+Enter restores without re-sampling.
  await userEvent.keyboard("{Escape}");
  await expect.element(ghost).not.toBeInTheDocument();
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect.element(ghost).toBeVisible();
  expect(requests).toHaveLength(1);

  // Tab accepts into editable draft without auto-sending.
  await userEvent.keyboard("{Tab}");
  await vi.waitFor(() => {
    expect(document.querySelector('[data-composer-prediction-text="true"]')).toBeNull();
  });
  await expect.element(editor).toHaveTextContent("Run focused tests next");
});

it("shows floating off-mode notice with Settings action that opens chat settings", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const fullThread = createCodexThread("prediction-off-settings");
  using _environment = installFakeEnvironment([fullThread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    languagePreference: "en",
    codexNativePredictions: "off",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${fullThread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect.element(page.getByText("Predictions are off.", { exact: true })).toBeVisible();
  await page.getByText("Settings", { exact: true }).click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/chat"));
});

it("falls back to generic unsupported copy when an older server omits unsupportedReason", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const fullThread = createCodexThread("prediction-legacy-unsupported");
  using _environment = installFakeEnvironment([fullThread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  using _request = answerRpc(
    WS_METHODS.composerRequestPrediction,
    (input: ComposerPredictionInput) =>
      Effect.succeed({
        requestId: input.requestId,
        sourceRunId: input.sourceRunId,
        status: "unsupported" as const,
        text: null,
      }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    languagePreference: "en",
    codexNativePredictions: "manual",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${fullThread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect
    .element(page.getByText("Predictions are unavailable for this session.", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Dismiss suggestion", exact: true }))
    .not.toBeInTheDocument();
});
