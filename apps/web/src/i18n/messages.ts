import { getMessages, mSource, type M, type Msg } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

export type MessageResolver = M;

export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let activeLocale = DEFAULT_LOCALE as string;
let resolveMessage = mSource;

export function setActiveLocale(locale: string): void {
  activeLocale = locale;
}

export function getActiveLocale(): string {
  return activeLocale;
}

export async function loadActiveMessages(): Promise<void> {
  resolveMessage = await getMessages();
}

export const m: M = (message, values) => resolveMessage(message, values);
