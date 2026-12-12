import { describe, expect, it } from "vite-plus/test";

import { sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeThreadTitle", () => {
  it.each([
    { raw: '"Fix login redirect"', expected: "Fix login redirect" },
    { raw: `"Fix user's login"`, expected: "Fix user's login" },
    { raw: "Explain `vp check`", expected: "Explain `vp check`" },
    { raw: '"Open in" menu ignores Finder', expected: '"Open in" menu ignores Finder' },
    { raw: 'Rename "foo" to "bar"', expected: 'Rename "foo" to "bar"' },
    { raw: '"Open in" ignores "Finder"', expected: '"Open in" ignores "Finder"' },
    { raw: '  """   """  ', expected: "New thread" },
    { raw: `'"'`, expected: '"' },
  ])("unwraps only a quote pair around the whole title: $raw", ({ raw, expected }) => {
    expect(sanitizeThreadTitle(raw)).toBe(expected);
  });

  it.each([
    { name: "a split surrogate pair", prefixLength: 116, character: "🚀", retained: "" },
    { name: "a complete surrogate pair", prefixLength: 115, character: "🚀", retained: "🚀" },
    { name: "a BMP character", prefixLength: 116, character: "界", retained: "界" },
  ])("truncates without splitting $name", ({ prefixLength, character, retained }) => {
    const prefix = "a".repeat(prefixLength);
    const title = `${prefix}${character} more`;

    expect(sanitizeThreadTitle(title)).toBe(`${prefix}${retained}...`);
  });
  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});
