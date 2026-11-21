import { createServerFn } from "@tanstack/react-start";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { currentUser, HttpError, requireUser } from "../auth/session.server";
import { getContext } from "../context";
import { programs } from "../db/schema/index";
import { ServiceError } from "../services/errors";
import { applyToProgram } from "../services/partners";
import { getPayeeDetails, payeeInputSchema, savePayeeDetails } from "../services/payees";
import {
  listEntries,
  partnerForUserInProgram,
  partnersForUser,
  portalOverview,
} from "../services/queries";
import { QUEUES } from "../queue";

// Partner portal and the public join page.

/** The portal for one of the account's programs (`program`), defaulting to the first. */
export const getPortal = createServerFn({ method: "GET" })
  .validator(z.object({ program: z.string().max(64).optional() }))
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    const memberships = await partnersForUser(ctx.db, user.id);
    if (memberships.length === 0) throw new HttpError(404, "No partner profile for this account");
    const membership = memberships.find((row) => row.program.id === data.program) ?? memberships[0];
    if (!membership) throw new HttpError(404, "No partner profile for this account");
    const { partner, program } = membership;
    const switcher = memberships.map((row) => ({
      programId: row.program.id,
      name: row.program.name,
      status: row.partner.status,
    }));
    const payee = await getPayeeDetails(ctx.db, ctx.env.AUTH_SECRET, user.id);
    if (partner.status !== "approved" && partner.status !== "suspended") {
      return {
        partner,
        memberships: switcher,
        payee,
        program: { id: program.id, name: program.name },
        overview: null,
        entries: [],
        links: null,
      };
    }
    const [overview, entries] = await Promise.all([
      portalOverview(ctx.db, partner.id, new Date()),
      listEntries(ctx.db, { partnerId: partner.id, limit: 100 }),
    ]);
    const code = overview.codes[0] ?? null;
    const destination = new URL(program.destinationUrl);
    if (code) destination.searchParams.set("via", code);
    return {
      partner,
      memberships: switcher,
      payee,
      program: {
        id: program.id,
        name: program.name,
        rateType: program.rateType,
        rateBps: program.rateBps,
        rateAmount: program.rateAmount,
        rateCurrency: program.rateCurrency,
        durationKind: program.durationKind,
        durationMonths: program.durationMonths,
        holdDays: program.holdDays,
        discountBps: program.discountBps,
      },
      overview,
      entries,
      links: code
        ? {
            via: destination.toString(),
            short: ctx.env.TRACKING_DOMAIN ? `https://${ctx.env.TRACKING_DOMAIN}/${code}` : null,
          }
        : null,
    };
  });

/** How the partner wants to be paid (one setting for all their programs). */
export const savePayeeFn = createServerFn({ method: "POST" })
  .validator(payeeInputSchema)
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    if ((await partnersForUser(ctx.db, user.id)).length === 0) {
      throw new HttpError(403, "Partners only");
    }
    await savePayeeDetails(ctx.db, ctx.env.AUTH_SECRET, user.id, data);
  });

/** Public program info for the join page; no partner or revenue data. */
export const getJoinPage = createServerFn({ method: "GET" })
  .validator(z.object({ slug: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const ctx = getContext();
    const [program] = await ctx.db
      .select({
        id: programs.id,
        name: programs.name,
        slug: programs.slug,
        rateType: programs.rateType,
        rateBps: programs.rateBps,
        rateAmount: programs.rateAmount,
        rateCurrency: programs.rateCurrency,
        durationKind: programs.durationKind,
        durationMonths: programs.durationMonths,
        discountBps: programs.discountBps,
        description: programs.description,
      })
      .from(programs)
      .where(and(eq(programs.slug, data.slug), eq(programs.status, "active")));
    if (!program) throw new ServiceError("not_found", "Program not found", 404);
    const user = await currentUser();
    const [programRow] = await ctx.db
      .select({ id: programs.id })
      .from(programs)
      .where(eq(programs.slug, data.slug));
    const existing =
      user && programRow ? await partnerForUserInProgram(ctx.db, user.id, programRow.id) : null;
    return {
      program,
      viewer: user ? { email: user.email, name: user.name } : null,
      partnerStatus: existing?.partner.status ?? null,
    };
  });

export const applyFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      programSlug: z.string().min(1).max(64),
      name: z.string().trim().min(1).max(120),
      note: z.string().trim().max(1000).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const user = await requireUser();
    const ctx = getContext();
    const partner = await applyToProgram(ctx.db, ctx.account, {
      userId: user.id,
      email: user.email,
      programSlug: data.programSlug,
      name: data.name,
      note: data.note || null,
    });
    // Staff hear about pending applications; auto-approved partners get their welcome email.
    await ctx.jobs.send(
      QUEUES.notification,
      partner.status === "approved"
        ? { type: "partner_approved", partnerId: partner.id }
        : { type: "partner_applied", partnerId: partner.id },
      { singletonKey: `applied:${partner.id}` },
    );
    return { status: partner.status };
  });
