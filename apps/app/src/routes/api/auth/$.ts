import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { CLIENT_IP_HEADER } from "~/server/auth/auth";
import { getContext } from "~/server/context";
import { BodyTooLargeError, clientIp, errorResponse, readBodyBytes } from "~/server/http";

const MAX_AUTH_BODY_BYTES = 64 * 1024;

// better-auth: magic link sign-in, Google OAuth callback, session and sign-out.
// The client IP (socket, or X-Forwarded-For only with TRUST_PROXY) is passed in a header we
// overwrite, so better-auth's per-IP rate limit cannot be spoofed by the caller.
const handler = async ({ request }: { request: Request }) => {
  const ctx = getContext();
  const headers = new Headers(request.headers);
  headers.set(
    CLIENT_IP_HEADER,
    clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS),
  );
  // Rebuilt from its parts: the server's request object is not a WHATWG Request that
  // `new Request(request, init)` can clone.
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (hasBody) {
    try {
      body = await readBodyBytes(request, MAX_AUTH_BODY_BYTES);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return errorResponse(413, "payload_too_large", "Request body too large");
      }
      throw error;
    }
  }
  return ctx.auth.handler(
    new Request(request.url, {
      method: request.method,
      headers,
      body,
    }),
  );
};

export const Route = createFileRoute("/api/auth/$")({
  server: { handlers: { GET: handler, POST: handler } },
});
