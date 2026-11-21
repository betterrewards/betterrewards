import { createServerFn } from "@tanstack/react-start";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { currentUser, HttpError, requireUser } from "../auth/session.server";
import { getContext } from "../context";
import { programs } from "../db/schema/index";
import { ServiceError } from "../services/errors";
import { applyToProgram } from "../services/partners";
import { listEntries, partnerForUser, portalOverview } from "../services/queries";

// Partner portal and the public join page.

export const getPortal = createServerFn({ method: "GET" }).handler(async () => {
  const user = await requireUser();
  const ctx = getContext();
  const membership = await partnerForUser(ctx.db, user.id);
  if (!membership) throw new HttpError(404, "No partner profile for this account");
  const { partner, program } = membership;
  if (partner.status !== "approved" && partner.status !== "suspended") {
    return { partner, program: { name: program.name }, overview: null, entries: [], links: null };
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
    program: {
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

/** Public program info for the join page; no partner or revenue data. */
export const getJoinPage = createServerFn({ method: "GET" })
  .validator(z.object({ slug: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const ctx = getContext();
    const [program] = await ctx.db
      .select({
        name: programs.name,
        slug: programs.slug,
        rateType: programs.rateType,
        rateBps: programs.rateBps,
        rateAmount: programs.rateAmount,
        rateCurrency: programs.rateCurrency,
        durationKind: programs.durationKind,
        durationMonths: programs.durationMonths,
        discountBps: programs.discountBps,
      })
      .from(programs)
      .where(and(eq(programs.slug, data.slug), eq(programs.status, "active")));
    if (!program) throw new ServiceError("not_found", "Program not found", 404);
    const user = await currentUser();
    const existing = user ? await partnerForUser(ctx.db, user.id) : null;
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
    return { status: partner.status };
  });
