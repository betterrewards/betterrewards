/**
 * An uploaded picture anyone may see (the logo, the product's images). Its address carries the
 * file's hash in `v`, so a match can be kept for good; without one it is asked for again soon.
 */
export async function publicImageResponse(
  request: Request,
  image: { mimeType: string; hash: string },
  load: () => Promise<Buffer<ArrayBuffer> | null>,
): Promise<Response | null> {
  const etag = `"${image.hash}"`;
  const version = new URL(request.url).searchParams.get("v");
  const headers = {
    etag,
    "cache-control":
      version === image.hash ? "public, max-age=31536000, immutable" : "public, max-age=300",
    "cross-origin-resource-policy": "cross-origin",
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  const bytes = await load();
  if (!bytes) return null;
  return new Response(bytes, {
    headers: {
      ...headers,
      "content-type": image.mimeType,
      "content-length": String(bytes.byteLength),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
