import { expect } from "@playwright/test";

/**
 * Polls `read` until it returns something truthy and returns that value: for state the app
 * reaches asynchronously (a webhook processed, a job run, an email sent). Built on
 * `expect.poll`, so a timeout fails with `what` and the last value in the report.
 */
export async function eventually<T>(
  what: string,
  read: () => Promise<T>,
  timeout = 30_000,
): Promise<NonNullable<T>> {
  let value: T | undefined;
  await expect
    .poll(
      async () => {
        value = await read();
        return Boolean(value);
      },
      { message: `waiting for ${what}`, timeout, intervals: [250, 500, 1000, 2000] },
    )
    .toBe(true);
  if (value === undefined || value === null) throw new Error(`no value for ${what}`);
  return value;
}

/**
 * Waits a fixed time, for what cannot be polled for: proving that something does NOT happen
 * after an outside system's documented late delivery. Say why at the call site.
 */
export function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
