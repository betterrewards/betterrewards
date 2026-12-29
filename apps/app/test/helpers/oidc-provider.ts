import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// A small OpenID Connect provider for tests, speaking the real protocol over HTTP: discovery,
// JWKS, the authorization code flow with PKCE (S256) and nonce, RS256-signed ID tokens and
// userinfo. Whoever `signInAs` names is signed in at the authorize step, without a login page.

export type OidcUser = {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
};

type Grant = {
  user: OidcUser;
  clientId: string;
  redirectUri: string;
  codeChallenge: string | null;
  nonce: string | null;
};

export type TestOidcProvider = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  signInAs(user: OidcUser): void;
  /** Every authorize request, to check what the client asked for. */
  authorizeRequests: URLSearchParams[];
  close(): Promise<void>;
};

const base64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startOidcProvider(): Promise<TestOidcProvider> {
  const clientId = "betterrewards-test";
  const clientSecret = randomBytes(16).toString("hex");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = randomBytes(8).toString("hex");
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const grants = new Map<string, Grant>();
  const accessTokens = new Map<string, OidcUser>();
  const authorizeRequests: URLSearchParams[] = [];
  let current: OidcUser | null = null;
  let issuer = "";

  function idToken(grant: Grant): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const payload = base64url(
      JSON.stringify({
        iss: issuer,
        aud: grant.clientId,
        iat: now,
        exp: now + 300,
        ...grant.user,
        ...(grant.nonce ? { nonce: grant.nonce } : {}),
      }),
    );
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey);
    return `${header}.${payload}.${base64url(signature)}`;
  }

  const server: Server = createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    void (async () => {
      const url = new URL(request.url ?? "/", issuer);
      if (url.pathname === "/.well-known/openid-configuration") {
        return send(200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "email", "profile"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (url.pathname === "/jwks") return send(200, { keys: [jwk] });
      if (url.pathname === "/authorize") {
        const params = url.searchParams;
        authorizeRequests.push(params);
        const redirectUri = params.get("redirect_uri") ?? "";
        if (params.get("client_id") !== clientId || !redirectUri || !current) {
          return send(400, { error: "invalid_request" });
        }
        const code = randomBytes(16).toString("hex");
        grants.set(code, {
          user: current,
          clientId,
          redirectUri,
          codeChallenge: params.get("code_challenge"),
          nonce: params.get("nonce"),
        });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        const state = params.get("state");
        if (state) back.searchParams.set("state", state);
        response.writeHead(302, { location: back.toString() });
        return response.end();
      }
      if (url.pathname === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await readBody(request));
        const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? "")?.[1];
        const [basicId, basicSecret] = basic
          ? Buffer.from(basic, "base64").toString("utf8").split(":").map(decodeURIComponent)
          : [form.get("client_id"), form.get("client_secret")];
        if (basicId !== clientId || basicSecret !== clientSecret) {
          return send(401, { error: "invalid_client" });
        }
        const grant = grants.get(form.get("code") ?? "");
        grants.delete(form.get("code") ?? "");
        if (!grant || grant.redirectUri !== form.get("redirect_uri")) {
          return send(400, { error: "invalid_grant" });
        }
        const verifier = form.get("code_verifier");
        const challenge = verifier
          ? createHash("sha256").update(verifier).digest("base64url")
          : null;
        if (grant.codeChallenge && challenge !== grant.codeChallenge) {
          return send(400, { error: "invalid_grant", error_description: "PKCE" });
        }
        const accessToken = randomBytes(16).toString("hex");
        accessTokens.set(accessToken, grant.user);
        return send(200, {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 300,
          id_token: idToken(grant),
          scope: "openid email profile",
        });
      }
      if (url.pathname === "/userinfo") {
        const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
        const user = token ? accessTokens.get(token) : undefined;
        return user ? send(200, user) : send(401, { error: "invalid_token" });
      }
      return send(404, { error: "not_found" });
    })().catch((error: unknown) => {
      response.writeHead(500);
      response.end(String(error));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
    clientId,
    clientSecret,
    authorizeRequests,
    signInAs(user) {
      current = user;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
