import { T3_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import { toolGroupSummaryKind } from "./presentation.js";
import { mSource, type M } from "gt-i18n";
import { resolveChineseMessage } from "../i18n/gtCatalog.test-utils.ts";
import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import {
  contextCompactionTokenCounts,
  liveThoughtLine,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolItemForDisplay,
  type WorkLogPresentationEntry,
  workEntryIndicatesToolFailure,
  workEntryDisplayIndicatesToolFailure,
  workEntriesViewedImages,
} from "./presentation.js";

describe("contextCompactionTokenCounts", () => {
  it("formats both counts in the given locale", () => {
    expect(
      contextCompactionTokenCounts(
        { status: "completed", beforeTokenCount: 45_600, afterTokenCount: 12_500 },
        "de",
      ),
    ).toEqual({ before: "45,6K", after: "12,5K" });
  });
});

describe("liveThoughtLine", () => {
  it.each([
    [
      "Use **bold**, ***both***, 这是**重点**内容 and **Read**/**Write**.",
      "Use bold, both, 这是重点内容 and Read/Write.",
    ],
    ["Use foo**bar**baz now.", "Use foobarbaz now."],
    [
      "Use **API**s, (**a note**) and **npm test**(ci) now.",
      "Use APIs, (a note) and npm test(ci) now.",
    ],
    ["Check **/usr/bin/** now.", "Check /usr/bin/ now."],
    ["Check **/usr/bin** now.", "Check /usr/bin now."],
    [
      "Check **/path with spaces/** now, then **/my dir/**.",
      "Check /path with spaces/ now, then /my dir/.",
    ],
    ["**Exploring apps/web/**\n\nI need to look at the rows.", "Exploring apps/web/"],
    ["Use **multiple\nlines** now.", "Use multiple lines now."],
    ["**Inspecting the repo\n\nCheck packages/**", "Inspecting the repo Check packages/**"],
    [
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
    ],
    [
      "Compare **/*.ts, **/foo/**, and dist/**, then verify **bold**/path and (a+b)**2 = 4.",
      "Compare **/*.ts, **/foo/**, and dist/**, then verify bold/path and (a+b)**2 = 4.",
    ],
    ["Ignore **\\node_modules and build\\** here.", "Ignore **\\node_modules and build\\** here."],
    [
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
    ],
    [
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
    ],
    ["Redacted ****1234 here.", "Redacted ****1234 here."],
    ["Search `**/foo/**` and `2**3` next.", "Search **/foo/** and 2**3 next."],
    ["Check **the `**/*.ts` glob** in dist/** now.", "Check the **/*.ts glob in dist/** now."],
  ])("strips bold markers and keeps literal double asterisks in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });

  it.each([
    ["**First**\n\nBody.\n\n**Second**\n\nMore.\n\n**Third**\n", "Third"],
    ["**First**\r\n\r\nBody.\r\n\r\n**Second**\r\n", "Second"],
    ["**First**\n\n**Note:**", "First"],
    ["**First**\n\n```md\n**Not a heading**\n```\n", "First"],
    ["**First**\n\n````\n```\n**Still code**\n````\n\n**Second**\n", "Second"],
    ["**First**\n\n```inline```\n\n**Second**\n", "Second"],
  ])("follows the latest completed heading outside fenced code in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });

  it.each([
    ["See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now.", "See Foo now."],
    ["See [Foo](https://example.com/a\\)b) now.", "See Foo now."],
    ["See ![diagram](img_(1).png) and [docs](https://x.dev).", "See diagram and docs."],
  ])("keeps only the label of a markdown link in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });
});

function commandItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "command_execution" }> {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    ...fields,
  };
}

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
      expect(JSON.stringify(toolItemForDisplay(structuredPayload))).not.toContain('"output":');
    },
  );

  it.each([
    "logs/app.log:12: Error: ENOENT: no such file or directory",
    "fixtures/ci.txt:3: Process exited with exit code 2",
  ])("trusts a zero exit code over failure text in the output and command: %s", (output) => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      command: 'rg -n "ENOENT|exit code" logs fixtures',
      structuredPayload: commandItem({ output, exitCode: 0, outputIndicatesFailure: true }),
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("ignores failure phrases in reasoning text", () => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      toolLifecycleStatus: "completed",
      detail: "That exit code 2 is just from listing the deleted directory, which is expected.",
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("does not treat error text in a command as rendered failure", () => {
    const entry = {
      ...base,
      label: "Ran command",
      tone: "tool",
      toolLifecycleStatus: "completed",
      command: 'rg "file not found"',
      detail: "Found 3 matches",
    } satisfies WorkLogPresentationEntry;

    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);

    expect(workEntryIndicatesToolFailure(entry)).toBe(true);
    expect(workEntryDisplayIndicatesToolFailure({ ...entry, detail: "File not found" })).toBe(true);
  });

  it("does not run heuristics on non-tool info rows", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        label: "Context compacted",
        tone: "info",
        detail: "File not found in conversation",
      }),
    ).toBe(false);
  });
});

