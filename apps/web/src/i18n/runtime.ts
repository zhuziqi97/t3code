import type { SupportedLanguage } from "@t3tools/client-runtime/i18n";
import { setLocale } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";
import { loadActiveMessages, setActiveLocale } from "./messages";

export interface I18nSnapshot {
  readonly locale: string;
  readonly formattingLocale: string | undefined;
}

const listeners = new Set<() => void>();
let snapshot: I18nSnapshot = { locale: DEFAULT_LOCALE, formattingLocale: undefined };
let requestedLocale: { catalogLocale: SupportedLanguage; formattingLocale: string | undefined } = {
  catalogLocale: DEFAULT_LOCALE,
  formattingLocale: undefined,
};

function activateLocale(locale: string): void {
  if (requestedLocale.catalogLocale !== locale) return;
  const { formattingLocale } = requestedLocale;
  if (snapshot.locale === locale && snapshot.formattingLocale === formattingLocale) return;
  snapshot = { locale, formattingLocale };
  setActiveLocale(locale);
  for (const listener of listeners) listener();
}

export function requestLocale(locale: SupportedLanguage): Promise<void> {
  requestedLocale = {
    catalogLocale: locale,
    formattingLocale: locale === "zh" ? "zh-CN" : undefined,
  };
  return whenLocaleReady();
}

/**
 * Resolves once the requested locale's catalog is in GT's cache; immediate for English. GT's
 * provider then renders that locale without a fallback first, so the splash screen is replaced
 * by the app and the language, dates and call-time formatting switch together. A catalog that
 * fails to load still activates: GT renders English and warns.
 */
export function whenLocaleReady(): Promise<void> {
  const locale = requestedLocale.catalogLocale;
  const activate = () => activateLocale(locale);
  return setLocale(locale).then(loadActiveMessages).then(activate, activate);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getI18nSnapshot(): I18nSnapshot {
  return snapshot;
}

export function getFormattingLocale(): string | undefined {
  return snapshot.formattingLocale;
}
