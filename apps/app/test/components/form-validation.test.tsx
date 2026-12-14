import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FormValidation, withScheme } from "~/components/form-validation";
import { renderWithIntl } from "./render";

describe("withScheme", () => {
  it.each([
    ["acme.com", "https://acme.com"],
    [" www.acme.com/pricing?x=1 ", "https://www.acme.com/pricing?x=1"],
    ["https://acme.com", "https://acme.com"],
    ["http://acme.com", "http://acme.com"],
    ["mailto:a@b.com", "mailto:a@b.com"],
    ["not a domain", "not a domain"],
    ["localhost", "localhost"],
    ["", ""],
    ["   ", "   "],
  ])("%j -> %j", (input, expected) => {
    expect(withScheme(input)).toBe(expected);
  });
});

describe("FormValidation", () => {
  it("adds https:// when a URL field loses focus with a bare domain", async () => {
    const { user } = renderWithIntl(
      <>
        <FormValidation />
        <label>
          Website <input type="url" aria-label="Website" />
        </label>
      </>,
    );
    const input = screen.getByLabelText("Website");
    await user.type(input, "acme.com");
    await user.tab();
    expect(input).toHaveValue("https://acme.com");
  });

  it("does not rewrite an already-schemed URL on blur", async () => {
    const { user } = renderWithIntl(
      <>
        <FormValidation />
        <label>
          Website <input type="url" aria-label="Website" />
        </label>
      </>,
    );
    const input = screen.getByLabelText("Website");
    await user.type(input, "https://acme.com");
    await user.tab();
    expect(input).toHaveValue("https://acme.com");
  });

  it("clears custom validity as soon as the input changes", async () => {
    const { user } = renderWithIntl(
      <>
        <FormValidation />
        <label>
          Email <input type="email" required aria-label="Email" />
        </label>
      </>,
    );
    const input = screen.getByLabelText<HTMLInputElement>("Email");
    input.setCustomValidity("stale");
    expect(input.validationMessage).toBe("stale");
    await user.type(input, "a");
    expect(input.validationMessage).not.toBe("stale");
  });

  it("sets a localized message for a missing required value on invalid", async () => {
    renderWithIntl(
      <>
        <FormValidation />
        <form>
          <label>
            Email <input type="email" required aria-label="Email" />
          </label>
          <button type="submit">Submit</button>
        </form>
      </>,
    );
    const input = screen.getByLabelText<HTMLInputElement>("Email");
    input.dispatchEvent(new Event("invalid", { bubbles: true, cancelable: true }));
    expect(input.validationMessage.length).toBeGreaterThan(0);
    expect(input.validationMessage).toContain("fill");
  });
});
