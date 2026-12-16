import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ErrorPage } from "~/components/error-page";
import { SIGN_IN_REQUIRED } from "~/lib/auth-errors";
import { renderWithIntl } from "./render";

/** A page whose loader fails with `message`, and a sign-in page to land on. */
function routerFailingWith(message: string) {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/admin/payouts",
    loader: () => {
      throw new Error(message);
    },
    component: () => <p>payouts</p>,
    errorComponent: ErrorPage,
  });
  const login = createRoute({
    getParentRoute: () => root,
    path: "/login",
    component: () => <p>sign-in page</p>,
  });
  return createRouter({
    routeTree: root.addChildren([page, login]),
    history: createMemoryHistory({ initialEntries: ["/admin/payouts?status=paid"] }),
  });
}

describe("ErrorPage", () => {
  it("sends an ended session to sign in, back to the page after", async () => {
    const router = routerFailingWith(SIGN_IN_REQUIRED);
    renderWithIntl(<RouterProvider router={router} />);
    expect(await screen.findByText("sign-in page")).toBeDefined();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.search).toEqual({ next: "/admin/payouts?status=paid" });
  });

  it("offers a retry for any other failure", async () => {
    const router = routerFailingWith("database away");
    renderWithIntl(<RouterProvider router={router} />);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeDefined();
    expect(router.state.location.pathname).toBe("/admin/payouts");
  });
});
