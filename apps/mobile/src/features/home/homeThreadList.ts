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
