// Default security headers for every response (applied by the request middleware in start.ts).

/** The security headers every response gets unless its route already set them. */
export function securityHeaderDefaults(appUrl: string): [string, string][] {
  const defaults: [string, string][] = [
    ["x-frame-options", "DENY"],
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "strict-origin-when-cross-origin"],
    ["permissions-policy", "camera=(), microphone=(), geolocation=()"],
    ["content-security-policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"],
  ];
  try {
    if (new URL(appUrl).protocol === "https:") {
      defaults.push(["strict-transport-security", "max-age=31536000; includeSubDomains"]);
    }
  } catch {
    // An unparsable APP_URL fails elsewhere; skip HSTS here.
  }
  return defaults;
}

/**
 * Adds the missing headers. Some responses have immutable headers (Response.redirect(), or a
 * fetched response passed through); those are copied with the same status, body and headers.
 */
export function withSecurityHeaders(response: Response, defaults: [string, string][]): Response {
  const missing = defaults.filter(([name]) => !response.headers.has(name));
  if (missing.length === 0) return response;
  try {
    for (const [name, value] of missing) response.headers.set(name, value);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    for (const [name, value] of missing) headers.set(name, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}
