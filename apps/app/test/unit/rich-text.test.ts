import { describe, expect, it } from "vitest";
import { parseAudiences } from "~/lib/product-page";
import { parseRichText, richTextSummary } from "~/lib/rich-text";

const text = (value: string) => ({ type: "text", text: value });

describe("the product description's markup", () => {
  it("reads headings, lists, bold and links", () => {
    expect(
      parseRichText(
        "Reads **every** episode.\n\n## What you get\n- Notes\n- [A map](https://acme.example/map)\n1. First",
      ),
    ).toEqual([
      {
        type: "paragraph",
        lines: [[text("Reads "), { type: "strong", text: "every" }, text(" episode.")]],
      },
      { type: "heading", content: [text("What you get")] },
      {
        type: "list",
        ordered: false,
        items: [
          [text("Notes")],
          [{ type: "link", text: "A map", href: "https://acme.example/map" }],
        ],
      },
      { type: "list", ordered: true, items: [[text("First")]] },
    ]);
  });

  it("keeps the line breaks of texts written before it had markup", () => {
    expect(parseRichText("One line.\r\nAnother.\n\n\nA new paragraph.")).toEqual([
      { type: "paragraph", lines: [[text("One line.")], [text("Another.")]] },
      { type: "paragraph", lines: [[text("A new paragraph.")]] },
    ]);
  });

  it("leaves everything else as text: HTML, and links that are not web addresses", () => {
    for (const source of [
      "<script>alert(1)</script>",
      "[click](javascript:alert(1))",
      "2 * 3 ** 4 #1",
    ]) {
      expect(parseRichText(source)).toEqual([{ type: "paragraph", lines: [[text(source)]] }]);
    }
  });

  it("gives the first paragraph as plain words, cut between words", () => {
    expect(
      richTextSummary("## Title\n\nTurns **podcasts**\ninto [notes](https://a.example)."),
    ).toBe("Turns podcasts into notes.");
    expect(richTextSummary("one two three four", 12)).toBe("one two…");
    expect(richTextSummary(null)).toBe("");
  });
});

describe("audience labels", () => {
  it("are trimmed, once each and at most six", () => {
    expect(parseAudiences(" Founders, students ,, founders，创作者")).toEqual([
      "Founders",
      "students",
      "创作者",
    ]);
    expect(parseAudiences("a,b,c,d,e,f,g")).toHaveLength(6);
  });
});
