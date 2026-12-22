import { Client, type Connection, Query, type QueryConfig, type QueryResult } from "pg";

// Names the connection's tenant for the row-level security policies (schema/tenants.ts).
//
// The setting may not outlive the statement: behind a transaction pooler (Neon's, PgBouncer,
// Hyperdrive) the next one can run on a connection another tenant just used. So it is set for
// the transaction only. Outside an explicit transaction it travels in the query's own message
// batch, which Postgres runs as one implicit transaction up to the protocol's Sync, so it costs
// no round trip. BEGIN is sent the same way and makes that transaction the explicit one: the
// statements in it need nothing more.

const NAME_TENANT = "select set_config('app.tenant_id', $1, true)";

/** What pg's Query and Connection do on the wire; its types leave these out. */
type WireQuery = {
  requiresPreparation(): boolean;
  prepare(connection: Connection): void;
  handleDataRow(message: unknown): void;
  handleCommandComplete(message: unknown, connection: Connection): void;
};
type WireConnection = {
  parse(message: { text: string; name: string }): void;
  bind(message: { values: string[]; valueMapper: (value: unknown) => unknown }): void;
  execute(message: { portal: string; rows: number }): void;
};
type Callback = (error: Error | null | undefined, result: QueryResult) => void;
type Statement = string | QueryConfig;

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see WireQuery
const wire = Query.prototype as unknown as WireQuery;

/** One statement of a tenant's connection, with the tenant named first where it is not yet. */
class TenantQuery extends Query {
  readonly #client: Client;
  readonly #tenantId: string;
  /** The answer to NAME_TENANT is still to come; it is not this query's. */
  #naming = false;

  constructor(
    client: Client,
    tenantId: string,
    statement: Statement,
    values: unknown[] | undefined,
    callback: Callback,
  ) {
    if (values) super(statement, values, callback);
    else super(statement, callback);
    this.#client = client;
    this.#tenantId = tenantId;
  }

  /** "I": idle, so no transaction that has named the tenant. */
  #unnamed(): boolean {
    return this.#client.getTransactionStatus() === "I";
  }

  requiresPreparation(): boolean {
    return this.#unnamed() || wire.requiresPreparation.call(this);
  }

  prepare(connection: Connection): void {
    if (this.#unnamed()) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see WireConnection
      const to = connection as unknown as WireConnection;
      this.#naming = true;
      to.parse({ text: NAME_TENANT, name: "" });
      to.bind({ values: [this.#tenantId], valueMapper: (value) => value });
      to.execute({ portal: "", rows: 0 });
    }
    wire.prepare.call(this, connection);
  }

  handleDataRow(message: unknown): void {
    if (!this.#naming) wire.handleDataRow.call(this, message);
  }

  handleCommandComplete(message: unknown, connection: Connection): void {
    if (this.#naming) this.#naming = false;
    else wire.handleCommandComplete.call(this, message, connection);
  }
}

const isStatement = (value: unknown): value is Statement =>
  typeof value === "string" || (typeof value === "object" && value !== null && "text" in value);

/** The client class for a pool whose every query runs as `tenantId`. */
export function tenantClient(tenantId: string): typeof Client {
  class TenantClient extends Client {
    // oxlint-disable-next-line typescript/no-explicit-any -- pg's many overloads, all handled here
    override query(...args: any[]): any {
      const [statement, second, third]: unknown[] = args;
      // Anything else (a cursor, a COPY stream) could read or write past the tenant.
      if (!isStatement(statement)) throw new TypeError("Only plain queries run for a tenant");
      const values = Array.isArray(second) ? second : undefined;
      const callback = typeof second === "function" ? second : third;
      const run = (done: Callback) =>
        super.query(new TenantQuery(this, tenantId, statement, values, done));
      if (typeof callback === "function") {
        return run((error, result) => {
          callback(error, result);
        });
      }
      return new Promise<QueryResult>((resolve, reject) => {
        run((error, result) => (error ? reject(error) : resolve(result)));
      });
    }
  }
  return TenantClient;
}
