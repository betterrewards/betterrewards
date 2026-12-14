// Where the stack under test is. The stack scripts (e2e/stack.sh and the sandbox ones) export
// these; the defaults match e2e/app.sh so `pnpm e2e` works against a stack started by hand.

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`${name} is not set (run the suite through its stack script)`);
  return value;
}

export const env = {
  appUrl: required("APP_URL", "http://localhost:3201"),
  mailpitUrl: required("MAILPIT_URL", "http://localhost:8226"),
  databaseUrl: required(
    "TEST_DATABASE_URL",
    "postgres://betterrewards:betterrewards@localhost:55442/betterrewards",
  ),
  /** The stack's AUTH_SECRET: seeding encrypted provider settings needs it. */
  authSecret: process.env.AUTH_SECRET ?? "",
  ownerEmail: "owner@acme.example.com",
};
