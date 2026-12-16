import { getRequestHeaders } from "@tanstack/react-start/server";
import { SIGN_IN_REQUIRED } from "../../lib/auth-errors";
import { getContext } from "../context";
import { oncePerRequest, requestSlot } from "../request-cache";
import type { PartnerAccount } from "../services/onboarding";
import type { Role, SessionUser } from "./auth";

type Session = Awaited<ReturnType<ReturnType<typeof getContext>["auth"]["api"]["getSession"]>>;
const sessionSlot = requestSlot<Session>();

const isRole = (value: unknown): value is Role =>
  value === "owner" || value === "admin" || value === "partner";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * The signed-in user for the current request, or null. Server-only. Looked up once per request:
 * a page load's guard and each of its loaders ask.
 */
export async function currentUser(): Promise<SessionUser | null> {
  const session = await currentSession();
  if (!session) return null;
  const role: unknown = "role" in session.user ? session.user.role : undefined;
  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
    role: isRole(role) ? role : "partner",
  };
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
