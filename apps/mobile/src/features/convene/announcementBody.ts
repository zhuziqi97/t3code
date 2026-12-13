import { DomUtils, parseDocument } from "htmlparser2";

type Node = ReturnType<typeof parseDocument>["children"][number];

function render(node: Node): string {
  if (DomUtils.isText(node)) return node.data.replace(/([\\`*_[\]<>|])/g, "\\$1");
  if (!DomUtils.isTag(node)) return "";
  const children = () => node.children.map(render).join("");
  switch (node.name) {
    case "script":
    case "style":
      return "";
    case "h2":
    case "h3":
      return "\n\n## " + children() + "\n\n";
    case "p":
    case "ul":
    case "ol":
    case "table":
      return "\n\n" + children().trim() + "\n\n";
    case "li":
      return (
        "\n" +
        (node.parent && DomUtils.isTag(node.parent) && node.parent.name === "ol" ? "1. " : "- ") +
        children().trim().replaceAll("\n", "\n  ")
      );
    case "strong":
      return "**" + children() + "**";
    case "code":
      return "`" + DomUtils.textContent(node) + "`";
    case "pre":
      return "\n\n```\n" + DomUtils.textContent(node) + "\n```\n\n";
    case "blockquote":
      return "\n> " + children().trim().replaceAll("\n", "\n> ") + "\n";
    case "br":
      return "  \n";
    case "tr": {
      const cells = node.children.filter(DomUtils.isTag);
      const row = "| " + cells.map((cell) => render(cell).trim()).join(" | ") + " |";
      return "\n" + row + (cells[0]?.name === "th" ? "\n|" + " --- |".repeat(cells.length) : "");
    }
    case "a":
      return node.attribs.href && !node.attribs.href.startsWith("#")
        ? "[" + children() + "](" + node.attribs.href + ")"
        : children();
    case "img":
      return "\n\n![" + (node.attribs.alt ?? "") + "](" + node.attribs.src + ")\n\n";
    default:
      return children();
  }
}

export function announcementBody(html: string) {
  const article = DomUtils.findOne((node) => node.name === "article", parseDocument(html).children);
  const prose =
    article && DomUtils.findOne((node) => node.attribs.class === "prose", article.children);
  const body = prose && render(prose).trim();
  if (!body) throw new Error("Missing announcement content");
  return body;
}
