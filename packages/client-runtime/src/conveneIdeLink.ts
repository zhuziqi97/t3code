import type { ConveneProjectConfiguration, ConveneStatus } from "@t3tools/contracts/convene";
import type { ConveneIdeRequest } from "@t3tools/contracts/conveneIde";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { workspaceRelativeFilePath, normalizeProjectPathForComparison } from "@t3tools/shared/path";

type IdeFile = Extract<ConveneIdeRequest, { workspaceKey: string }>["file"];

export function conveneIdeLink(input: {
  status: ConveneStatus;
  configuration: ConveneProjectConfiguration;
  projectId: ProjectId;
  workspacePath: string;
  file?: IdeFile;
  mountedOrigin?: string;
  mountedBasePath?: string;
}): string | null {
  const { status, configuration } = input;
  if (
    status.phase !== "online" ||
    !status.runnerId ||
    !status.baseUrl ||
    configuration.runner_id !== status.runnerId ||
    configuration.project.native_project_id !== input.projectId
  )
    return null;
  const workspace = configuration.targets.find(
    (target) =>
      target.availability === "AVAILABLE" &&
      target.path !== null &&
      normalizeProjectPathForComparison(target.path) ===
        normalizeProjectPathForComparison(input.workspacePath),
  );
  if (!workspace) return null;
  // Mounted clients keep the entry they are already using, including LAN versus public access.
  const base = new URL(input.mountedOrigin ?? status.baseUrl);
  const mountRoot = input.mountedBasePath?.match(/^(.*)\/(?:clients|client-web)\//)?.[1];
  const url = new URL(
    `${mountRoot ?? base.pathname.replace(/\/+$/, "")}/clients/${encodeURIComponent(status.runnerId)}/ide`,
    base,
  );
  url.searchParams.set("projectId", input.projectId);
  url.searchParams.set("workspaceKey", workspace.native_workspace_key);
  if (input.file) {
    url.searchParams.set("file", input.file.relativePath);
    if (input.file.line !== undefined) url.searchParams.set("line", String(input.file.line));
    if (input.file.column !== undefined) url.searchParams.set("column", String(input.file.column));
  }
  return url.href;
}

export function conveneIdeFileTarget(
  workspacePath: string,
  targetPath: string,
  isFile: boolean,
): { file?: IdeFile } | null {
  const { path, line, column } = splitFilePathPosition(targetPath);
  const relativePath = workspaceRelativeFilePath(path, workspacePath);
  if (relativePath === null) return null;
  return isFile && relativePath !== "."
    ? {
        file: {
          relativePath,
          ...(line !== undefined ? { line } : {}),
          ...(column !== undefined ? { column } : {}),
        },
      }
    : {};
}
