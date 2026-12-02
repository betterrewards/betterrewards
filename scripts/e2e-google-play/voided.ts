import { appendFileSync } from "node:fs";
import { createGoogleApi, readGoogleEnv, records, text } from "./google";

// Read-only: Google's voided purchases voided since SINCE (ISO time), and among them those
// bought between SINCE and UNTIL (a test run's purchases), with when Google says each was
// voided. Prints no order ids or tokens: only times, reasons and counts.
//
// Env: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, SINCE, UNTIL (default now).

const env = readGoogleEnv();
const since = Date.parse(process.env.SINCE ?? "");
if (!Number.isFinite(since)) throw new Error("SINCE must be an ISO time");
const until = process.env.UNTIL ? Date.parse(process.env.UNTIL) : Date.now();
const api = await createGoogleApi(env);
const lines: string[] = [];
const report = (line: string) => {
  console.info(line);
  lines.push(line);
};

let pageToken = "";
let total = 0;
const matches: string[] = [];
for (let page = 0; page < 20; page++) {
  const query = new URLSearchParams({ type: "1", startTime: String(since) });
  if (pageToken) query.set("token", pageToken);
  const result = await api.call("GET", `${api.play}/purchases/voidedpurchases?${query}`);
  if (result.status !== 200) throw new Error(`voidedpurchases: ${result.status} ${result.message}`);
  for (const item of records(result.json.voidedPurchases)) {
    total++;
    const bought = Number(text(item.purchaseTimeMillis));
    const voided = Number(text(item.voidedTimeMillis));
    if (bought >= since && bought <= until) {
      matches.push(
        `- bought ${new Date(bought).toISOString()}, voided ${new Date(voided).toISOString()} (${((voided - bought) / 60_000).toFixed(1)} min later), reason ${text(item.voidedReason) || "?"}, source ${text(item.voidedSource) || "?"}`,
      );
    }
  }
  const pagination = result.json.tokenPagination;
  pageToken =
    pagination && typeof pagination === "object" && "nextPageToken" in pagination
      ? text((pagination as { nextPageToken?: unknown }).nextPageToken)
      : "";
  if (!pageToken) break;
}
report(`Voided since ${new Date(since).toISOString()}: ${total} in all.`);
report(
  matches.length > 0
    ? `Bought between ${new Date(since).toISOString()} and ${new Date(until).toISOString()}:\n${matches.join("\n")}`
    : `None of them was bought between ${new Date(since).toISOString()} and ${new Date(until).toISOString()}.`,
);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `## Google Play voided purchases\n\n${lines.join("\n\n")}\n`,
  );
}
