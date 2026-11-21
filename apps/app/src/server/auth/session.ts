import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { getContext } from "../context";
import type { Role, SessionUser } from "./auth";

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

/** The signed-in user for the current request, or null. Server-only. */
export async function currentUser(): Promise<SessionUser | null> {
  const session = await getContext().auth.api.getSession({ headers: getRequestHeaders() });
  if (!session) return null;
  const role: unknown = "role" in session.user ? session.user.role : undefined;
  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
    role: isRole(role) ? role : "partner",
  };
}

export async function requireUser(): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) throw new HttpError(401, "Sign in required");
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

/** For route guards: who is signed in (no data beyond what the UI shows). */
export const getViewer = createServerFn({ method: "GET" }).handler(async () => currentUser());
