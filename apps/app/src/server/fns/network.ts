import { createServerFn } from "@tanstack/react-start";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { requireOwner, requireStaff } from "../auth/session.server";
import { promotionCodeIssuer } from "../billing/connectors";
import { getContext } from "../context";
import { programs } from "../db/schema/index";
import { recordAudit } from "../services/audit";
import { notFound } from "../services/errors";
import {
  connectNetwork,
  decideNetworkApplication,
  disconnectNetwork,
  enqueueNetworkSync,
  listNetworkApplications,
  networkStatus,
  resolveNetworkConfig,
  rotateNetworkKey,
  setSyncPartnerIndex,
} from "../services/network";
import { QUEUES } from "../queue";

// Admin → Network: the optional connection to a betterrewards network.

export const getNetworkFn = createServerFn({ method: "GET" }).handler(async () => {
  const viewer = await requireStaff();
  const { db, env } = getContext();
  const [status, applications, programRows] = await Promise.all([
    networkStatus(db, env),
    listNetworkApplications(db),
    db
      .select({ id: programs.id, name: programs.name, networkListed: programs.networkListed })
      .from(programs)
      .where(eq(programs.status, "active"))
      .orderBy(asc(programs.createdAt)),
  ]);
  return { status, applications, programs: programRows, viewerRole: viewer.role };
});

export const connectNetworkFn = createServerFn({ method: "POST" })
  .validator(z.object({ code: z.string().trim().min(8).max(64) }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    const result = await connectNetwork(
      ctx.db,
      ctx.network,
      { code: data.code, actorUserId: owner.id },
      { authSecret: ctx.env.AUTH_SECRET },
    );
    await enqueueNetworkSync(ctx.db, ctx.jobs);
    return result;
  });

export const disconnectNetworkFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  const config = await resolveNetworkConfig(ctx.db, ctx.env);
  await disconnectNetwork(ctx.db, config, owner.id);
});

export const setProgramListedFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1).max(64), listed: z.boolean() }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    const updated = await ctx.db
      .update(programs)
      .set({ networkListed: data.listed })
      .where(and(eq(programs.id, data.id), eq(programs.status, "active")))
      .returning({ id: programs.id });
    if (updated.length === 0) throw notFound("Program");
    await recordAudit(ctx.db, {
      type: data.listed ? "program.network_listed" : "program.network_unlisted",
      actorUserId: owner.id,
      subjectType: "program",
      subjectId: data.id,
    });
    await enqueueNetworkSync(ctx.db, ctx.jobs);
  });

export const setSyncPartnerIndexFn = createServerFn({ method: "POST" })
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const ctx = getContext();
    await setSyncPartnerIndex(ctx.db, data.enabled, owner.id);
    await enqueueNetworkSync(ctx.db, ctx.jobs);
  });

export const decideNetworkApplicationFn = createServerFn({ method: "POST" })
  .validator(
    z.object({ id: z.string().min(1).max(128), decision: z.enum(["approved", "rejected"]) }),
  )
  .handler(async ({ data }) => {
    const user = await requireStaff();
    const ctx = getContext();
    const { created } = await decideNetworkApplication(
      ctx.db,
      { id: data.id, decision: data.decision, actorUserId: user.id },
      new Date(),
      await promotionCodeIssuer(getContext()),
    );
    for (const partnerId of created) {
      await ctx.jobs.send(
        QUEUES.notification,
        { type: "partner_approved", partnerId },
        { singletonKey: `approved:${partnerId}` },
      );
    }
    await enqueueNetworkSync(ctx.db, ctx.jobs);
  });

/** Switches the registration to NETWORK_PRIVATE_KEY (signed with the previous key). */
export const rotateNetworkKeyFn = createServerFn({ method: "POST" }).handler(async () => {
  const owner = await requireOwner();
  const ctx = getContext();
  const config = await resolveNetworkConfig(ctx.db, ctx.env);
  await rotateNetworkKey(ctx.db, config, owner.id);
});
