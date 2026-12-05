/** Why the stores could not describe the app or an offer; the message is shown to the owner. */
export class StoreInfoError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "StoreInfoError";
    this.code = code;
  }
}

/** The code and details of any failure, kept for the admin. */
export function storeProblem(error: unknown): { code: string; message: string } {
  if (error instanceof StoreInfoError) return { code: error.code, message: error.message };
  if (error instanceof Error && error.name === "TimeoutError") {
    return { code: "timeout", message: "The store did not answer in time" };
  }
  const message =
    error instanceof Error ? error.message.slice(0, 300) : "The store could not be read";
  return { code: "failed", message };
}
