import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InlineJoinSignIn } from "~/components/public-program";
import { renderWithIntl } from "./render";

type SocialInput = { provider: string; callbackURL: string; errorCallbackURL: string };
const mocks = vi.hoisted(() => ({
  social: vi.fn<(input: SocialInput) => Promise<{ error: null }>>(async () => ({ error: null })),
}));
vi.mock("~/lib/auth-client", () => ({ authClient: { signIn: { social: mocks.social } } }));

const page = (onlyOidc: string | null) => (
  <InlineJoinSignIn
    callbackURL="/join/acme#apply"
    googleEnabled={false}
    onlyOidc={onlyOidc}
    autoApprove
  />
);

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/join/acme");
});

describe("InlineJoinSignIn with OIDC_ONLY", () => {
  it("offers the provider alone, and comes back to the application", async () => {
    const { user } = renderWithIntl(page("Example"));
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continue with Example" }));
    expect(mocks.social).toHaveBeenCalledWith({
      provider: "oidc",
      callbackURL: "/join/acme#apply",
      errorCallbackURL: "/join/acme?error=sso#apply",
    });
  });

  it("says so when the sign-in failed", () => {
    window.history.replaceState(null, "", "/join/acme?error=sso");
    renderWithIntl(page("Example"));
    expect(screen.getByText(/did not work.*verified at Example/)).toBeVisible();
  });

  it("keeps the email form otherwise", () => {
    renderWithIntl(page(null));
    expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
  });
});
