import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act, type ComponentProps, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import type { ServerConfig } from "@t3tools/contracts/server";

import type { ZipTreeRow } from "@t3tools/client-runtime/zip/tree";

const files = vi.hoisted(() => new Map<string, Uint8Array>());
const navigation = vi.hoisted(() => ({ remove: null as (() => void) | null }));
const server = vi.hoisted(() => ({
  capabilities: { repositoryIdentity: false } as ServerConfig["environment"]["capabilities"],
  refresh: vi.fn(async () => "file:///first.zip"),
  original: vi.fn(async () => "https://test.example/original.zip"),
  save: vi.fn<typeof import("../../lib/attachmentDownload").saveOriginalFile>(async () => true),
  share: vi.fn(async () => {}),
}));

vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({ environment: { capabilities: server.capabilities } }),
}));
vi.mock("../../lib/attachmentDownload", () => ({
  saveOriginalFile: server.save,
  shareLocalAttachment: server.share,
}));
vi.mock("../../lib/mobileBranding", () => ({ isConveneMobileBuild: true }));
vi.mock("../../lib/conveneAssetHeaders", () => ({ conveneAssetHeaders: () => undefined }));
vi.mock("../../state/assets", () => ({
  useNewSession: () => undefined,
  useRefreshAssetUrl: () => server.refresh,
  refreshAssetUrl: server.original,
  useFreshAssetUrl: () => AsyncResult.success({ url: "file:///first.zip", authorizedAt: 0 }),
}));

