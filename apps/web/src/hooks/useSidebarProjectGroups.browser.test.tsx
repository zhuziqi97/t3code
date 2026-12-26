import { RegistryContext } from "@effect/atom-react";
import type * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";

const state = vi.hoisted(() => ({
  projects: [] as Project[],
  sort: "updated_at",
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
  useQuietThreadShells: () => [],
  useDelegatedUnderParent: () => new Set<string>(),
}));
vi.mock(import("../state/projects"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      projectsAtom: Atom.make<ReadonlyArray<Project>>([]),
    },
  };
});
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [{ environmentId: "local", label: "Local" }]) as never,
  usePrimaryEnvironmentId: (() => "local") as never,
}));
vi.mock(import("./useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((select: (settings: unknown) => unknown) =>
    select({
      sidebarProjectSortOrder: state.sort,
      sidebarProjectGroupingMode: "separate",
      sidebarProjectGroupingOverrides: {},
    })) as never,
}));

import { useSidebarProjectGroups } from "./useSidebarProjectGroups";
import { environmentProjects } from "../state/projects";

const projectsAtom = environmentProjects.projectsAtom as Atom.Writable<ReadonlyArray<Project>>;

function ProjectOrderFixture() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ProjectOrder />
    </RegistryContext.Provider>
  );
}

function ProjectOrder() {
  const groups = useSidebarProjectGroups();
  return (
    <ol>
      {groups.map((group) => (
        <li key={group.projectKey}>{group.displayName}</li>
      ))}
    </ol>
  );
}
function project(id: string, createdAt: string): Project {
  return {
    environmentId: EnvironmentId.make("local"),
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/mock/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt,
    updatedAt: createdAt,
  };
}
function setup() {
  state.projects = [
    project("a", "2026-10-20T00:00:00.000Z"),
    project("b", "2026-10-21T00:00:00.000Z"),
  ];
  appAtomRegistry.set(projectsAtom, state.projects);
  useUiStateStore.setState({ projectOrder: state.projects.map(getProjectOrderKey) });
  state.sort = "updated_at";
}

it("keeps saved manual project order despite an old activity-sort setting and reconnect ordering", async () => {
  setup();
  await using screen = await render(<ProjectOrderFixture />);
  const order = () => [...screen.container.querySelectorAll("li")].map((item) => item.textContent);
  expect(order()).toEqual(["a", "b"]);
  state.projects = state.projects
    .map((entry) => ({ ...entry, updatedAt: "2026-10-22T10:00:00.000Z" }))
    .toReversed();
  await screen.rerender(<ProjectOrderFixture />);
  expect(order()).toEqual(["a", "b"]);
  await act(() =>
    useUiStateStore.setState((current) => ({ projectOrder: current.projectOrder.toReversed() })),
  );
  await screen.rerender(<ProjectOrderFixture />);
  expect(order()).toEqual(["b", "a"]);
  state.sort = "created_at";
  await screen.rerender(<ProjectOrderFixture />);
  expect(order()).toEqual(["b", "a"]);
});

it("honors creation and activity sorting for projects without a saved manual order", async () => {
  setup();
  useUiStateStore.setState({ projectOrder: [] });
  state.sort = "created_at";
  await using screen = await render(<ProjectOrderFixture />);
  const order = () => [...screen.container.querySelectorAll("li")].map((item) => item.textContent);
  expect(order()).toEqual(["b", "a"]);
  state.projects = state.projects
    .toReversed()
    .map((entry) => ({ ...entry, updatedAt: "2026-10-22T12:00:00.000Z" }));
  await screen.rerender(<ProjectOrderFixture />);
  expect(order()).toEqual(["b", "a"]);
  state.sort = "updated_at";
  appAtomRegistry.set(projectsAtom, state.projects);
  await screen.rerender(<ProjectOrderFixture />);
  expect(order()).toEqual(["a", "b"]);
});
