import { appendFileSync } from "node:fs";
import { createGoogleApi, isRecord, readGoogleEnv, records, text } from "./google";

// Read-only: one order as orders.get returns it, without the buyer's address: its state, its
// money and its history of events (when it was charged, refunded, …).
//
// Env: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, ORDER_ID (GPA.…).

const env = readGoogleEnv();
const orderId = process.env.ORDER_ID?.trim() ?? "";
if (!/^GPA\.[0-9-]+(\.\.\d+)?$/.test(orderId)) throw new Error("ORDER_ID must be a GPA.… order id");
const api = await createGoogleApi(env);
const result = await api.call("GET", `${api.play}/orders/${encodeURIComponent(orderId)}`);
if (result.status !== 200) throw new Error(`orders.get: ${result.status} ${result.message}`);
const order = result.json;
const money = (value: unknown) =>
  isRecord(value)
    ? `${text(value.units) || "0"}.${String(Number(value.nanos ?? 0) / 1e7).padStart(2, "0")} ${text(value.currencyCode)}`
    : "-";
const lines = [
  `state: ${text(order.state) || "?"}`,
  `total: ${money(order.total)}, tax: ${money(order.tax)}`,
  `created: ${text(order.createTime)}, last event: ${text(order.lastEventTime)}`,
];
const history = isRecord(order.orderHistory) ? order.orderHistory : {};
for (const [kind, value] of Object.entries(history)) {
  const events = Array.isArray(value) ? records(value) : isRecord(value) ? [value] : [];
  for (const event of events) {
    const time = text(event.eventTime) || text(event.refundTime) || text(event.processedTime);
    const amount = event.refundDetails ?? event.total ?? event.amount;
    lines.push(
      `history: ${kind}${time ? ` at ${time}` : ""}${amount ? ` (${money(isRecord(amount) && "total" in amount ? amount.total : amount)})` : ""}`,
    );
  }
}
for (const line of lines) console.info(line);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `## Google Play order\n\n${lines.join("\n\n")}\n`,
  );
}
