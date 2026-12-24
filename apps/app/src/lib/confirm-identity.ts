import { CONFIRM_REQUIRED } from "./auth-errors";

// Lets an action wait for the "confirm it is you" dialog (components/confirm-identity.tsx), which
// is mounted once at the root, and then run again.

type Ask = () => Promise<boolean>;
let ask: Ask | null = null;

/** The dialog says how to open it; returns how to take that back. */
export function provideConfirmation(open: Ask): () => void {
  ask = open;
  return () => {
    if (ask === open) ask = null;
  };
}

export const isConfirmRequired = (error: unknown): boolean =>
  error instanceof Error && error.message === CONFIRM_REQUIRED;

export type ConfirmedResult<T> = { cancelled: false; value: T } | { cancelled: true };

/** Runs `action`; when the server asks who it is first, asks, and runs it once more. */
export async function withConfirmation<T>(action: () => Promise<T>): Promise<ConfirmedResult<T>> {
  try {
    return { cancelled: false, value: await action() };
  } catch (error) {
    if (!isConfirmRequired(error) || !ask) throw error;
  }
  return (await ask()) ? { cancelled: false, value: await action() } : { cancelled: true };
}
