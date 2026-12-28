import type { HomeProjectScope } from "@t3tools/client-runtime/state/home-project-scopes";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export {
  buildHomeProjectScopes,
  findHomeProjectScope,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

export function projectFolderEnvironmentLabels(
  folders: ReadonlyArray<{ readonly key: string }> | null | undefined,
  scopeByKey: ReadonlyMap<string, HomeProjectScope>,
  environmentLabelsById: ReadonlyMap<EnvironmentId, string>,
): ReadonlyMap<string, string> {
  const scopesByTitle = new Map<string, HomeProjectScope[]>();
  for (const folder of folders ?? []) {
    const scope = scopeByKey.get(folder.key);
    if (!scope) continue;
    const sameTitle = scopesByTitle.get(scope.title);
    if (sameTitle) sameTitle.push(scope);
    else scopesByTitle.set(scope.title, [scope]);
  }

  const labelsByFolder = new Map<string, string>();
  for (const scopes of scopesByTitle.values()) {
    if (scopes.length < 2) continue;
    const environments = new Set(
      scopes.flatMap((scope) => scope.projectRefs.map((ref) => ref.environmentId)),
    );
    if (environments.size < 2) continue;
    for (const scope of scopes) {
      const members = new Set(scope.projectRefs.map((ref) => ref.environmentId));
      const labels = [...members].map((id) => environmentLabelsById.get(id));
      if (labels.length > 0 && labels.every(Boolean)) {
        labelsByFolder.set(scope.key, labels.join(" · "));
      }
    }
  }
  return labelsByFolder;
}

// Split merged folders before resolving the + action so even an offline checkout
// can never redirect creation to a different computer.
export function machineProjectFolders(
  scopes: ReadonlyArray<HomeProjectScope>,
  machines: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  selectedEnvironmentId: EnvironmentId | null,
  filterActive: boolean,
  collapsedKeys: ReadonlySet<string>,
) {
  const headers = new Map<string, EnvironmentId>();
  const projectsByMachine = new Map<EnvironmentId, HomeProjectScope[]>();
  for (const { environmentId } of machines) {
    if (selectedEnvironmentId === null || selectedEnvironmentId === environmentId) {
      projectsByMachine.set(environmentId, []);
    }
  }
  for (const scope of scopes) {
    for (const id of new Set(scope.projectRefs.map((ref) => ref.environmentId))) {
      const bucket = projectsByMachine.get(id);
      if (!bucket) continue;
      const projects = scope.projects.filter((project) => project.environmentId === id);
      const representative = projects[0];
      if (!representative) continue;
      bucket.push({
        ...scope,
        key: JSON.stringify(["machine-project", id, scope.key]),
        projects,
        representative,
        archived: projects.every((project) => project.archivedAt != null),
        projectRefs: scope.projectRefs.filter((ref) => ref.environmentId === id),
      });
    }
  }
  const groups: Array<{
    key: string;
    memberProjectRefs: HomeProjectScope["projectRefs"];
    keepEmpty: boolean;
  }> = [];
  const scopeByKey = new Map<string, HomeProjectScope>();
  for (const [id, projects] of projectsByMachine) {
    if (filterActive && projects.length === 0) continue;
    const key = `machine:${id}`;
    headers.set(key, id);
    groups.push({ key, memberProjectRefs: [], keepEmpty: true });
    if (collapsedKeys.has(key)) continue;
    for (const scope of projects) {
      scopeByKey.set(scope.key, scope);
      groups.push({
        key: scope.key,
        memberProjectRefs: scope.projectRefs,
        keepEmpty: filterActive || (!scope.archived && !scope.representative.isScratch),
      });
    }
  }
  return { headers, groups, scopeByKey };
}
