import { createSign } from "node:crypto";

// Read-only readiness probe for the Google Play lifecycle run. Lists the app's products and
// checks, without changing anything, whether the service account may cancel and refund orders
// and manage Pub/Sub subscriptions. Calls that would act on a purchase use ids that cannot
// exist, so the answer is only "not found" (allowed) or "forbidden" (missing permission).
//
// Env: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

const pkg = process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() ?? "";
const saJson: unknown = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON ?? "{}");
const sa = isRecord(saJson) ? saJson : {};
const clientEmail = text(sa.client_email);
const privateKey = text(sa.private_key);
if (!pkg || !clientEmail || !privateKey) throw new Error("missing Google Play secrets");

async function accessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: clientEmail,
    scope:
      "https://www.googleapis.com/auth/androidpublisher https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 600,
  })}`;
  const signature = createSign("RSA-SHA256").update(input).sign(privateKey, "base64url");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${input}.${signature}`,
    }),
  });
  const body: unknown = await response.json();
  const json = isRecord(body) ? body : {};
  const issued = text(json.access_token);
  if (!issued) throw new Error(`token: ${text(json.error_description) || response.status}`);
  return issued;
}

const token = await accessToken();
async function call(method: string, url: string, body?: object) {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  let parsed: unknown = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {}
  const json = isRecord(parsed) ? parsed : {};
  const error = isRecord(json.error) ? json.error : {};
  return { status: response.status, json, message: text(error.message) };
}
const verdict = (status: number) =>
  status === 403 || status === 401 ? "FORBIDDEN" : status < 300 ? "ok" : `allowed (${status})`;

const api = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`;
console.info("== products");
const subs = await call("GET", `${api}/subscriptions`);
console.info(`subscriptions.list: ${verdict(subs.status)} ${subs.message}`);
for (const sub of records(subs.json.subscriptions)) {
  const plans = records(sub.basePlans).map((plan) => {
    const renewing = isRecord(plan.autoRenewingBasePlanType) ? plan.autoRenewingBasePlanType : {};
    const period = text(renewing.billingPeriodDuration ?? "prepaid");
    return `${text(plan.basePlanId)}:${text(plan.state)}:${period}`;
  });
  console.info(`  subscription ${text(sub.productId)} plans=[${plans.join(", ")}]`);
}
const inapp = await call("GET", `${api}/inappproducts`);
console.info(`inappproducts.list: ${verdict(inapp.status)} ${inapp.message}`);
for (const product of records(inapp.json.inappproduct)) {
  console.info(`  one-time ${text(product.sku)} ${text(product.status)}`);
}

console.info("\n== order management (ids that cannot exist)");
const cancel = await call(
  "POST",
  `${api}/purchases/subscriptionsv2/tokens/br-probe-not-a-token:cancel`,
  { cancellationContext: { cancellationType: "DEVELOPER_REQUESTED_STOP_PAYMENTS" } },
);
console.info(`subscriptionsv2.cancel: ${verdict(cancel.status)} ${cancel.message}`);
const refund = await call("POST", `${api}/orders/GPA.0000-0000-0000-00000:refund?revoke=true`);
console.info(`orders.refund: ${verdict(refund.status)} ${refund.message}`);

console.info("\n== Pub/Sub");
const project = text(sa.project_id);
console.info(`service account project: ${project ? "present" : "missing"}`);
if (project) {
  const topics = await call("GET", `https://pubsub.googleapis.com/v1/projects/${project}/topics`);
  console.info(`topics.list: ${verdict(topics.status)} ${topics.message}`);
  for (const topic of records(topics.json.topics)) {
    const name = text(topic.name);
    const tail = name.split("/").pop();
    const perms = await call(
      "POST",
      `https://pubsub.googleapis.com/v1/${name}:testIamPermissions`,
      { permissions: ["pubsub.topics.attachSubscription", "pubsub.topics.get"] },
    );
    const iam = await call("POST", `https://pubsub.googleapis.com/v1/${name}:getIamPolicy`);
    const playPublisher = JSON.stringify(iam.json).includes(
      "google-play-developer-notifications@system.gserviceaccount.com",
    );
    console.info(
      `  topic ${tail}: permissions=${JSON.stringify(perms.json.permissions ?? [])} playPublisher=${playPublisher}`,
    );
  }
  const projectPerms = await call(
    "POST",
    `https://cloudresourcemanager.googleapis.com/v1/projects/${project}:testIamPermissions`,
    {
      permissions: [
        "pubsub.subscriptions.create",
        "pubsub.subscriptions.delete",
        "pubsub.subscriptions.consume",
        "pubsub.topics.create",
      ],
    },
  );
  console.info(
    `project permissions: ${verdict(projectPerms.status)} ${JSON.stringify(projectPerms.json.permissions ?? [])} ${projectPerms.message}`,
  );
}
