import { z } from "zod";

/**
 * What an Admin API token may do. Reads never include customer data, and payout details only as a
 * masked line, with write:partner-accounts.
 */
export const API_SCOPES = [
  "read:instance",
  "read:programs",
  "read:partners",
  "read:reports",
  "write:applications",
  "write:partner-accounts",
  "write:webhooks",
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export const apiScopeSchema = z.enum(API_SCOPES);

export const isApiScope = (value: string): value is ApiScope =>
  (API_SCOPES as readonly string[]).includes(value);
