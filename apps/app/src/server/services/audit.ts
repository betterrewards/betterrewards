import { createId } from "@better-rewards/core";
import type { Executor } from "../db/index";
import { auditEvents } from "../db/schema/index";

export async function recordAudit(
  db: Executor,
  input: {
    type: string;
    actorUserId?: string | null;
    subjectType?: string;
    subjectId?: string;
    data?: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(auditEvents).values({
    id: createId("aud"),
    type: input.type,
    actorUserId: input.actorUserId ?? null,
    subjectType: input.subjectType ?? null,
    subjectId: input.subjectId ?? null,
    data: input.data ?? null,
  });
}
