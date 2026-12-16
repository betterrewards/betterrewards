import type { Database } from "../db/index";
import { settings } from "../db/schema/index";
import { oncePerRequest, requestSlot } from "../request-cache";

export type SettingsRow = typeof settings.$inferSelect;

const settingsSlot = requestSlot<SettingsRow | null>();

/**
 * The instance's settings row, null before setup. Read once per GET request: the layout, the
 * overview, the onboarding status and the report currency of one page load all need it.
 */
export function readSettings(db: Database): Promise<SettingsRow | null> {
  return oncePerRequest(settingsSlot, async () => {
    const [row] = await db.select().from(settings);
    return row ?? null;
  });
}