describe("summarizeToolGroup", () => {
  const entry = (
    id: string,
    overrides: Partial<WorkLogPresentationEntry>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-09-01T00:00:00Z",
    label: "Tool call",
    tone: "tool",
    ...overrides,
  });

  it("localizes groups while preserving source names, file deduplication and omitted counts", () => {
    const t = resolveChineseMessage;
    const edit = entry("edit", {
      itemType: "file_change",
      changedFiles: ["src/raw.ts", "src/second.ts"],
    });
    expect(summarizeToolGroup([edit, { ...edit, id: "retry" }], t)).toEqual({
      summary: "已更改 2 个文件",
      hasFailure: false,
    });
    const source = {
      key: "integration",
      name: "Raw Integration 原文",
      kind: "integration" as const,
    };
    const entries = [
      entry("source", { toolSource: source }),
      entry("source-again", { toolSource: source }),
      entry("command", { itemType: "command_execution", command: "printf Raw" }),
      edit,
      entry("search", { itemType: "web_search" }),
      entry("thought", { itemType: "reasoning", tone: "thinking" }),
    ];
    expect(summarizeToolGroup(entries, t, "zh").summary).toBe(
      "已使用 Raw Integration 原文 集成、已运行 1 条命令、已更改 2 个文件和已执行 1 项其他操作",
    );
    expect(entries[2]?.command).toBe("printf Raw");
    expect(summarizeToolGroup([entries[5]!], t).summary).toBe("已思考");
    expect(summarizeToolGroup([entries[5]!, { ...entries[5]!, id: "thought-2" }], t).summary).toBe(
      "已思考（×2）",
    );
  });

  it("excludes reasoning from mixed tool counts and icons", () => {
    const thought = entry("thought", {
      itemType: "reasoning",
      tone: "thinking",
      detail: "Check the source",
    });
    const command = entry("command", { itemType: "command_execution", command: "vp test run" });
    expect(summarizeToolGroup([thought, command, { ...thought, id: "thought-2" }])).toEqual({
      summary: "Ran 1 command",
      hasFailure: false,
    });
    expect(toolGroupSummaryKind([thought, command])).toBe("command");
    expect(summarizeToolGroup([thought]).summary).toBe("Thought");
    expect(summarizeToolGroup([thought, { ...thought, id: "thought-2" }]).summary).toBe(
      "Thought (×2)",
    );
    expect(toolGroupSummaryKind([thought])).toBe("reasoning");
  });

  it("counts created threads alongside adjacent commands", () => {
    expect(
      summarizeToolGroup([
        entry("command", { itemType: "command_execution", command: "vp test run" }),
        entry("created", {
          itemType: "thread_created",

          label: "Created thread",
        }),
      ]).summary,
    ).toBe("Ran 1 command and created 1 thread");
  });

  it("deduplicates named sources ahead of ordinary actions", () => {
    const source = { key: "browser-use:chrome", name: "Chrome", kind: "integration" as const };
    expect(
      summarizeToolGroup([
        entry("open", { label: "Open page", toolSource: source }),
        entry("inspect", { label: "Inspect page", toolSource: source }),
        entry("command", {
          label: "Ran command",
          itemType: "command_execution",
          command: "git status",
        }),
      ]).summary,
    ).toBe("Used Chrome integration and ran 1 command");
  });

  it.each([
    [["Foo", "Foo"], "Used Foo integration and ran 1 command"],
    [["Foo", "Bar", "Foo"], "Used Foo and Bar integrations and ran 1 command"],
  ] as const)(
    "uses the displayed source names for integration plurality: %j",
    (names, expected) => {
      expect(
        summarizeToolGroup([
          ...names.map((name, index) =>
            entry(`integration-${index}`, {
              toolSource: { key: `integration-${index}`, name, kind: "integration" },
            }),
          ),
          entry("command", {
            itemType: "command_execution",
            command: "git status",
          }),
        ]).summary,
      ).toBe(expected);
    },
  );

  it.each([
    ["t3_workflow", "已操作工作流"],
    ["t3_submit_output", "已提交结果"],
  ])("summarizes %s by the actual operation", (tool, summary) => {
    expect(
      summarizeToolGroup(
        [
          entry(tool, {
            toolData: { server: "t3-code", tool },
            toolLifecycleStatus: "completed",
          }),
        ],
        resolveChineseMessage,
      ).summary,
    ).toBe(summary);
  });

  it("omits the integration suffix for special browser and computer sources", () => {
    expect(
      summarizeToolGroup([
        entry("inspect", {
          label: "Inspect page",
          toolSource: { key: "browser-use", name: "Browser", kind: "browser" },
        }),
        entry("click", {
          label: "Click",
          toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
        }),
      ]).summary,
    ).toBe("Used Browser and Computer Use");
  });

  it("names Computer Use once when native-app and fallback sources share its label", () => {
    expect(
      summarizeToolGroup([
        entry("inspect-app", {
          label: "Inspect app",
          toolSource: {
            key: "native-app:com.t3tools.t3code",
            name: "Computer Use",
            kind: "computer",
          },
        }),
        entry("failed-sky", {
          label: "Restrict the breakpoint to Git actions",
          toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
        }),
      ]).summary,
    ).toBe("Used Computer Use");
  });
});

