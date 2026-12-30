import { describe, expect, it } from "vitest";
import { enteredCode } from "~/server/tracking/clicks";

const read = (entry: string) => enteredCode(entry, "go.example.com");

describe("what the app's code field received", () => {
  it("reads the code from a short link of this instance", () => {
    expect(read("https://go.example.com/alice")).toBe("alice");
    expect(read(" https://GO.example.com/Alice/?br_ch=x ")).toBe("Alice");
    expect(read("go.example.com/alice")).toBe("alice");
  });

  it("reads ?via= from a link to any page", () => {
    expect(read("https://acme.example.com/pricing?via=alice&br_ch=x")).toBe("alice");
    expect(read("acme.example.com?via=alice")).toBe("alice");
  });

  it("leaves codes and other text as they are", () => {
    for (const entry of [
      "ALICE",
      "alice_2",
      "https://other.example.com/alice",
      "https://go.example.com/alice/extra",
      "https://go.example.com/",
      "https://go.example.com/%E0%A4%A",
      "not / a link",
    ]) {
      expect(read(entry)).toBe(entry);
    }
    expect(enteredCode("https://go.example.com/alice", null)).toBe("https://go.example.com/alice");
  });
});
