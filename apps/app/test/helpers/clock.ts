/** Fixed instant for integration suites: business time never comes from the wall clock. */
export const NOW = new Date("2026-06-10T08:00:00.000Z");
export const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);
