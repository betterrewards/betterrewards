import { createRouter } from "@tanstack/react-router";
import { ErrorPage, NotFoundPage } from "./components/error-page";
import { routeTree } from "./routeTree.gen";

// Called once in the browser and once per server request, so router state is never shared.
export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultErrorComponent: ErrorPage,
    defaultNotFoundComponent: NotFoundPage,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
