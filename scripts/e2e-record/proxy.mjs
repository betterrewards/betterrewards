// Recording reverse proxy for the live end-to-end runs: forwards every request to the instance
// unchanged and appends each webhook delivery (POST) to a JSON lines file as
// {receivedAt, path, body}. Headers are not recorded (they carry signatures and secrets).
// apps/app/test/recorded/record.ts turns the file into a replay fixture.
//
//   node scripts/e2e-record/proxy.mjs <listen port> <target origin> <out file>
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const [port, target, out] = process.argv.slice(2);
if (!port || !target || !out) {
  console.error("usage: proxy.mjs <listen port> <target origin> <out file>");
  process.exit(2);
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "host"]);

/** Records a delivery and forwards it to the instance. */
async function handle(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const receivedAt = new Date().toISOString();
  const path = new URL(request.url ?? "/", "http://proxy").pathname;
  if (request.method === "POST") {
    appendFileSync(out, `${JSON.stringify({ receivedAt, path, body: body.toString("utf8") })}\n`);
  }
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(([name]) => !HOP_BY_HOP.has(name)),
  );
  try {
    const upstream = await fetch(new URL(request.url ?? "/", target), {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : body,
      redirect: "manual",
    });
    const reply = Buffer.from(await upstream.arrayBuffer());
    const replyHeaders = {};
    upstream.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name) && name !== "content-encoding" && name !== "content-length") {
        replyHeaders[name] = value;
      }
    });
    response.writeHead(upstream.status, replyHeaders);
    response.end(reply);
  } catch (error) {
    response.writeHead(502, { "content-type": "text/plain" });
    response.end(`proxy: ${error instanceof Error ? error.message : String(error)}`);
  }
}

createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error("[proxy]", error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
}).listen(Number(port), "127.0.0.1", () => {
  console.info(`[proxy] :${port} -> ${target}, recording to ${out}`);
});
