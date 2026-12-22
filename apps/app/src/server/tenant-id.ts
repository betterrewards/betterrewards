import { z } from "zod";

/** The tenant of an instance that names none: the only one in a database of its own. */
export const DEFAULT_TENANT = "default";

/**
 * Which tenant of a shared database this instance is. Whoever hosts many instances in one
 * database sets it per instance, creates tenants (create_tenant()) and runs the migrations; see
 * docs/ARCHITECTURE.md, "Tenancy". Unset: the database is the instance's own.
 */
export const tenantIdSchema = z
  .string()
  .trim()
  .regex(/^([a-z0-9][a-z0-9-]{0,62})?$/, "use lowercase letters, digits and dashes")
  .optional()
  .transform((value) => value || DEFAULT_TENANT);
