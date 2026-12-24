import { randomInt } from "node:crypto";
import { CLICK_ID_PREFIX, type ClickReference, parseClickId } from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { openBlock, sealBlock, secretCandidates } from "../crypto";
import type { Executor } from "../db/index";
import { clicks, partners } from "../db/schema/index";
import type { ProviderSecretsEnv } from "../env-fields";

// The id of a link click says whose click it is and when it happened, so that both can be read
// from the id alone. It is one enciphered block, and looks like the random ids before it: a
// visitor learns nothing from it (a partner's number would tell how many partners there are),
// and cannot make one up or change the time of one.
//
//   time (42 bits, Unix ms) | partner number (28) | random (18) | zeros (40)
//
// The zeros are the check: any other block, a random id included, opens to 40 zero bits once in
// 2^40 times.

const PURPOSE = "click-id";
const PARTNER_BITS = 28n;
const RANDOM_BITS = 18n;
const CHECK_BITS = 40n;

const lowBits = (value: bigint, bits: bigint) => value & ((1n << bits) - 1n);

/** The secrets click ids are sealed with. */
export type ClickSecretsEnv = Pick<ProviderSecretsEnv, "AUTH_SECRET" | "PREVIOUS_AUTH_SECRET">;

/** Where clicks are recorded and looked up. An `AppContext` is one. */
export type ClickContext<Db extends Executor = Executor> = { db: Db; env: ClickSecretsEnv };

export type SealedClick = { partnerNumber: number; occurredAt: Date };

export function sealClickId(env: ClickSecretsEnv, click: SealedClick): string {
  const time = BigInt(click.occurredAt.getTime());
  const partner = BigInt(click.partnerNumber);
  if (partner >= 1n << PARTNER_BITS) throw new Error("Partner number too large for a click id");
  const random = BigInt(randomInt(2 ** Number(RANDOM_BITS)));
  const block = ((((time << PARTNER_BITS) | partner) << RANDOM_BITS) | random) << CHECK_BITS;
  const sealed = sealBlock(
    env.AUTH_SECRET,
    PURPOSE,
    Buffer.from(block.toString(16).padStart(32, "0"), "hex"),
  );
  return `${CLICK_ID_PREFIX}_${sealed.toString("hex")}`;
}

/** What a sealed id says; null for a random id (an entered code, an older click) or a made-up one. */
export function openClickId(env: ClickSecretsEnv, clickId: string): SealedClick | null {
  const id = parseClickId(clickId);
  if (!id) return null;
  const sealed = Buffer.from(id.slice(CLICK_ID_PREFIX.length + 1), "hex");
  for (const secret of secretCandidates([env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET])) {
    const block = BigInt(`0x${openBlock(secret, PURPOSE, sealed).toString("hex")}`);
    if (lowBits(block, CHECK_BITS) !== 0n) continue;
    const content = block >> (CHECK_BITS + RANDOM_BITS);
    return {
      partnerNumber: Number(lowBits(content, PARTNER_BITS)),
      occurredAt: new Date(Number(content >> PARTNER_BITS)),
    };
  }
  return null;
}

export type RecordedClick = ClickReference & { source: (typeof clicks.$inferSelect)["source"] };

/**
 * The click behind an id: the one way attribution looks clicks up. The recorded click decides;
 * an id that says something else is reported, as ids are to stand on their own later.
 */
export async function findClick(ctx: ClickContext, clickId: string): Promise<RecordedClick | null> {
  const [row] = await ctx.db
    .select({
      clickId: clicks.id,
      partnerId: clicks.partnerId,
      source: clicks.source,
      createdAt: clicks.createdAt,
      partnerNumber: partners.number,
    })
    .from(clicks)
    .innerJoin(partners, eq(partners.id, clicks.partnerId))
    .where(eq(clicks.id, clickId));
  if (!row) return null;
  const { partnerNumber, ...click } = row;
  const sealed = openClickId(ctx.env, clickId);
  if (
    sealed &&
    (sealed.partnerNumber !== partnerNumber ||
      sealed.occurredAt.getTime() !== click.createdAt.getTime())
  ) {
    console.error(`[clicks] ${clickId} does not say what was recorded for it`);
  }
  return click;
}
