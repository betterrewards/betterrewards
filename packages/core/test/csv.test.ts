import { describe, expect, it } from "vitest";
import { guessColumns, importErrorsToCsv, parseCsv } from "../src/index";

describe("parseCsv", () => {
  it("parses a plain comma file with CRLF and a trailing newline", () => {
    const parsed = parseCsv("name,email\r\nAda,ada@example.com\r\nGrace,grace@example.com\r\n");
    expect(parsed.headers).toEqual(["name", "email"]);
    expect(parsed.separator).toBe(",");
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { line: 2, cells: ["Ada", "ada@example.com"] },
      { line: 3, cells: ["Grace", "grace@example.com"] },
    ]);
  });

  it("strips a byte order mark and skips trailing empty lines", () => {
    const parsed = parseCsv("﻿name,email\nAda,ada@example.com\n\n\n");
    expect(parsed.headers).toEqual(["name", "email"]);
    expect(parsed.rows).toEqual([{ line: 2, cells: ["Ada", "ada@example.com"] }]);
    expect(parsed.errors).toEqual([]);
  });

  it("handles quoted commas, doubled quotes and newlines inside quotes", () => {
    const parsed = parseCsv('name,note\n"Ada, A.","said ""hi""\nthen left"\nGrace,plain');
    expect(parsed.rows).toEqual([
      { line: 2, cells: ["Ada, A.", 'said "hi"\nthen left'] },
      { line: 4, cells: ["Grace", "plain"] },
    ]);
    expect(parsed.errors).toEqual([]);
  });

  it("detects a semicolon separator from the header", () => {
    const parsed = parseCsv("name;email;rate\nAda;ada@example.com;20,5");
    expect(parsed.separator).toBe(";");
    expect(parsed.headers).toEqual(["name", "email", "rate"]);
    expect(parsed.rows).toEqual([{ line: 2, cells: ["Ada", "ada@example.com", "20,5"] }]);
  });

  it("detects a tab separator from the header", () => {
    const parsed = parseCsv("name\temail\nAda\tada@example.com");
    expect(parsed.separator).toBe("\t");
    expect(parsed.rows).toEqual([{ line: 2, cells: ["Ada", "ada@example.com"] }]);
  });

  it("reports rows with the wrong number of columns by their real line", () => {
    const parsed = parseCsv(
      'name,email\n"Ada\nLovelace",ada@example.com\nGrace\nAlan,alan@example.com',
    );
    expect(parsed.rows).toEqual([
      { line: 2, cells: ["Ada\nLovelace", "ada@example.com"] },
      { line: 5, cells: ["Alan", "alan@example.com"] },
    ]);
    expect(parsed.errors).toEqual([
      { line: 4, message: "Expected 2 columns, found 1", cells: ["Grace"] },
    ]);
  });

  it("reports an unterminated quote instead of guessing", () => {
    const parsed = parseCsv('name,email\n"Ada,ada@example.com');
    expect(parsed.rows).toEqual([]);
    expect(parsed.errors).toEqual([
      { line: 2, message: "Unterminated quoted cell", cells: ["Ada,ada@example.com"] },
    ]);
  });

  it("keeps empty cells and trims only the headers", () => {
    const parsed = parseCsv(" name , email , code \nAda,,");
    expect(parsed.headers).toEqual(["name", "email", "code"]);
    expect(parsed.rows).toEqual([{ line: 2, cells: ["Ada", "", ""] }]);
  });

  it("parses an empty file to no headers", () => {
    expect(parseCsv("").headers).toEqual([]);
    expect(parseCsv("\n\n").headers).toEqual([]);
  });
});

describe("guessColumns", () => {
  const headers = ["Full Name", "E-mail Address", "REF_CODE", "customer id"];

  it("matches headings to fields by their aliases, ignoring case and punctuation", () => {
    const found = guessColumns(headers, [
      { field: "email", aliases: ["email", "e-mail"] },
      { field: "name", aliases: ["name", "full name"] },
      { field: "codes", aliases: ["code", "referral code"] },
    ]);
    expect(Object.fromEntries(found)).toEqual({ email: 1, name: 0, codes: 2 });
  });

  it("gives every field its word-for-word heading before any partial match", () => {
    const wanted = [
      { field: "codes", aliases: ["codes", "code"] },
      { field: "discountCodes", aliases: ["discount_codes"] },
    ];
    expect(Object.fromEntries(guessColumns(["discount_codes", "codes"], wanted))).toEqual({
      codes: 1,
      discountCodes: 0,
    });
    // Alone, the discount column is not mistaken for the referral codes either.
    expect(Object.fromEntries(guessColumns(["discount_codes"], wanted))).toEqual({
      discountCodes: 0,
    });
  });

  it("does not guess when nothing looks like the field, or only a near miss of an exact one", () => {
    expect(guessColumns(headers, [{ field: "rate", aliases: ["commission", "rate"] }]).size).toBe(
      0,
    );
    const commission = { field: "commission", aliases: ["commission"], exactOnly: true };
    expect(guessColumns(["unpaid_commission"], [commission]).size).toBe(0);
    expect(guessColumns(["Commission %"], [commission]).get("commission")).toBe(0);
  });
});

describe("importErrorsToCsv", () => {
  it("writes the line, the reason and the original cells, formula-safe", () => {
    const csv = importErrorsToCsv(
      ["name", "email"],
      [
        {
          line: 3,
          message: "Taken",
          cells: ['=HYPERLINK("http://evil")', "+cmd@example.com"],
        },
        { line: 4, message: "Bad code", cells: ["@handle", "\tTabbed"] },
      ],
    );
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("line,error,name,email");
    expect(lines[1]).toBe(`3,Taken,"'=HYPERLINK(""http://evil"")",'+cmd@example.com`);
    expect(lines[2]).toBe("4,Bad code,'@handle,'\tTabbed");
    expect(lines.at(-1)).toBe("");
  });
});
