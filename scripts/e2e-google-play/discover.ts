import { appendFileSync } from "node:fs";
import {
  createGoogleApi,
  isRecord,
  readGoogleEnv,
  records,
  SUBSCRIPTION_NOTIFICATIONS,
  text,
} from "./google";

// Listens on the end-to-end Pub/Sub pull subscription of the app's RTDN topic and describes the
// test purchases made while it runs: product, base plan, state, and whether Google holds an
// obfuscated account id for the purchase (yes/no only). It proves the RTDN path works ("Send test
// message" in Play Console is reported too) and tells us how purchases can be attributed.
//
// Notifications that are not this run's test purchases (other apps, production users, older
// purchases) are acknowledged and dropped without being printed.
//
// Env: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, GOOGLE_PLAY_RTDN_SUBSCRIPTION
// (projects/<project>/subscriptions/<id>), WAIT_MINUTES (default 15).

const env = readGoogleEnv();
const subscription = process.env.GOOGLE_PLAY_RTDN_SUBSCRIPTION?.trim() ?? "";
if (!/^projects\/[^/]+\/subscriptions\/[^/]+$/.test(subscription)) {
  throw new Error("GOOGLE_PLAY_RTDN_SUBSCRIPTION must be projects/<project>/subscriptions/<id>");
}
const waitMs = Number(process.env.WAIT_MINUTES ?? "15") * 60_000;
const api = await createGoogleApi(env);
const started = new Date();
const summary: string[] = [];
const report = (line: string) => {
  console.info(line);
  summary.push(line);
};

const seek = await api.seek(subscription, started);
if (seek.status !== 200) {
  throw new Error(
    `Pub/Sub seek on the subscription failed (${seek.status} ${seek.message}). Check that it exists and the service account has Pub/Sub Subscriber on it.`,
  );
}
report(`Listening on the RTDN subscription for ${waitMs / 60_000} minutes.`);
report(
  "Now: send a test message from Play Console, and/or buy a subscription as a license tester.",
);

let dropped = 0;
let testPurchases = 0;
let lastFind = 0;
const seen = new Set<string>();
while (Date.now() - started.getTime() < waitMs) {
  // Stop a minute after the last finding, once something was found.
  if (testPurchases > 0 && Date.now() - lastFind > 90_000) break;
  const messages = await api.pull(subscription);
  for (const { data } of messages) {
    if (text(data.packageName) !== env.packageName) {
      dropped++;
      continue;
    }
    if (isRecord(data.testNotification)) {
      report("- Play Console test message received: the RTDN path works.");
      lastFind = Date.now();
      continue;
    }
    const sub = isRecord(data.subscriptionNotification) ? data.subscriptionNotification : null;
    if (!sub) {
      dropped++;
      continue;
    }
    const token = text(sub.purchaseToken);
    const purchase = token ? await api.subscription(token) : null;
    const startTime = purchase ? Date.parse(text(purchase.startTime)) : Number.NaN;
    const isRunTestPurchase =
      purchase !== null &&
      isRecord(purchase.testPurchase) &&
      startTime >= started.getTime() - 5 * 60_000;
    if (!purchase || !isRunTestPurchase) {
      dropped++;
      continue;
    }
    const type =
      SUBSCRIPTION_NOTIFICATIONS[text(sub.notificationType)] ?? text(sub.notificationType);
    const items = records(purchase.lineItems).map((item) => {
      const offer = isRecord(item.offerDetails) ? item.offerDetails : {};
      return `${text(item.productId)}/${text(offer.basePlanId) || "?"}`;
    });
    const accounts = isRecord(purchase.externalAccountIdentifiers)
      ? purchase.externalAccountIdentifiers
      : {};
    const obfuscated = text(accounts.obfuscatedExternalAccountId) !== "";
    const key = `${token}:${type}`;
    if (!seen.has(key)) {
      seen.add(key);
      if (type === "PURCHASED") testPurchases++;
      report(
        `- ${type}: ${items.join(", ")} state=${text(purchase.subscriptionState)} test=yes obfuscatedAccountId=${obfuscated ? "present" : "absent"} acknowledged=${text(purchase.acknowledgementState)}`,
      );
    }
    lastFind = Date.now();
  }
  await api.ack(
    subscription,
    messages.map((message) => message.ackId),
  );
  if (messages.length === 0) await new Promise((resolve) => setTimeout(resolve, 5000));
}
report(`Other notifications acknowledged and dropped unread: ${dropped}.`);

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `## Google Play RTDN discovery\n\n${summary.join("\n")}\n`,
  );
}
if (testPurchases === 0 && !summary.some((line) => line.includes("test message received"))) {
  console.error("No test message and no test purchase arrived.");
  process.exitCode = 1;
}
