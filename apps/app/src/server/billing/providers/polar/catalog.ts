import { ServiceError } from "../../../services/errors";
import { importWebCatalog } from "../../web/catalog";
import { createPolarClient, type PolarFetch } from "./client";
import { polarCredentials } from "./config";
import type { PolarEnv } from "./env";

/** Imports Polar's products and prices into the shared web catalog for this provider. */
export async function importPolarCatalog(deps: {
  db: Parameters<typeof importWebCatalog>[0];
  env: PolarEnv;
  fetch?: PolarFetch;
}): Promise<{ products: number; prices: number }> {
  const credentials = await polarCredentials.read(deps.db, deps.env);
  if (!credentials.apiKey) {
    throw new ServiceError("polar_not_configured", "No Polar access token is set", 400);
  }
  const client = createPolarClient({
    apiKey: credentials.apiKey,
    mode: credentials.mode,
    fetch: deps.fetch,
  });
  return importWebCatalog(deps.db, "polar", await client.listCatalog());
}