vi.mock("react-native", () => {
  const Slot = (props: { readonly children?: ReactNode }) => <div>{props.children}</div>;
  return {
    View: Slot,
    Text: Slot,
    ScrollView: Slot,
    ActivityIndicator: () => null,
    Platform: { OS: "ios" },
    Keyboard: { dismiss: vi.fn() },
    Pressable: (props: {
      readonly children?: ReactNode;
      readonly accessibilityLabel?: string;
      readonly disabled?: boolean;
      readonly onPress?: () => void;
    }) => (
      <button
        aria-label={props.accessibilityLabel}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
    TextInput: (props: {
      readonly accessibilityLabel?: string;
      readonly value: string;
      readonly onChangeText: (value: string) => void;
    }) => (
      <input
        aria-label={props.accessibilityLabel}
        value={props.value}
        onChange={(event) => props.onChangeText(event.target.value)}
      />
    ),
  };
});
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: (props: {
    readonly data: ZipTreeRow[];
    readonly ListHeaderComponent: ReactNode;
    readonly ListEmptyComponent: ReactNode;
    readonly keyExtractor: (row: ZipTreeRow) => string;
    readonly renderItem: (input: { item: ZipTreeRow }) => ReactNode;
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data.length === 0 ? props.ListEmptyComponent : null}
      {props.data.map((item) => (
        <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
      ))}
    </div>
  ),
}));
vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
  },
  Paths: { document: { uri: "file:///documents" } },
  File: class {
    constructor(private readonly uri: string) {}
    get exists() {
      return false;
    }
    get size() {
      return files.get(this.uri)?.byteLength ?? null;
    }
    async arrayBuffer() {
      const bytes = files.get(this.uri);
      if (!bytes) throw new Error(`Missing ZIP fixture: ${this.uri}`);
      return Uint8Array.from(bytes).buffer;
    }
  },
}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("expo-crypto", () => ({ randomUUID: vi.fn() }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ canGoBack: () => false }),
  usePreventRemove: (enabled: boolean, remove: () => void) => {
    navigation.remove = enabled ? remove : null;
  },
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../components/ui/MachineBadge", () => ({
  MachineBadge: ({ environmentId }: { environmentId: string }) => (
    <span data-machine={environmentId} />
  ),
}));
vi.mock("../../components/ui/AppBar", () => {
  interface Item {
    readonly id: string;
    readonly title?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
    readonly items?: ReadonlyArray<Item>;
  }
  const renderItems = (items: ReadonlyArray<Item>): ReactNode =>
    items.map((item) =>
      item.items ? (
        renderItems(item.items)
      ) : (
        <button key={item.id} disabled={item.disabled} onClick={item.onPress}>
          {item.title}
        </button>
      ),
    );
  return {
    AppBar: (props: {
      readonly title?: string;
      readonly actions?: ReadonlyArray<{ accessibilityLabel: string; onPress: () => void }>;
      readonly menus?: ReadonlyArray<{ readonly items: ReadonlyArray<Item> }>;
    }) => (
      <div>
        <span>{props.title}</span>
        {props.actions?.map((action) => (
          <button
            key={action.accessibilityLabel}
            aria-label={action.accessibilityLabel}
            onClick={action.onPress}
          />
        ))}
        {props.menus?.map((menu) => renderItems(menu.items))}
      </div>
    ),
  };
});
vi.mock("../../components/ui/useBarInset", () => ({
  useContentTopInset: () => 0,
  useContentBottomInset: () => 0,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Progress", () => ({ Progress: () => null }));
vi.mock("../../components/PierreEntryIcon", () => ({ PierreEntryIcon: () => null }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../lib/copyTextWithHaptic", () => ({}));
vi.mock("./SourceFileSurface", () => ({
  SourceFileSurface: (props: { readonly contents: string }) => <pre>{props.contents}</pre>,
}));
vi.mock("./AudioFilePreview", () => ({ AudioFilePreview: () => null }));
vi.mock("./EpubFilePreview", () => ({ EpubFilePreview: () => null }));
vi.mock("./FileMarkdownPreview", () => ({ FileMarkdownPreview: () => null }));
vi.mock("./WorkspaceFileWebPreview", () => ({ WorkspaceFileWebPreview: () => null }));
vi.mock("../threads/HtmlRenderWebView", () => ({ HtmlRenderWebView: () => null }));
vi.mock("../voice-input/VoiceInputProvider", () => ({
  useGlobalVoiceInput: () => ({ pendingSendOwnerKey: null }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    appearance: { codeWordBreak: false },
    themeVariables: { "--color-icon": "#000000" },
    setCodeWordBreak: () => {},
  }),
}));

import { ZipArchiveView } from "./ZipArchiveView";
import { AttachmentFileScreen } from "./AttachmentFileScreen";
import { appAtomRegistry } from "../../state/atom-registry";
import { composerDraftsAtom } from "../../state/use-composer-drafts";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // boundedZip yields on setTimeout once a slow runner spends 50ms reading, so settle drives both.
  vi.useFakeTimers({ toFake: ["setImmediate", "clearImmediate", "setTimeout", "clearTimeout"] });
  files.clear();
  navigation.remove = null;
  server.capabilities = { repositoryIdentity: false };
  server.refresh.mockClear();
  server.save.mockClear();
  server.share.mockClear();
  appAtomRegistry.set(composerDraftsAtom, {});
  files.set(
    "file:///first.zip",
    Uint8Array.from(
      atob(
        "UEsDBBQAAAAAAAAAIVyzyFShFgAAABYAAAAJAAAAZmlyc3QudHh0Rmlyc3QgYXJjaGl2ZSBjb250ZW50c1BLAQIUAxQAAAAAAAAAIVyzyFShFgAAABYAAAAJAAAAAAAAAAAAAACAAQAAAABmaXJzdC50eHRQSwUGAAAAAAEAAQA3AAAAPQAAAAAA",
      ),
      (character) => character.charCodeAt(0),
    ),
  );

  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    files.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const props: ComponentProps<typeof ZipArchiveView> = {
    name: "archive.zip",
    subtitle: "ZIP",
    sizeBytes: 0,
    uri: "file:///first.zip",
    isLocal: true,
    refresh: async () => null,
    environmentId: null,
    draftKey: null,
    maxAttachmentBytes: undefined,
    onSave: () => {},
    onRemove: null,
  };
  return {
    container,
    root,
    props,
    render: async (input = props, key = "archive") => {
      await act(async () => root.render(<ZipArchiveView key={key} {...input} />));
    },
    settle: async (assert: () => void) => {
      await act(async () => vi.runAllTimersAsync());
      assert();
    },
  };
}

it("saves an oversized ZIP chat attachment with progress and cancellation, independently of sharing", async () => {
  const screen = setup();
  const transfer = Promise.withResolvers<boolean>();
  server.save.mockImplementationOnce(({ signal, onProgress }) => {
    signal.addEventListener("abort", () => transfer.resolve(false), { once: true });
    onProgress?.({ bytesWritten: 26, totalBytes: 52 });
    return transfer.promise;
  });
  server.capabilities = {
    repositoryIdentity: false,
    attachmentUploads: true,
    fileAttachments: { maxUploadBytes: 1024 },
  };
  const { fetch } = await import("expo/fetch");
  const archive = Uint8Array.from(files.get("file:///first.zip")!);
  vi.mocked(fetch, { partial: true }).mockImplementation(async () => ({
    ok: true,
    headers: new Headers({ "content-length": String(archive.byteLength) }),
    body: new Response(archive).body,
  }));
  await act(async () =>
    screen.root.render(
      <AttachmentFileScreen
        route={{
          params: {
            environmentId: "environment-1",
            threadId: "thread-1",
            attachmentId: "attachment-1",
            name: "archive.zip",
            mimeType: "application/zip",
            sizeBytes: String(52 * 1024 * 1024),
          },
        }}
      />,
    ),
  );
  await screen.settle(() =>
    expect(screen.container.textContent).toContain("This file is too large to preview."),
  );
  const expectOwner = () => {
    const badges = screen.container.querySelectorAll("[data-machine]");
    expect(badges).toHaveLength(1);
    expect(badges[0]?.getAttribute("data-machine")).toBe("environment-1");
  };
  expectOwner();
  expect(screen.container.textContent).toContain("52.0 MB");
  const bodyAction = (label: string) =>
    Array.from(screen.container.querySelectorAll("button")).find(
      (button) => button.textContent === label,
    );
  await act(async () => bodyAction("Save ZIP")!.click());
  expect(server.original).toHaveBeenCalledWith(
    "environment-1",
    expect.objectContaining({
      _tag: "attachment",
      attachmentId: "attachment-1",
      disposition: "attachment",
    }),
    expect.any(AbortSignal),
    "headers",
  );
  expect(server.save).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://test.example/original.zip",
      attachment: { name: "archive.zip", mimeType: "application/zip" },
    }),
  );
  expect(server.share).not.toHaveBeenCalled();
  expect(screen.container.textContent).toContain("Downloading 50%");
  expect(screen.container.querySelectorAll('[aria-label="Cancel download"]')).toHaveLength(1);
  await act(async () => bodyAction("Cancel download")!.click());
  expect(server.save.mock.calls[0]?.[0].signal.aborted).toBe(true);
  expect(bodyAction("Save ZIP")).toBeDefined();
  expect(screen.container.querySelector('[aria-label="Download file"]')).toBeNull();
  await act(async () =>
    screen.container.querySelector<HTMLButtonElement>('[aria-label="Share"]')!.click(),
  );
  expect(server.share).toHaveBeenCalledOnce();
  expect(server.save).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  const load = Array.from(screen.container.querySelectorAll("button")).find(
    (button) => button.textContent === "Load anyway",
  );
  expect(load).toBeDefined();
  await act(async () => load!.click());
  await screen.settle(() =>
    expect(screen.container.querySelector('[aria-label="first.txt"]')).not.toBeNull(),
  );
  expectOwner();
  expect(screen.container.querySelectorAll('[aria-label="Download file"]')).toHaveLength(1);
  expect(screen.container.querySelectorAll('[aria-label="Share"]')).toHaveLength(1);
  await act(async () =>
    screen.container.querySelector<HTMLButtonElement>('[aria-label="first.txt"]')!.click(),
  );
  await screen.settle(() =>
    expect(screen.container.querySelector("pre")?.textContent).toBe("First archive contents"),
  );
  expectOwner();
  const add = Array.from(screen.container.querySelectorAll("button")).find(
    (button) => button.textContent === "Add to chat",
  );
  expect(add?.disabled).toBe(false);
  act(() => navigation.remove?.());
  expect(screen.container.querySelector("pre")).toBeNull();
  expectOwner();
});

