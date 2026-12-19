import type { SupportedLanguage } from "@t3tools/client-runtime/i18n";
import * as Effect from "effect/Effect";
import { initializeGT, setLocale } from "gt-i18n";

/**
 * `m` resolves a `msg()` message in the active UI language at call time. Pass numbers as strings
 * so nothing reformats them (a PID of 12345 would print "12,345"). This module also sets up
 * GT so English renders before a language is applied.
 */
export { m, onLocaleChange } from "gt-i18n";

const DEFAULT_LOCALE = "en";

// English is the source text and loads nothing. Keep the keys in step with gt.config.json.
const CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  de: () => import("./translations/de.json", { with: { type: "json" } }),
  es: () => import("./translations/es.json", { with: { type: "json" } }),
  fr: () => import("./translations/fr.json", { with: { type: "json" } }),
  ja: () => import("./translations/ja.json", { with: { type: "json" } }),
  ko: () => import("./translations/ko.json", { with: { type: "json" } }),
  pl: () => import("./translations/pl.json", { with: { type: "json" } }),
  "pt-BR": () => import("./translations/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("./translations/ru.json", { with: { type: "json" } }),
  sv: () => import("./translations/sv.json", { with: { type: "json" } }),
  zh: () => import("./translations/zh.json", { with: { type: "json" } }),
};

// Sets GT up before it returns its promise, which only waits for the starting locale's catalog.
void initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [DEFAULT_LOCALE, ...Object.keys(CATALOGS)],
  loadTranslations: async (locale) => (await CATALOGS[locale]!()).default,
});

export const applyLanguage = Effect.fn("desktop.i18n.applyLanguage")(function* (
  locale: SupportedLanguage,
) {
  yield* Effect.promise(() => setLocale(locale));
});
