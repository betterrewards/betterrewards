import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { CLIENT_IP_HEADER } from "~/server/auth/auth";
import { getContext } from "~/server/context";
import { clientIp } from "~/server/http";

// better-auth: magic link sign-in, Google OAuth callback, session and sign-out.
// The client IP (socket, or X-Forwarded-For only with TRUST_PROXY) is passed in a header we
// overwrite, so better-auth's per-IP rate limit cannot be spoofed by the caller.
const handler = ({ request }: { request: Request }) => {
  const ctx = getContext();
  const headers = new Headers(request.headers);
  headers.set(CLIENT_IP_HEADER, clientIp(request, ctx.env.TRUST_PROXY, getRequestIP()));
  return ctx.auth.handler(new Request(request, { headers }));
};

export const Route = createFileRoute("/api/auth/$")({
  server: { handlers: { GET: handler, POST: handler } },
});