it("keeps the original ZIP save action when a system download is unavailable", async () => {
  const screen = setup();
  const onSave = vi.fn();
  await screen.render({ ...screen.props, isLocal: false, sizeBytes: 52 * 1024 * 1024, onSave });
  await screen.settle(() =>
    expect(screen.container.textContent).toContain("This file is too large to preview."),
  );
  const body = Array.from(screen.container.querySelectorAll("button")).find(
    (button) => button.textContent === "Save ZIP",
  );
  await act(async () => body!.click());
  expect(screen.container.querySelector("[data-machine]")).toBeNull();
  expect(onSave).toHaveBeenCalledOnce();
  expect(screen.container.querySelector('[aria-label="Save ZIP"]')).not.toBeNull();
});

it("opens a freshly signed workspace archive without replacing its URL mid-load", async () => {
  const screen = setup();
  const { fetch } = await import("expo/fetch");
  vi.mocked(fetch, { partial: true }).mockImplementation(async () => ({
    ok: true,
    headers: new Headers(),
    body: new Response(Uint8Array.from(files.get("file:///first.zip")!)).body,
  }));
  const uri = "https://host/api/assets/signed/docs.zip";
  await screen.render({ ...screen.props, isLocal: false, uri, refresh: server.refresh });
  await screen.settle(() => expect(screen.container.textContent).toContain("first.txt"));
  expect(vi.mocked(fetch).mock.lastCall?.[0]).toBe(uri);
});

