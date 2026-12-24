import { sql } from "drizzle-orm";
import { type AnyPgColumn, foreignKey, index, pgPolicy, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";

// Tenancy. Every row belongs to one tenant (one product), named by its `tenant_id`. A self-hosted
// instance has one, `default`. In a shared database, row-level security keeps tenants apart:
// each connection names its tenant in `app.tenant_id` (server/db/tenant-client.ts), and the
// policies below show and accept only that tenant's rows. The database's owner is not subject to
// them, which is what a self-hosted instance normally connects as; a shared one must connect as a
// role that is (server/db/setup.ts checks).

/** The connection's tenant; null when it named none, and null matches no row. */
const currentTenant = sql`nullif(current_setting('app.tenant_id', true), '')`;

export const tenants = pgTable(
  "tenants",
  {
    id: text("id").primaryKey(),
    createdAt: createdAt(),
  },
  (table) => [pgPolicy("tenant_isolation", { using: sql`${table.id} = ${currentTenant}` })],
);

/**
 * The tenant a row belongs to, filled in by the database, so no insert names it. Rows go with
 * their tenant (delete_tenant() in the migrations).
 */
export const tenantId = () =>
  text("tenant_id")
    .notNull()
    .default(sql`coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default')`)
    .references(() => tenants.id, { onDelete: "cascade" });

type TenantTable = { tenantId: AnyPgColumn };

/** Every table with a `tenant_id` has this policy (test/db/tenancy.test.ts). */
export const tenantPolicy = (table: TenantTable) =>
  pgPolicy("tenant_isolation", {
    using: sql`${table.tenantId} = ${currentTenant}`,
    withCheck: sql`${table.tenantId} = ${currentTenant}`,
  });

/**
 * The policy, and an index that starts with the tenant: what a tenant's own reads of the whole
 * table use. Tables whose primary key or a unique index already starts with it need only the
 * policy.
 */
export const tenantScoped = (name: string, table: TenantTable, ...columns: AnyPgColumn[]) => [
  tenantPolicy(table),
  index(`${name}_tenant_idx`).on(table.tenantId, ...columns),
];

/**
 * A foreign key to another table with a tenant. Foreign keys are checked past row-level security,
 * so the tenant is part of the key: a row can only name rows of its own tenant. The referenced
 * table has a unique key on its tenant and id. In the migration, "set null" has to name the
 * column, `ON DELETE SET NULL ("click_id")`: drizzle's SQL would clear the tenant as well.
 */
export const tenantReference = (
  name: string,
  table: TenantTable,
  column: AnyPgColumn,
  to: TenantTable & { id: AnyPgColumn },
) =>
  foreignKey({
    name,
    columns: [table.tenantId, column],
    foreignColumns: [to.tenantId, to.id],
  });
