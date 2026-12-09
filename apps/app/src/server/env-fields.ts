import { z } from "zod";
import type { ProviderMode } from "./provider-config";

// The building blocks of an integration's environment variables. Each provider declares its own
// in its folder's `env.ts`; `provider-env.ts` puts them together for the app and the worker.

/** An optional setting; an empty value counts as unset. */
export const optionalEnvString = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

/** `sandbox` or `live`; unset (or empty) leaves the stored choice. */
export const optionalProviderMode = z
  .enum(["sandbox", "live", ""])
  .transform((value): ProviderMode | undefined => (value ? value : undefined))
  .optional();

/** What every integration's environment carries: the key its stored secrets are sealed with. */
export type ProviderSecretsEnv = {
  AUTH_SECRET: string;
  PREVIOUS_AUTH_SECRET?: string | undefined;
};

/** An integration's environment: the sealing key and the variables its `env.ts` declares. */
export type ProviderEnvOf<Shape extends z.ZodRawShape> = ProviderSecretsEnv &
  z.output<z.ZodObject<Shape>>;
