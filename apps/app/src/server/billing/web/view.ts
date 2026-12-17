import type { ProviderMode } from "../../provider-config";
import type { WebCatalogProduct } from "./catalog";
import type { WebBillingCredentials, WebBillingSource } from "./credentials";

/** The setup page's view of a web billing provider. Never includes a secret. */
export type WebBillingView = {
  connected: boolean;
  verified: boolean;
  mode: ProviderMode;
  source: WebBillingSource;
  apiKeyConfigured: boolean;
  webhookSecretConfigured: boolean;
  webhookUrl: string;
  /** True when the endpoint was created through the provider API; false = manual endpoint. */
  webhookEndpointManaged: boolean;
  requiredEvents: string[];
  catalog: WebCatalogProduct[];
  lastEventAt: Date | null;
};

export function buildWebBillingView(input: {
  webhookUrl: string;
  credentials: Pick<
    WebBillingCredentials,
    "apiKey" | "webhookSecret" | "mode" | "source" | "webhookEndpointId"
  >;
  requiredEvents: readonly string[];
  catalog: readonly WebCatalogProduct[];
  lastEventAt: Date | null;
  connected?: boolean;
  verified?: boolean;
}): WebBillingView {
  const apiKeyConfigured = input.credentials.apiKey !== null;
  const webhookSecretConfigured = input.credentials.webhookSecret !== null;
  return {
    connected: input.connected ?? (apiKeyConfigured && webhookSecretConfigured),
    verified: input.verified ?? false,
    mode: input.credentials.mode,
    source: input.credentials.source,
    apiKeyConfigured,
    webhookSecretConfigured,
    webhookUrl: input.webhookUrl,
    webhookEndpointManaged: input.credentials.webhookEndpointId !== null,
    requiredEvents: [...input.requiredEvents],
    catalog: [...input.catalog],
    lastEventAt: input.lastEventAt,
  };
}
