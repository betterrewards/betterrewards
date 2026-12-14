/** A fixed pause. */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Polls `read` until it returns something truthy and returns it, outside the Playwright test
 * runner (the interactive store harnesses); specs use `eventually` (support/poll.ts).
 */
export async function pollUntil<T>(
  what: string,
  read: () => T | Promise<T>,
  timeout = 180_000,
  intervalMs = 2000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== null && value !== false && value !== "" && value !== 0) {
      return value;
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(intervalMs);
  }
}
