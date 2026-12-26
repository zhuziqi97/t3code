import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { LegendListRef } from "@legendapp/list/react-native";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import type { HomeProjectScope } from "../home/homeThreadList";

export interface ThreadListReveal extends ScopedProjectRef {
  readonly threadKey: string;
}

const threadListRevealAtom = Atom.make<ThreadListReveal | null>(null).pipe(Atom.keepAlive);

export function recordThreadListReveal(reveal: ThreadListReveal | null) {
  appAtomRegistry.set(threadListRevealAtom, reveal);
}

export function useThreadListReveal(input: {
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectScope: HomeProjectScope | null;
  readonly clearEnvironment: () => void;
  readonly clearProject: () => void;
  readonly closeSearch: () => void;
}) {
  const reveal = useAtomValue(threadListRevealAtom);
  const applied = useRef<ThreadListReveal | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- adapts the list's filters to a verified thread navigation
  useLayoutEffect(() => {
    if (reveal === null || applied.current === reveal) return;
    applied.current = reveal;
    if (
      input.selectedEnvironmentId !== null &&
      input.selectedEnvironmentId !== reveal.environmentId
    ) {
      input.clearEnvironment();
    }
    if (
      input.selectedProjectScope !== null &&
      !input.selectedProjectScope.projectRefs.some(
        (ref) => ref.environmentId === reveal.environmentId && ref.projectId === reveal.projectId,
      )
    ) {
      input.clearProject();
    }
    input.closeSearch();
  }, [input, reveal]);
  return reveal;
}

export function useScrollToRevealedThread(input: {
  readonly reveal: ThreadListReveal | null;
  readonly threadKey: string | null;
  readonly visible: boolean;
  readonly items: ReadonlyArray<{ readonly key: string }>;
  readonly listRef: RefObject<LegendListRef | null>;
}) {
  const { reveal, threadKey, visible, items, listRef } = input;
  const handled = useRef<ThreadListReveal | null>(null);
  const scroll = () => {
    if (reveal === null || handled.current === reveal || !visible || threadKey === null) return;
    const list = listRef.current;
    if (list === null) return;
    const key = `list-thread:${threadKey}`;
    const index = items.findIndex((item) => item.key === key);
    const state = list.getState();
    if (index < 0 || state.end < 0 || state.indexByKey(key) !== index) return;
    handled.current = reveal;
    if (index < state.start || index > state.end) {
      void list.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls after the target row is committed and the list is visible
  useEffect(scroll, [scroll]);
  return scroll;
}
