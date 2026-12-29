// The product description's markup: a small part of Markdown, read into plain data and rendered
// as React elements, so nothing an owner types can become HTML. Everything else is text.
//   ## Heading      - item      1. item      **bold**      [words](https://example.com)
// A line break stays a line break, and an empty line starts a new paragraph. The hosted
// directory reads the same text from the Admin API with the same rules.

export type RichInline =
  | { type: "text" | "strong"; text: string }
  | { type: "link"; text: string; href: string };

export type RichBlock =
  | { type: "heading"; content: RichInline[] }
  | { type: "list"; ordered: boolean; items: RichInline[][] }
  | { type: "paragraph"; lines: RichInline[][] };

const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

function parseInline(source: string): RichInline[] {
  const parts: RichInline[] = [];
  let end = 0;
  for (const match of source.matchAll(INLINE)) {
    if (match.index > end) parts.push({ type: "text", text: source.slice(end, match.index) });
    const [whole, strong, label, href] = match;
    if (strong !== undefined) parts.push({ type: "strong", text: strong });
    else parts.push({ type: "link", text: label ?? "", href: href ?? "" });
    end = match.index + whole.length;
  }
  if (end < source.length) parts.push({ type: "text", text: source.slice(end) });
  return parts;
}

export function parseRichText(source: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  /** The block the next line may continue; an empty line ends it. */
  let open: RichBlock | null = null;
  const start = (block: RichBlock) => {
    blocks.push(block);
    open = block;
  };
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.trim();
    const current = open as RichBlock | null;
    if (!line) {
      open = null;
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line)?.[1];
    if (heading) {
      blocks.push({ type: "heading", content: parseInline(heading) });
      open = null;
      continue;
    }
    const bullet = /^[-*•]\s+(.+)$/.exec(line)?.[1];
    const item = bullet ?? /^\d{1,3}[.)]\s+(.+)$/.exec(line)?.[1];
    if (item) {
      const ordered = bullet === undefined;
      if (current?.type === "list" && current.ordered === ordered) {
        current.items.push(parseInline(item));
      } else {
        start({ type: "list", ordered, items: [parseInline(item)] });
      }
      continue;
    }
    if (current?.type === "paragraph") current.lines.push(parseInline(line));
    else start({ type: "paragraph", lines: [parseInline(line)] });
  }
  return blocks;
}

const words = (inline: RichInline[]) => inline.map((part) => part.text).join("");

/** The first paragraph without markup, for places with room for a sentence or two. */
export function richTextSummary(source: string | null, max = 200): string {
  const first = parseRichText(source ?? "").find((block) => block.type === "paragraph");
  const text = first?.type === "paragraph" ? first.lines.map(words).join(" ").trim() : "";
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : undefined)}…`;
}