it.each([
  { button: "Load anyway", sizeBytes: 52 * 1024 * 1024 },
  { button: "Try again", sizeBytes: 0 },
])(
  "$button loads once when refreshing publishes a new URL to the parent",
  async ({ button, sizeBytes }) => {
    const screen = setup();
    const { fetch } = await import("expo/fetch");
    const request = vi.mocked(fetch, { partial: true });
    const original = "https://host/api/assets/signed/initial/archive.zip";
    const fresh = "https://host/api/assets/signed/fresh/archive.zip";
    request.mockReset().mockImplementation(async (url, options) => {
      options?.signal?.throwIfAborted();
      if (url === original) return { ok: false, status: 503, headers: new Headers() };
      return {
        ok: true,
        headers: new Headers({ "content-length": String(files.get("file:///first.zip")!.length) }),
        body: new Response(Uint8Array.from(files.get("file:///first.zip")!)).body,
      };
    });
    const signed = Promise.withResolvers<string>();
    const authorization = Promise.withResolvers<void>();
    const refresh = vi.fn(async () => fresh).mockImplementationOnce(() => signed.promise);

    let automaticRetry = button === "Try again";
    function WorkspacePreview() {
      const [uri, setUri] = useState<string | null>(original);
      return (
        <ZipArchiveView
          {...screen.props}
          isLocal={false}
          uri={uri}
          sizeBytes={sizeBytes}
          refresh={async () => {
            if (automaticRetry) {
              automaticRetry = false;
              return null;
            }
            setUri(null);
            const signedUrl = await refresh();
            setUri(signedUrl);
            await authorization.promise;
            return signedUrl;
          }}
        />
      );
    }

    await act(async () => screen.root.render(<WorkspacePreview />));
    await act(async () => vi.runAllTimersAsync());
    const load = screen.container.querySelector<HTMLButtonElement>(`[aria-label="${button}"]`);
    await act(async () => load!.click());
    expect(refresh).toHaveBeenCalledOnce();
    await act(async () => signed.resolve(fresh));
    expect(refresh).toHaveBeenCalledOnce();
    await act(async () => authorization.resolve());
    await screen.settle(() =>
      expect(screen.container.querySelector('[aria-label="first.txt"]')).not.toBeNull(),
    );
    expect(refresh).toHaveBeenCalledOnce();
    const calls = request.mock.calls.map(([url, options]) => [url, options?.signal?.aborted]);
    expect(calls).toEqual(
      button === "Try again"
        ? [
            [original, true],
            [original, true],
            [fresh, false],
          ]
        : [[fresh, false]],
    );
  },
);

it("aborts a pending refresh on file switch without a late GET for the old file", async () => {
  const screen = setup();
  const { fetch } = await import("expo/fetch");
  const request = vi.mocked(fetch, { partial: true });
  request.mockReset().mockImplementation(async () => ({
    ok: true,
    headers: new Headers(),
    body: new Response(Uint8Array.from(files.get("file:///first.zip")!)).body,
  }));
  const old = "https://host/api/assets/signed/old.zip";
  const next = "https://host/api/assets/signed/next.zip";
  const authorization = Promise.withResolvers<string>();
  const refresh = vi.fn((_signal: AbortSignal) => authorization.promise);

  await screen.render({
    ...screen.props,
    uri: old,
    isLocal: false,
    sizeBytes: 52 * 1024 * 1024,
    refresh,
  });
  const load = screen.container.querySelector<HTMLButtonElement>('[aria-label="Load anyway"]');
  await act(async () => load!.click());
  const signal = refresh.mock.calls[0]?.[0];
  expect(signal?.aborted).toBe(false);

  await screen.render({ ...screen.props, uri: next, isLocal: false }, "next");
  expect(signal?.aborted).toBe(true);
  await act(async () => authorization.resolve(old));
  await screen.settle(() => expect(screen.container.textContent).toContain("first.txt"));
  expect(request.mock.calls.map(([url]) => url)).toEqual([next]);
});

it("aborts a pending preview GET when leaving", async () => {
  const screen = setup();
  const { fetch } = await import("expo/fetch");
  const request = vi.mocked(fetch);
  const response = Promise.withResolvers<Awaited<ReturnType<typeof fetch>>>();
  request.mockReset().mockReturnValue(response.promise);
  const uri = "https://host/api/assets/signed/archive.zip";
  await screen.render({ ...screen.props, uri, isLocal: false });
  const signal = request.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);

  await act(async () => screen.root.render(null));
  expect(signal?.aborted).toBe(true);
  await act(async () => response.reject(signal?.reason));
});
