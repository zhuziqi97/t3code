import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { createMarkdownRenderer } from "./markdownRenderer";
import { markdownUrlTransform } from "./markdownUrlTransform";

// Visible in the markup, so every URL attribute must pass through it.
const urlTransform = (url: string) => `${url}#seen`;

describe("createMarkdownRenderer", () => {
  const options = {
    markdown: { math: false, breaks: false, escapeHtml: false, insights: false, extensions: {} },
    components: {},
    urlTransform,
  };
  const renderer = createMarkdownRenderer(options);
  const render = (text: string) => renderer.element(renderer.parse(text));
  const renderAndRemember = (text: string) => {
    const entry = renderer.parse(text);
    renderer.remember(entry);
    return renderer.element(entry);
  };

  it("passes every URL attribute through the transform", () => {
    const html = renderToStaticMarkup(
      render('![shot](./shot.png) and [a link](https://example.com "t") and <img src="b.png">'),
    );
    expect(html).toContain('src="./shot.png#seen"');
    expect(html).toContain('href="https://example.com#seen"');
    expect(html).toContain('src="b.png#seen"');
  });

  it("preserves Convene issue and comment links through the final chat URL transform", () => {
    const issue = "convene://issues/zzq/software-factory/convene/313";
    const comment = `${issue}/comments/10`;
    const renderChatLinks = createMarkdownRenderer({
      markdown: { math: false, breaks: false, escapeHtml: false, insights: false, extensions: {} },
      components: {},
      urlTransform: markdownUrlTransform,
    });
    const html = renderToStaticMarkup(
      renderChatLinks.element(
        renderChatLinks.parse(
          `[Issue](<${issue}>) [Comment](<${comment}>) [Web](https://example.com) [Blocked](<javascript:alert(1)>)`,
        ),
      ),
    );
    expect(html).toContain(`href="${issue}"`);
    expect(html).toContain(`href="${comment}"`);
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain("javascript:");
  });

  it("reuses a remembered message's element", () => {
    const element = renderAndRemember("# Title\n\nText with `code` and **bold**.");
    expect(render("# Title\n\nText with `code` and **bold**.")).toBe(element);
  });

  it("adds speech offsets only when requested", () => {
    const text = "- Item";
    const withSpeech = createMarkdownRenderer({
      ...options,
      markdown: { ...options.markdown, speechOffsets: true },
    });
    expect(renderToStaticMarkup(render(text))).not.toContain("data-speech-");
    const html = renderToStaticMarkup(withSpeech.element(withSpeech.parse(text)));
    expect(html).toContain('data-speech-start="0"');
    expect(html).toContain('data-speech-end="6"');
  });
});
