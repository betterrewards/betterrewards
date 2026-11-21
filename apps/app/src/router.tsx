import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

// Called once in the browser and once per server request, so router state is never shared.
export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
