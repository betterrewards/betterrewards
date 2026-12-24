import { getRequestHeaders } from "@tanstack/react-start/server";
import { CONFIRM_REQUIRED, SIGN_IN_REQUIRED } from "../../lib/auth-errors";
import { getContext } from "../context";
import { oncePerRequest, requestSlot } from "../request-cache";
import type { PartnerAccount } from "../services/onboarding";
import type { SessionUser } from "./auth";
import { confirmedRecently, type Session, type SignedIn, signedInFrom } from "./signed-in";

const sessionSlot = requestSlot<Session>();

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

async function readSession(): Promise<SignedIn | null> {
  return signedInFrom(await currentSession());
}

/**
 * The signed-in user for the current request, or null. Server-only. Looked up once per request:
 * a page load's guard and each of its loaders ask. Someone who still owes the code from their
 * authenticator app is not signed in.
 */
export async function currentUser(): Promise<SessionUser | null> {
  const signedIn = await readSession();
  return signedIn && !signedIn.pending ? signedIn.user : null;
}

/** Whoever signed in on this browser but still owes the code from their app, or null. */
export async function pendingSignIn(): Promise<SessionUser | null> {
  const signedIn = await readSession();
  return signedIn?.pending ? signedIn.user : null;
}

/** The session itself, also while it waits for the code: only for entering that code. */
export async function requireSession(): Promise<SignedIn> {
  const signedIn = await readSession();
  if (!signedIn) throw new HttpError(401, SIGN_IN_REQUIRED);
  return signedIn;
}

/** The signed-in user, who proved recently that it is them (a session can be stolen). */
export async function requireConfirmedUser(): Promise<SignedIn> {
  const signedIn = await requireSession();
  if (signedIn.pending) throw new HttpError(401, SIGN_IN_REQUIRED);
  if (!confirmedRecently(signedIn, new Date())) {
    throw new HttpError(403, CONFIRM_REQUIRED);
  }
  return signedIn;
}

/** For what moves money, hands out keys or gives access: the owner, confirmed recently. */
export async function requireConfirmedOwner(): Promise<SessionUser> {
  await requireOwner();
  return (await requireConfirmedUser()).user;
}

/** The language the signed-in user last used the app in, as stored; null when none is. */
export async function storedUserLocale(): Promise<string | null> {
  const session = await currentSession();
  const locale: unknown = session && "locale" in session.user ? session.user.locale : null;
  return typeof locale === "string" ? locale : null;
}

/** The signed-in account's name and onboarding as the session read them; null when signed out. */
export async function currentAccount(): Promise<PartnerAccount | null> {
  const session = await currentSession();
  if (!session) return null;
  const completed: unknown =
    "onboardingCompletedAt" in session.user ? session.user.onboardingCompletedAt : null;
  return {
    name: session.user.name,
    onboardingCompletedAt:
      completed instanceof Date
        ? completed
        : typeof completed === "string"
          ? new Date(completed)
          : null,
  };
}

function currentSession(): Promise<Session> {
  return oncePerRequest(sessionSlot, () =>
    getContext().auth.api.getSession({ headers: getRequestHeaders() }),
  );
}

export async function requireUser(): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) throw new HttpError(401, SIGN_IN_REQUIRED);
  return user;
}

/** Owner or admin: the admin UI and its API. */
export async function requireStaff(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "admin") throw new HttpError(403, "Admins only");
  return user;
}

export async function requireOwner(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "owner") throw new HttpError(403, "Owner only");
  return user;
}