describe("resolveWorkEntryToolPresentation", () => {
  it("presents and summarizes every T3 tool using the same structured identity", () => {
    const translateEnglish = mSource;
    const translateChinese = resolveChineseMessage;
    for (const tool of T3_MCP_TOOL_NAMES) {
      const entry: WorkLogPresentationEntry = {
        id: tool,
        createdAt: "2026-09-19T00:00:00.000Z",
        tone: "tool",
        label: "Custom provider title",
        toolData: { server: "t3-code", tool },
        toolLifecycleStatus: "completed",
        itemType: "dynamic_tool",
        toolSource: { key: "t3-code", name: "T3 Code", kind: "integration" },
      };
      const presentation = resolveWorkEntryToolPresentation(entry);
      expect(presentation, tool).not.toBeNull();
      expect(presentation?.displayName, tool).not.toContain(tool);
      for (const toolLifecycleStatus of [
        "inProgress",
        "completed",
        "failed",
        "declined",
        "stopped",
      ] as const) {
        const current = { ...entry, toolLifecycleStatus };
        expect(
          resolveWorkEntryToolPresentation(current, undefined, translateEnglish),
          `${tool}: ${toolLifecycleStatus}`,
        ).toEqual(resolveWorkEntryToolPresentation(current));
        const chinese = resolveWorkEntryToolPresentation(current, undefined, translateChinese);
        expect(chinese?.displayName, `${tool}: ${toolLifecycleStatus}`).toMatch(/[\u4e00-\u9fff]/);
        expect(chinese?.displayName, `${tool}: ${toolLifecycleStatus}`).not.toMatch(
          /chat\.tools\.|\{\{/,
        );
        expect(chinese?.icon).toBe(presentation?.icon);
      }
      const summary = summarizeToolGroup([entry]);
      expect(summary.summary, tool).not.toMatch(/Used (?:1 tool|T3 Code integration)/);
      expect(summary.hasFailure, tool).toBe(false);
      expect(summarizeToolGroup([entry], translateEnglish), tool).toEqual(summary);
      const translated = summarizeToolGroup([entry], translateChinese);
      expect(translated.summary, tool).toMatch(/[\u4e00-\u9fff]/);
      expect(translated.summary, tool).not.toMatch(/chat\.tools\.|\{\{/);
      const failed = { ...entry, toolLifecycleStatus: "failed" as const };
      expect(resolveWorkEntryToolPresentation(failed)?.displayName, tool).toMatch(/^Failed to /);
      expect(summarizeToolGroup([failed]).hasFailure, tool).toBe(true);
      expect(summarizeToolGroup([failed]).summary, tool).toMatch(
        /^(?:Tried to |Requested thread creation)/,
      );
    }
  });

  it.each([
    ["task_cancel", "已请求取消委派任务"],
    ["delete_scheduled_task", "已请求删除定时任务"],
    ["run_scheduled_task_now", "已请求运行定时任务"],
    ["t3_thread_interrupt", "已请求中断 T3 会话"],
    ["t3_thread_fork", "已请求派生当前会话"],
    ["t3_project_create", "已注册项目"],
    ["t3_workflow", "已操作工作流"],
    ["t3_submit_output", "已提交结果"],
  ])("keeps Chinese %s labels faithful to requested versus completed operations", (tool, label) => {
    expect(
      resolveWorkEntryToolPresentation(
        {
          label: "Custom title",
          toolData: { server: "t3-code", tool },
          toolLifecycleStatus: "completed",
        },
        undefined,
        resolveChineseMessage,
      )?.displayName,
    ).toBe(label);
  });

  it("preserves raw PR numbers and failure envelopes in translated labels", () => {
    const t = resolveChineseMessage;
    const entry = {
      label: "Custom provider title",
      toolLifecycleStatus: "completed" as const,
      toolData: {
        server: "t3-code",
        tool: "link_pull_request",
        arguments: { url: "https://github.com/acme/web/pull/42" },
      },
    };
    expect(resolveWorkEntryToolPresentation(entry, undefined, t)).toMatchObject({
      displayName: "已关联 PR #42",
      icon: "pull-request",
      action: "link-pr",
    });
    expect(
      resolveWorkEntryToolPresentation(
        { ...entry, toolData: { ...entry.toolData, result: { isError: true } } },
        undefined,
        t,
      )?.displayName,
    ).toBe("关联 PR #42 失败");
    expect(entry.toolData.arguments.url).toBe("https://github.com/acme/web/pull/42");
    expect(
      resolveWorkEntryToolPresentation(
        {
          label: "Raw Integration 原文",
          toolData: { server: "another-server", tool: "link_pull_request" },
        },
        undefined,
        t,
      ),
    ).toBeNull();
  });

  it.each([
    ["t3_project_list", "Listing projects", "Listed projects"],
    ["t3_project_clone", "Cloning a repository", "Cloned a repository"],
    ["t3_project_create", "Registering a project", "Registered a project"],
    ["t3_thread_launch", "Launching a project thread", "Launched a project thread"],
    ["t3_queue_edit", "Editing a queued message", "Edited a queued message"],
    ["t3_pending_request_respond", "Answering pending questions", "Answered pending questions"],
    ["t3_thread_configure", "Using thread model settings", "Used thread model settings"],
    ["t3_thread_fork", "Forking this thread", "Requested a fork of this thread"],
    ["t3_thread_send_attachments", "Sending attachments", "Sent attachments"],
    ["run_scheduled_task_now", "Running a scheduled task", "Requested a run of a scheduled task"],
    ["t3_workflow_stop", "Stopping a workflow", "Requested a stop for a workflow"],
  ])("labels %s through its lifecycle", (tool, running, completed) => {
    expect(resolveWorkEntryToolPresentation({ label: `T3-code.${tool}` })?.displayName).toBe(
      running,
    );
    expect(
      resolveWorkEntryToolPresentation({
        label: `T3-code.${tool}`,
        toolLifecycleStatus: "completed",
      })?.displayName,
    ).toBe(completed);
  });

  it("distinguishes an interrupted unwatch from a completed unwatch", () => {
    const entry = { label: "T3-code.unwatch_pull_request" };
    expect(
      (["inProgress", "stopped", "completed"] as const).map(
        (toolLifecycleStatus) =>
          resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus })?.displayName,
      ),
    ).toEqual([
      "Unwatching a pull request",
      "Stopped unwatching a pull request",
      "Stopped watching a pull request",
    ]);
  });

  it("describes starting review-guide writing in rows and groups without outcomes", () => {
    const entry = {
      id: "guides",
      createdAt: "2026-10-07T00:00:00.000Z",
      tone: "tool",
      label: "T3-code.write_pull_request_guides",
      toolLifecycleStatus: "completed",
    } satisfies WorkLogPresentationEntry;
    expect({
      row: resolveWorkEntryToolPresentation(entry)?.displayName,
      single: summarizeToolGroup([entry]).summary,
      repeated: summarizeToolGroup([entry, { ...entry, id: "guides-2" }]).summary,
    }).toEqual({
      row: "Started writing review guides",
      single: "Started writing review guides",
      repeated: "Started writing review guides 2 times",
    });
  });

  it("describes delegated-task cancellation as an ongoing action then a request", () => {
    const entry = { label: "T3-code.task_cancel" };
    expect(
      (["inProgress", "completed"] as const).map(
        (toolLifecycleStatus) =>
          resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus })?.displayName,
      ),
    ).toEqual(["Canceling a delegated task", "Requested cancellation of a delegated task"]);
  });

  it("summarizes workflow stop targets separately from their parent thread", () => {
    const entry = {
      id: "workflow-stop",
      createdAt: "2026-10-07T00:00:00.000Z",
      tone: "tool",
      label: "Custom title",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      toolData: {
        server: "t3-code",
        tool: "t3_workflow_stop",
        arguments: { threadId: "parent", subagentId: "workflow-1" },
        result: {},
      },
    } satisfies WorkLogPresentationEntry;
    expect(
      summarizeToolGroup([
        entry,
        entry,
        {
          ...entry,
          toolData: {
            ...entry.toolData,
            arguments: { threadId: "parent", subagentId: "workflow-2" },
          },
        },
        {
          ...entry,
          toolData: {
            ...entry.toolData,
            tool: "t3_thread_interrupt",
            arguments: { threadId: "parent" },
          },
        },
      ]),
    ).toEqual({
      summary: "Requested stops for 2 workflows and requested interrupts for 1 thread",
      hasFailure: false,
    });
  });

  it("summarizes project tools from MCP arguments and results without claiming failed effects", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "Custom title",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      toolData: {
        server: "t3-code",
        tool: "t3_project_clone",
        arguments: { url: "https://github.com/acme/repo" },
        result: { cwd: "/tmp/repo" },
      },
    };
    const list = { ...entry, toolData: { server: "t3-code", tool: "t3_project_list" } };
    expect(summarizeToolGroup([list, entry])).toEqual({
      summary: "Listed projects 1 time and cloned 1 repository",
      hasFailure: false,
    });
    const failed = {
      ...entry,
      toolData: { toolName: "T3-code.t3_project_clone", rawOutput: { isError: true } },
    };
    expect(summarizeToolGroup([entry, failed])).toEqual({
      summary: "Cloned 1 repository",
      hasFailure: true,
    });
  });

  it("does not summarize a foreign structured identity as T3 work", () => {
    const entry: WorkLogPresentationEntry = {
      id: "foreign",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "t3_project_clone",
      toolLifecycleStatus: "completed",
      toolData: { server: "another-server", tool: "t3_project_clone" },
    };
    expect(summarizeToolGroup([entry]).summary).toBe("Used 1 tool");
  });

  it("shows returned MCP errors as failures even in the live activity row", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "T3-code.t3_project_clone",
      toolLifecycleStatus: "inProgress",
      itemType: "dynamic_tool",
      toolData: { output: { isError: true } },
    };
    expect(resolveWorkEntryToolPresentation(entry)?.displayName).toBe(
      "Failed to clone a repository",
    );
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(true);
    const childFailure = {
      ...entry,
      label: "T3-code.task_status",
      toolLifecycleStatus: "completed" as const,
      toolData: { output: { taskId: "child", status: "failed", summary: "command not found" } },
    };
    expect(workEntryDisplayIndicatesToolFailure(childFailure)).toBe(false);
  });
  it.each(["mcp__t3-code__preview_click", "T3-code.preview_click"])(
    "recognizes browser tool names across providers: %s",
    (label) => {
      expect(resolveWorkEntryToolPresentation({ label })).toEqual({
        displayName: "Clicking in the preview browser",
        icon: "browser",
      });
    },
  );
});

