import { importPrivateKey } from "./keys";
import {
  type AggregateReport,
  errorResponseSchema,
  type ApplicationDecision,
  type ApplicationsPage,
  applicationsPageSchema,
  HEADERS,
  type InstanceCapabilities,
  type OAuthExchange,
  type OAuthExchangeResponse,
  oauthExchangeResponseSchema,
  type PartnerClaimsPage,
  partnerClaimsPageSchema,
  PATHS,
  type RegisterInstance,
  type RegisterInstanceResponse,
  registerInstanceResponseSchema,
  type RotateKey,
  type UpsertProduct,
  type UpsertListings,
  type UpsertPartnersIndex,
  type WellKnown,
  wellKnownSchema,
} from "./messages";
import { type Key, signRequest } from "./signing";

export class ProtocolError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

export type ProtocolClientOptions = {
  /** Network origin, e.g. https://app.betterrewards.network */
  baseUrl: string;
  /** PKCS#8 private key, base64url (NETWORK_PRIVATE_KEY). */
  privateKey: string;
  /** Unset until registration succeeds. */
  instanceId?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Idempotency keys; random by default. */
  newIdempotencyKey?: () => string;
};

/**
 * Instance-side client. Every request is signed with the instance key and carries a timestamp
 * and an idempotency key, so the network can reject forged and replayed requests.
 */
export function createProtocolClient(options: ProtocolClientOptions) {
  const doFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const newKey = options.newIdempotencyKey ?? (() => crypto.randomUUID());
  let instanceId = options.instanceId;
  let keyPromise: Promise<Key> | undefined;
  const key = () => (keyPromise ??= importPrivateKey(options.privateKey));

  async function call(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    payload?: unknown,
    idempotencyKey = newKey(),
  ): Promise<unknown> {
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = Math.floor(now().getTime() / 1000);
    const signature = await signRequest(await key(), {
      method,
      path,
      timestamp,
      idempotencyKey,
      body,
    });
    const headers: Record<string, string> = {
      [HEADERS.timestamp]: String(timestamp),
      [HEADERS.signature]: signature,
      [HEADERS.idempotencyKey]: idempotencyKey,
    };
    if (instanceId) headers[HEADERS.instanceId] = instanceId;
    if (body) headers["content-type"] = "application/json";
    const response = await doFetch(new URL(path, options.baseUrl), {
      method,
      headers,
      body: body || undefined,
    });
    const text = await response.text();
    const parsed: unknown = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const error = errorResponseSchema.safeParse(parsed);
      throw new ProtocolError(
        response.status,
        error.success ? error.data.error.code : "http_error",
        error.success ? error.data.error.message : `HTTP ${response.status}`,
      );
    }
    return parsed;
  }

  return {
    get instanceId() {
      return instanceId;
    },

    async register(input: RegisterInstance): Promise<RegisterInstanceResponse> {
      const result = registerInstanceResponseSchema.parse(
        await call("POST", PATHS.register, input),
      );
      instanceId = result.instanceId;
      return result;
    },

    async exchangeOAuth(input: OAuthExchange): Promise<OAuthExchangeResponse> {
      const result = oauthExchangeResponseSchema.parse(
        await call("POST", PATHS.oauthExchange, input),
      );
      instanceId = result.instanceId;
      return result;
    },

    async rotateKey(input: RotateKey): Promise<void> {
      await call("POST", PATHS.rotateKey, input);
    },

    async upsertProduct(input: UpsertProduct): Promise<void> {
      await call("PUT", PATHS.product, input);
    },

    async upsertCapabilities(input: InstanceCapabilities): Promise<void> {
      await call("PUT", PATHS.self, input);
    },

    async upsertListings(input: UpsertListings): Promise<void> {
      await call("PUT", PATHS.listings, input);
    },

    async upsertPartnersIndex(input: UpsertPartnersIndex): Promise<void> {
      await call("PUT", PATHS.partnersIndex, input);
    },

    async pullApplications(cursor: string): Promise<ApplicationsPage> {
      const path = `${PATHS.applications}?cursor=${encodeURIComponent(cursor)}`;
      return applicationsPageSchema.parse(await call("GET", path));
    },

    async pullClaims(cursor: string): Promise<PartnerClaimsPage> {
      const path = `${PATHS.claims}?cursor=${encodeURIComponent(cursor)}`;
      return partnerClaimsPageSchema.parse(await call("GET", path));
    },

    async decide(applicationId: string, input: ApplicationDecision): Promise<void> {
      await call("POST", PATHS.decision(applicationId), input);
    },

    async report(input: AggregateReport, idempotencyKey?: string): Promise<void> {
      await call("POST", PATHS.reports, input, idempotencyKey);
    },

    async disconnect(): Promise<void> {
      await call("DELETE", PATHS.self);
    },
  };
}

export type ProtocolClient = ReturnType<typeof createProtocolClient>;

/** Fetches the network's public key (to verify consent assertions). */
export async function fetchWellKnown(
  baseUrl: string,
  doFetch: typeof fetch = globalThis.fetch,
): Promise<WellKnown> {
  const response = await doFetch(new URL(PATHS.wellKnown, baseUrl));
  if (!response.ok)
    throw new ProtocolError(response.status, "well_known", "Cannot read network key");
  return wellKnownSchema.parse(await response.json());
}
