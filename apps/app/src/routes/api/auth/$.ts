import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { CLIENT_IP_HEADER } from "~/server/auth/auth";
import { getContext } from "~/server/context";
import { clientIp } from "~/server/http";

// better-auth: magic link sign-in, Google OAuth callback, session and sign-out.
// The client IP (socket, or X-Forwarded-For only with TRUST_PROXY) is passed in a header we
// overwrite, so better-auth's per-IP rate limit cannot be spoofed by the caller.
const handler = async ({ request }: { request: Request }) => {
  const ctx = getContext();
  const headers = new Headers(request.headers);
  headers.set(CLIENT_IP_HEADER, clientIp(request, ctx.env.TRUST_PROXY, getRequestIP()));
  // Rebuilt from its parts: the server's request object is not a WHATWG Request that
  // `new Request(request, init)` can clone.
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return ctx.auth.handler(
    new Request(request.url, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
    }),
  );
};

export const Route = createFileRoute("/api/auth/$")({
  server: { handlers: { GET: handler, POST: handler } },
});
