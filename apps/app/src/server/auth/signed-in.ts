import type { Auth, Role, SessionUser } from "./auth";

export type Session = Awaited<ReturnType<Auth["api"]["getSession"]>>;

/** How long someone who proved who they are may touch money and keys without another code. */
export const CONFIRMED_FOR_MS = 30 * 60_000;

export type SignedIn = {
  user: SessionUser;
  sessionId: string;
  secondFactorEnabled: boolean;
  /** Signed in, but the code from the authenticator app was not entered yet. */
  pending: boolean;
  /** When they last proved it is them (`sessions.confirmed_at`). */
  confirmedAt: Date | null;
};

const isRole = (value: unknown): value is Role =>
  value === "owner" || value === "admin" || value === "partner";

const asDate = (value: unknown): Date | null =>
  value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;

/** What a session says about whoever holds it. */
export function signedInFrom(found: Session): SignedIn | null {
  if (!found) return null;
  const { user, session } = found;
  const role: unknown = "role" in user ? user.role : undefined;
  const secondFactorEnabled = "secondFactorEnabled" in user && user.secondFactorEnabled === true;
  const secondFactorAt = asDate("secondFactorAt" in session ? session.secondFactorAt : null);
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image ?? null,
      role: isRole(role) ? role : "partner",
    },
    sessionId: session.id,
    secondFactorEnabled,
    pending: secondFactorEnabled && secondFactorAt === null,
    confirmedAt: asDate("confirmedAt" in session ? session.confirmedAt : null),
  };
}

export const confirmedRecently = (signedIn: SignedIn, now: Date): boolean =>
  signedIn.confirmedAt !== null &&
  signedIn.confirmedAt.getTime() >= now.getTime() - CONFIRMED_FOR_MS;
