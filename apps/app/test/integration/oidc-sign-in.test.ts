import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Auth,
  allowSessionStart,
  CLIENT_IP_HEADER,
  createAuth,
  OIDC_PROVIDER_ID,
} from "~/server/auth/auth";
import type { Database } from "~/server/db/index";
import { accounts, partners, sessions, users } from "~/server/db/schema/index";
import { parseEnv } from "~/server/env";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { type OidcUser, startOidcProvider, type TestOidcProvider } from "../helpers/oidc-provider";
import { createTestDatabase } from "../helpers/test-db";

// The OIDC provider (OIDC_*) signs in partners, end to end against a provider speaking the real
// protocol (discovery, PKCE, signed ID tokens). Whoever runs the provider could assert any email,
// so it opens no owner or admin session unless OIDC_ALLOW_STAFF says the operator trusts it, and
// links to an existing account only by an email it reports as verified.

const APP_URL = "http://localhost:3000";

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

describe("OIDC sign-in", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let idp: TestOidcProvider;
  let auth: Auth;
  let staffAuth: Auth;
  let onlyAuth: Auth;
  let programId = "";

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    idp = await startOidcProvider();
    // Accounts that signed in by email link before: their addresses are verified here.
    await seedUser(db, { emailVerified: true });
    await seedUser(db, {
      id: "usr_admin",
      email: "admin@example.com",
      role: "admin",
      emailVerified: true,
    });
    await seedUser(db, {
      id: "usr_partner",
      email: "partner@example.com",
      role: "partner",
      emailVerified: true,
    });
    // Created for someone who never proved the address to this instance.
    await seedUser(db, { id: "usr_unproven", email: "unproven@example.com", role: "partner" });
    programId = await createProgramForTest(db);
    const env = (allowStaff: boolean, only = false) =>
      parseEnv({
        APP_URL,
        DATABASE_URL: db.$client.options.connectionString ?? "",
        AUTH_SECRET: "x".repeat(32),
        SMTP_HOST: "smtp.example.com",
        EMAIL_FROM: "Rewards <rewards@example.com>",
        OIDC_ISSUER: idp.issuer,
        OIDC_CLIENT_ID: idp.clientId,
        OIDC_CLIENT_SECRET: idp.clientSecret,
        OIDC_LABEL: "Example Directory",
        OIDC_ALLOW_STAFF: allowStaff ? "true" : "false",
        OIDC_ONLY: only ? "true" : "false",
        GOOGLE_CLIENT_ID: "google",
        GOOGLE_CLIENT_SECRET: "google-secret",
      });
    const mailer = { send: async () => undefined };
    auth = createAuth({ db, env: env(false), mailer });
    staffAuth = createAuth({ db, env: env(true), mailer });
    onlyAuth = createAuth({ db, env: env(true, true), mailer });
  });

  afterAll(async () => {
    await idp.close();
    await drop();
  });

  let browsers = 0;

  /** One request to the sign-in API, each from its own address. */
  const post = (via: Auth, path: string, body: object) => {
    browsers += 1;
    return via.handler(
      new Request(`${APP_URL}/api/auth/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: APP_URL,
          [CLIENT_IP_HEADER]: `198.51.100.${browsers}`,
        },
        body: JSON.stringify(body),
      }),
    );
  };

  /** The browser's round trip: start at the app, sign in at the provider, back to the app. */
  async function signIn(as: OidcUser, via: Auth = auth) {
    idp.signInAs(as);
    // Each sign-in from its own address: better-auth limits sign-in attempts per IP.
    browsers += 1;
    const ip = `198.51.100.${browsers}`;
    const start = await via.handler(
      new Request(`${APP_URL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: APP_URL, [CLIENT_IP_HEADER]: ip },
        body: JSON.stringify({
          provider: OIDC_PROVIDER_ID,
          callbackURL: "/portal",
          errorCallbackURL: "/login?error=sso",
        }),
      }),
    );
    expect(start.status).toBe(200);
    const { url } = (await start.json()) as { url: string };
    const atProvider = await fetch(url, { redirect: "manual" });
    expect(atProvider.status).toBe(302);
    const callback = atProvider.headers.get("location") ?? "";
    expect(callback.startsWith(`${APP_URL}/api/auth/callback/${OIDC_PROVIDER_ID}?`)).toBe(true);
    const back = await via.handler(
      new Request(callback, { headers: { cookie: cookiesOf(start), [CLIENT_IP_HEADER]: ip } }),
    );
    return {
      location: back.headers.get("location") ?? "",
      session: back.headers.getSetCookie().some((cookie) => /session_token=[^;]+/.test(cookie)),
    };
  }

  it("asks the provider for a PKCE-protected code with a nonce", async () => {
    await signIn({ sub: "sub-pkce", email: "pkce@example.com", email_verified: true });
    const request = idp.authorizeRequests.at(-1);
    expect(request?.get("code_challenge_method")).toBe("S256");
    expect(request?.get("code_challenge")).toBeTruthy();
    expect(request?.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining(["openid", "email", "profile"]),
    );
    expect(request?.get("redirect_uri")).toBe(`${APP_URL}/api/auth/callback/oidc`);
  });

  it("creates a partner account and links the memberships its email already has", async () => {
    await createPartnerForTest(db, programId, { email: "robin@example.com", approve: false });
    const result = await signIn({
      sub: "sub-robin",
      email: "Robin@Example.com",
      email_verified: true,
      name: "Robin",
    });
    expect(result.session).toBe(true);
    expect(result.location).toBe("/portal");
    const [user] = await db.select().from(users).where(eq(users.email, "robin@example.com"));
    expect(user?.role).toBe("partner");
    const [account] = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.userId, user?.id ?? ""), eq(accounts.providerId, "oidc")));
    expect(account?.accountId).toBe("sub-robin");
    const [membership] = await db
      .select()
      .from(partners)
      .where(eq(partners.email, "robin@example.com"));
    expect(membership?.userId).toBe(user?.id);

    // The second time, the same account signs in.
    expect(
      (await signIn({ sub: "sub-robin", email: "robin@example.com", email_verified: true }))
        .session,
    ).toBe(true);
    expect(await db.$count(users, eq(users.email, "robin@example.com"))).toBe(1);
  });

  it("copies the provider's photo, and its name to an account without one", async () => {
    await seedUser(db, {
      id: "usr_plain",
      email: "plain@example.com",
      name: "",
      role: "partner",
      emailVerified: true,
    });
    const as = { sub: "sub-plain", email: "plain@example.com", email_verified: true };
    const profile = async () => {
      const [user] = await db.select().from(users).where(eq(users.id, "usr_plain"));
      return { name: user?.name, image: user?.image };
    };
    // Linking to an account that exists copies nothing in better-auth itself.
    await signIn({ ...as, name: "Pat Plain", picture: "https://photos.example.com/1.jpg" });
    expect(await profile()).toEqual({
      name: "Pat Plain",
      image: "https://photos.example.com/1.jpg",
    });
    // A new photo follows; the name may be the person's own by now, and stays.
    await signIn({ ...as, name: "Somebody", picture: "https://photos.example.com/2.jpg" });
    expect(await profile()).toEqual({
      name: "Pat Plain",
      image: "https://photos.example.com/2.jpg",
    });
    // Nothing usable changes nothing, and does not get in the way of signing in.
    const odd = await signIn({ ...as, name: "", picture: "javascript:alert(1)" });
    expect(odd.session).toBe(true);
    expect(await profile()).toEqual({
      name: "Pat Plain",
      image: "https://photos.example.com/2.jpg",
    });
  });

  it("links an existing partner only by an email both sides verified", async () => {
    // The instance never verified this address: someone else may have created the account.
    const unproven = await signIn({
      sub: "sub-unproven",
      email: "unproven@example.com",
      email_verified: true,
    });
    expect(unproven.session).toBe(false);
    expect(await db.$count(accounts, eq(accounts.userId, "usr_unproven"))).toBe(0);

    const unverified = await signIn({
      sub: "sub-claims-partner",
      email: "partner@example.com",
      email_verified: false,
    });
    expect(unverified.session).toBe(false);
    expect(unverified.location).toMatch(/^\/login\?error=sso/);

    const verified = await signIn({
      sub: "sub-partner",
      email: "partner@example.com",
      email_verified: true,
    });
    expect(verified.session).toBe(true);
    const linked = await db.select().from(accounts).where(eq(accounts.userId, "usr_partner"));
    expect(linked.map((row) => row.accountId)).toContain("sub-partner");
  });

  it("opens no owner or admin session unless OIDC_ALLOW_STAFF", async () => {
    for (const email of ["owner@example.com", "admin@example.com"]) {
      const result = await signIn({ sub: `sub-${email}`, email, email_verified: true });
      expect({ email, session: result.session }).toEqual({ email, session: false });
      expect(result.location).toBe(`${APP_URL}/login?error=sso`);
    }
    const trusted = await signIn(
      { sub: "sub-owner-trusted", email: "owner@example.com", email_verified: true },
      staffAuth,
    );
    expect(trusted.session).toBe(true);
    // The provider may have asked nothing: money and keys still take a code.
    const [session] = await db
      .select({ confirmedAt: sessions.confirmedAt })
      .from(sessions)
      .where(eq(sessions.userId, "usr_owner"));
    expect(session).toEqual({ confirmedAt: null });
  });

  it("is the only way in with OIDC_ONLY", async () => {
    const link = { email: "partner@example.com", callbackURL: "/portal" };
    expect((await post(staffAuth, "sign-in/magic-link", link)).status).toBe(200);
    expect((await post(onlyAuth, "sign-in/magic-link", link)).status).toBe(403);
    const google = { provider: "google", callbackURL: "/portal" };
    expect((await post(staffAuth, "sign-in/social", google)).status).toBe(200);
    expect((await post(onlyAuth, "sign-in/social", google)).status).toBe(404);

    // An admin the owner added by email has never proven the address here; the provider does.
    await seedUser(db, { id: "usr_invited", email: "invited@example.com", role: "admin" });
    const invited = { sub: "sub-invited", email: "invited@example.com" };
    expect((await signIn({ ...invited, email_verified: false }, onlyAuth)).session).toBe(false);
    expect((await signIn({ ...invited, email_verified: true }, onlyAuth)).session).toBe(true);

    // An account is never made for an address the provider did not verify.
    const stranger = { sub: "sub-stranger", email: "stranger@example.com", email_verified: false };
    const refused = await signIn(stranger, onlyAuth);
    expect(refused.session).toBe(false);
    expect(refused.location).toMatch(/\/login\?error=sso/);
    expect(await db.$count(users, eq(users.email, "stranger@example.com"))).toBe(0);
  });

  it("leaves the other sign-in methods alone", async () => {
    const strict = { OIDC_ALLOW_STAFF: false };
    expect(await allowSessionStart(db, strict, "usr_owner", undefined)).toBe(true);
    expect(await allowSessionStart(db, strict, "usr_owner", "google")).toBe(true);
    expect(await allowSessionStart(db, strict, "usr_owner", OIDC_PROVIDER_ID)).toBe(false);
  });
});
