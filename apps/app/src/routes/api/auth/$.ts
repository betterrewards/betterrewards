import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";

// better-auth: magic link sign-in, Google OAuth callback, session and sign-out.
const handler = ({ request }: { request: Request }) => getContext().auth.handler(request);

export const Route = createFileRoute("/api/auth/$")({
  server: { handlers: { GET: handler, POST: handler } },
});
