import { isAbsolutePath } from "@t3tools/shared/path";

const titleGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Find the first code-unit offset after context envelopes injected into a Codex message. */
function skipLeadingCodexContext(text: string): number {
  const contextTags = [
    "recommended_plugins",
    "environment_context",
    "user_instructions",
    "codex_internal_context",
    "external_codex_apps_open_page",
    "in-app-browser-context",
    "system-reminder",
    "image",
    "user_action",
  ];
  let offset = 0;
  const skipWhitespace = () => {
    while (offset < text.length && /\s/.test(text[offset] ?? "")) offset += 1;
  };

  skipWhitespace();
  while (offset < text.length) {
    let removedContext = false;
    for (const tag of contextTags) {
      const openingTag = text.slice(offset).match(new RegExp(`^<${tag}(?:\\s[^>]*|)>`))?.[0];
      if (openingTag === undefined) continue;
      const closingTag = `</${tag}>`;
      const closingOffset = text.indexOf(closingTag, offset + openingTag.length);
      if (closingOffset === -1) return offset;
      offset = closingOffset + closingTag.length;
      skipWhitespace();
      removedContext = true;
      break;
    }
    if (removedContext) continue;

    const agentsHeading = "# AGENTS.md instructions";
    const agentsHeadingEnd = offset + agentsHeading.length;
    if (
      text.startsWith(agentsHeading, offset) &&
      (agentsHeadingEnd === text.length || /\s/.test(text[agentsHeadingEnd] ?? ""))
    ) {
      const headingEnd = text.indexOf("\n", offset);
      if (headingEnd === -1) return text.length;
      offset = headingEnd + 1;
      skipWhitespace();
      const openingTag = "<INSTRUCTIONS>";
      if (text.startsWith(openingTag, offset)) {
        const closingTag = "</INSTRUCTIONS>";
        const closingOffset = text.indexOf(closingTag, offset + openingTag.length);
        if (closingOffset === -1) return text.length;
        offset = closingOffset + closingTag.length;
        skipWhitespace();
      }
      continue;
    }
    const requestHeading = "## My request for Codex:";
    if (text.startsWith(requestHeading, offset)) {
      const headingEnd = offset + requestHeading.length;
      if (headingEnd === text.length || text[headingEnd] === "\n" || text[headingEnd] === "\r") {
        offset = headingEnd;
        skipWhitespace();
        continue;
      }
    }
    break;
  }
  return offset;
}

const PI_SKILL_BLOCK =
  /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/;

// Pi expands `@file` arguments ahead of the request: text as `<file name="/abs">\n…\n</file>\n`,
// images with an empty body or `[Image …]` hints. Contents are unescaped, so a text file
// ends at its first line that is exactly `</file>`.
const PI_FILE_BLOCK = /<file name="([^"\n]+)">(?:\n[\s\S]*?\n|\[Image[^<]*)?<\/file>(?:\n|$)/y;

function piFilesEnd(text: string): number {
  let end = 0;
  while (true) {
    PI_FILE_BLOCK.lastIndex = end;
    const path = PI_FILE_BLOCK.exec(text)?.[1];
    if (!path || !isAbsolutePath(path)) return end;
    end = PI_FILE_BLOCK.lastIndex;
  }
}

function piRequestText(text: string): string {
  const request = text.slice(piFilesEnd(text));
  const skill = PI_SKILL_BLOCK.exec(request);
  return skill ? skill[2]?.trim() || `/skill:${skill[1]}` : request;
}

export function truncateImportedThreadTitle(text: string): string {
  const lineEnd = text.indexOf("\n");
  const line = lineEnd === -1 ? text : text.slice(0, lineEnd);
  if (line.length <= 100) return line.trim();
  let end = 0;
  for (const { segment, index } of titleGraphemes.segment(line)) {
    if (index + segment.length > 100) break;
    end = index + segment.length;
  }
  return line.slice(0, end).trim();
}

/** Derive a visible title without mistaking Codex-injected context for the user request. */
export function deriveImportedThreadTitle(
  text: string,
  source: "codex" | "claudeAgent" | "pi",
): string | null {
  if (source === "codex" && /^\s*<user_shell_command>/.test(text)) return null;
  const request =
    source === "codex"
      ? text.slice(skipLeadingCodexContext(text))
      : source === "claudeAgent"
        ? text.replace(
            /^(?:\s*(?:<(system-reminder|ide_opened_file|ide_selection)>[\s\S]*?<\/\1>|<project id="chan_[^"\s]+" type="project">(?:[\s\S]*?<\/project>|$)))+/,
            "",
          )
        : piRequestText(text);
  const visibleText = request
    .replace(/^\s*<wake(?:\s[^>]*)?>([\s\S]*?)(?:<\/wake>|$)/, "$1")
    .trimStart();
  const firstLine = truncateImportedThreadTitle(visibleText);
  return firstLine && firstLine.length > 0 ? firstLine : null;
}

/** Recognize only first-line placeholders produced by the old Codex importer. */
export function isLegacyCodexContextTitle(title: string): boolean {
  return (
    /^# AGENTS\.md instructions(?:\s|$)/.test(title) ||
    /^<(?:recommended_plugins|environment_context|user_instructions|system-reminder|in-app-browser-context|codex_internal_context|external_codex_apps_open_page)(?:\s[^>]*|)>$/.test(
      title,
    )
  );
}

/** Repair only importer placeholders, never an ordinary imported or user-supplied name. */
export function isImportedThreadPlaceholderTitle(title: string): boolean {
  return title === "Imported thread" || isLegacyCodexContextTitle(title);
}