describe("workEntriesViewedImages", () => {
  const read = (
    id: string,
    path: string,
    toolLifecycleStatus: NonNullable<WorkLogPresentationEntry["toolLifecycleStatus"]>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    viewedImagePath: path,
    toolLifecycleStatus,
  });

  it("marks an image pending until a Read of it finishes", () => {
    expect(
      workEntriesViewedImages([
        read("done", "/repo/a.png", "completed"),
        read("running", "/repo/b.png", "inProgress"),
        read("missing", "/repo/c.png", "failed"),
        read("again", "/repo/a.png", "inProgress"),
      ]),
    ).toEqual([
      { path: "/repo/a.png", pending: false },
      { path: "/repo/b.png", pending: true },
    ]);
    expect(
      workEntriesViewedImages([
        read("running", "/repo/b.png", "inProgress"),
        read("done", "/repo/b.png", "completed"),
      ]),
    ).toEqual([{ path: "/repo/b.png", pending: false }]);
  });
});

describe("summarizeToolGroup read counts", () => {
  const read = (id: string, filePath: string, offset?: number): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    toolTitle: "Read",
    toolLifecycleStatus: "completed",
    structuredPayload: {
      id: TurnItemId.make(id),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-27T00:00:00.000Z"),
      type: "dynamic_tool",
      toolName: "Read",
      input: offset === undefined ? { file_path: filePath } : { file_path: filePath, offset },
    },
  });

  it("counts a file read in several chunks once, as edits do", () => {
    expect(
      summarizeToolGroup([
        read("a1", "/repo/src/a.ts"),
        read("a2", "/repo/src/a.ts", 200),
        read("b", "/repo/src/b.ts"),
      ]).summary,
    ).toBe("Read 2 files");
  });
});

describe("summarizeToolGroup follow-on clauses", () => {
  const entry = (id: string, itemType: "command_execution" | "file_search", title: string) =>
    ({
      id,
      createdAt: "2026-11-27T00:00:00.000Z",
      label: title,
      tone: "tool",
      itemType,
      toolTitle: title,
      toolLifecycleStatus: "completed",
    }) satisfies WorkLogPresentationEntry;
  const german: Record<string, string> = {
    "Ran 1 command": "1 Befehl ausgeführt",
    "Searched code 1 time": "Code 1-mal durchsucht",
  };
  const resolve: M = (message, options) => {
    const english = mSource(message, options);
    return (german[String(english)] ?? english) as typeof english;
  };
  const entries = [
    entry("cmd", "command_execution", "ls"),
    entry("find", "file_search", "Searched files"),
  ];

  it("keeps German nouns capitalized after the first clause", () => {
    expect(summarizeToolGroup(entries, resolve, "de-DE").summary).toBe(
      "1 Befehl ausgeführt and Code 1-mal durchsucht",
    );
    expect(summarizeToolGroup(entries, resolve).summary).toBe(
      "1 Befehl ausgeführt and code 1-mal durchsucht",
    );
  });
});
