import { createHash, randomBytes } from "node:crypto";
import { createId } from "@betterrewards/core";
import { and, desc, eq, isNull } from "drizzle-orm";
import { constantTimeEqual } from "../crypto";
import type { Database } from "../db/index";
import { apiTokens } from "../db/schema/index";
import { recordAudit } from "../services/audit";
import { notFound } from "../services/errors";
import type { ApiScope } from "./scopes";
import { isApiScope } from "./scopes";

// Admin API tokens: the ones the owner creates under Settings → API, and the one an operator
// may give in ADMIN_API_TOKEN. A created token is shown once; only its SHA-256 hash is kept.

const TOKEN_PREFIX = "brk_";
/** How often a token's last use is written down: enough to tell live tokens from old ones. */
const LAST_USED_RESOLUTION_MS = 60 * 1000;

/** Who is calling: a stored token, or the operator's ADMIN_API_TOKEN. */
export type ApiCaller = { tokenId: string | null; name: string; scopes: readonly ApiScope[] };

export type ApiTokenEnv = {
  ADMIN_API_TOKEN?: string;
  ADMIN_API_TOKEN_SCOPES: readonly ApiScope[];
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Creates a token; the returned `token` is the only time it can be read. */
export async function createApiToken(
  db: Database,
  input: {
    name: string;
    scopes: readonly ApiScope[];
    expiresAt: Date | null;
    actorUserId: string;
  },
): Promise<{ id: string; token: string }> {
  const id = createId("tok");
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  await db.insert(apiTokens).values({
    id,
    name: input.name,
    tokenHash: hashToken(token),
    prefix: token.slice(0, TOKEN_PREFIX.length + 6),
    scopes: [...new Set(input.scopes)],
    createdByUserId: input.actorUserId,
    expiresAt: input.expiresAt,
  });
  await recordAudit(db, {
    type: "api_token.created",
    actorUserId: input.actorUserId,
    subjectType: "api_token",
    subjectId: id,
    data: { scopes: [...input.scopes] },
  });
  return { id, token };
}

/** The owner's tokens, newest first, without anything that could be used to call the API. */
export async function listApiTokens(db: Database) {
  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      scopes: apiTokens.scopes,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
    })
    .from(apiTokens)
    .where(isNull(apiTokens.revokedAt))
    .orderBy(desc(apiTokens.createdAt));
  return rows.map((row) => ({ ...row, scopes: row.scopes.filter(isApiScope) }));
}

export async function revokeApiToken(
  db: Database,
  id: string,
  actorUserId: string,
  now = new Date(),
): Promise<void> {
  const [revoked] = await db
    .update(apiTokens)
    .set({ revokedAt: now })
    .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  if (!revoked) throw notFound("Token");
  await recordAudit(db, {
    type: "api_token.revoked",
    actorUserId,
    subjectType: "api_token",
    subjectId: id,
  });
}

/** The caller a bearer token belongs to, or null for an unknown, revoked or expired token. */
export async function authenticateApiToken(
  db: Database,
  env: ApiTokenEnv,
  token: string,
  now = new Date(),
): Promise<ApiCaller | null> {
  if (env.ADMIN_API_TOKEN && constantTimeEqual(token, env.ADMIN_API_TOKEN)) {
    return { tokenId: null, name: "ADMIN_API_TOKEN", scopes: env.ADMIN_API_TOKEN_SCOPES };
  }
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  // The lookup is by hash, so its timing tells nothing about stored tokens.
  const [row] = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, hashToken(token)));
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= now)) return null;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS) {
    await db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id));
  }
  return { tokenId: row.id, name: row.name, scopes: row.scopes.filter(isApiScope) };
}
