import {
  createId,
  parseMajorUnits,
  validateCommissionRate,
  type CommissionRate,
  type CustomerTable,
  type ImportRow,
  type ImportRowError,
  type PartnerTable,
} from "@betterrewards/core";
import { creemCustomerKey } from "@betterrewards/creem";
import { dodoCustomerKey } from "@betterrewards/dodo";
import { paddleCustomerKey } from "@betterrewards/paddle";
import { polarCustomerKey } from "@betterrewards/polar";
import { waffoCustomerKey } from "@betterrewards/waffo";
import { z } from "zod";
import type { partners, programs } from "../db/schema/index";
import { slugify } from "../../lib/links";
import { normalizeCode } from "../tracking/clicks";

// Deciding an import, without a database: standard rows (core's `imports/rows.ts`) and a snapshot of
// the current state in, one action or one error per row out. The preview and the import both
// run this, so what was previewed is what is written unless the state changed in between.

/** As when adding one partner by hand. */
const MAX_NAME_LENGTH = 120;
const MAX_GROUP_NAME_LENGTH = 80;
const MAX_EXTERNAL_ID_LENGTH = 128;
const MAX_DISCOUNT_CODE_LENGTH = 128;

/** The payment providers whose customers can be imported. */
export const IMPORT_CUSTOMER_PROVIDERS = [
  "stripe",
  "paddle",
  "polar",
  "creem",
  "dodo",
  "waffo",
] as const;
export type ImportCustomerProvider = (typeof IMPORT_CUSTOMER_PROVIDERS)[number];

/**
 * How a provider's customer id becomes a `referrals.customer_key`: Stripe's id is the key
 * itself, the web providers keep their plugins' own functions (one table, never hand-built
 * here). The pattern is the documented id shape where the provider has one, so an email or a
 * subscription id pasted in that column is a row error, not a dead row. Polar documents no
 * prefix (its ids are UUIDs), so any token-like id passes. Waffo Pancake knows customers by email
 * address, so that is their id there (or its `cus_…` form, the same address encoded).
 */
export const CUSTOMER_KEY_PROVIDERS = {
  stripe: { pattern: /^cus_[A-Za-z0-9]+$/, makeKey: (id: string) => id },
  paddle: { pattern: /^ctm_[A-Za-z0-9]+$/, makeKey: paddleCustomerKey },
  polar: { pattern: /^[A-Za-z0-9_-]{8,128}$/, makeKey: polarCustomerKey },
  creem: { pattern: /^cust_[A-Za-z0-9]+$/, makeKey: creemCustomerKey },
  dodo: { pattern: /^cus_[A-Za-z0-9]+$/, makeKey: dodoCustomerKey },
  waffo: { pattern: /^cus_[A-Za-z0-9+/_=-]+$|@/, makeKey: waffoCustomerKey },
} as const satisfies Record<
  ImportCustomerProvider,
  { pattern: RegExp; makeKey: (id: string) => string | null }
>;

/** The `referrals.customer_key` of a customer id, or null when it is not one of the provider's. */
export function importCustomerKey(provider: ImportCustomerProvider, id: string): string | null {
  const { pattern, makeKey } = CUSTOMER_KEY_PROVIDERS[provider];
  return pattern.test(id) ? makeKey(id) : null;
}

// ---------------------------------------------------------------------------------------------
// Reading one cell

const DATE_ONLY = /^(\d{4})[-/](\d{2})[-/](\d{2})$/;
const ISO_LIKE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** A first-payment date: a day (UTC midnight) or a full timestamp. Null = no date given. */
export function parseImportDate(value: string): Date | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const day = DATE_ONLY.exec(trimmed);
  if (day) {
    const date = new Date(`${day[1]}-${day[2]}-${day[3]}T00:00:00.000Z`);
    // Reject rollovers like 2026-02-31 instead of silently moving them to March.
    return !Number.isNaN(date.getTime()) &&
      date.toISOString().slice(0, 10) === `${day[1]}-${day[2]}-${day[3]}`
      ? date
      : undefined;
  }
  const time = ISO_LIKE.exec(trimmed);
  if (!time) return undefined;
  // Without a zone it is UTC, like a plain day, not whatever zone the server runs in.
  const date = new Date(`${trimmed.replace(" ", "T")}${time[3] ? "" : "Z"}`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * A commission cell: a percentage ("20", "20%", "20.5", "20,5") or an amount per payment with
 * its currency ("10 USD"). Null = not set. A bare number is always a percentage, and an amount
 * without a three-letter code ("$10") is refused rather than guessed.
 */
export function parseCommission(value: string): CommissionRate | null | undefined {
  const cell = /^(\d+(?:[.,]\d+)?)\s*(%|[A-Za-z]{3})?$/.exec(value.trim());
  if (!cell) return value.trim() ? undefined : null;
  const amount = (cell[1] ?? "").replace(",", ".");
  const unit = cell[2] ?? "%";
  let rate: CommissionRate;
  if (unit === "%") {
    rate = { type: "percent", bps: Math.round(Number(amount) * 100) };
  } else {
    if (!Intl.supportedValuesOf("currency").includes(unit.toUpperCase())) return undefined;
    const currency = unit.toLowerCase();
    const minor = parseMajorUnits(amount, currency);
    if (minor === null) return undefined;
    rate = { type: "flat", amount: minor, currency };
  }
  return validateCommissionRate(rate).length === 0 ? rate : undefined;
}

/** Several codes in one cell, separated by `|` or whitespace. */
export function splitImportCodes(value: string): string[] {
  return value.split(/[|\s]+/).filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// What the plan is decided against, and what it decides

export type StatePartner = {
  id: string;
  programId: string;
  status: (typeof partners.status.enumValues)[number];
  leftAt: Date | null;
  email: string;
};

export type ImportState = {
  programId: string;
  program: {
    status: (typeof programs.status.enumValues)[number];
    endsAt: Date | null;
    couponId: string | null;
  };
  /** This program's partners by lower-cased email. */
  partnersByEmail: Map<string, StatePartner>;
  /** Every partner an imported code might name, by id. */
  partnersById: Map<string, StatePartner>;
  /** Owners by lower-cased code, over every program. */
  referralCodeOwner: Map<string, string>;
  promotionCodeOwner: Map<string, string>;
  requestedCodeOwner: Map<string, string>;
  /** Referral codes per partner (this program's partners). */
  codesByPartner: Map<string, string[]>;
  /** This program's groups by lower-cased name. */
  groupsByName: Map<string, string>;
  /** External ids in use in this program (exact text, as stored). */
  externalIdOwner: Map<string, string>;
  usersByEmail: Map<string, string>;
  /** Accounts that already are a partner in this program, whatever email the partner has. */
  memberUserIds: Set<string>;
  referralByCustomerKey: Map<string, string>;
};

/** A partner the state has, or one this same import creates (known by email until written). */
export type PartnerRef = { id: string } | { newEmail: string };

export type PartnerAction =
  | {
      type: "create_partner";
      line: number;
      name: string;
      email: string;
      userId: string | null;
      externalId: string | null;
      /** An existing group, or the name of one the import creates first. */
      group: { id: string } | { newName: string } | null;
      codes: string[];
      rate: CommissionRate | null;
      discountCodes: string[];
    }
  | {
      type: "add_codes";
      line: number;
      partnerId: string;
      codes: string[];
      discountCodes: string[];
    }
  | { type: "unchanged_partner"; line: number; partnerId: string; discountCodes: string[] };

export type CustomerAction =
  | {
      type: "create_customer";
      line: number;
      customerKey: string;
      partner: PartnerRef;
      firstPaymentAt: Date | null;
    }
  | { type: "unchanged_customer"; line: number; partnerId: string; customerKey: string };

export type PlannedRow<A> = {
  line: number;
  /** What the row is about, as written in the file (a name, an email, a customer id). */
  label: string;
  action: A;
};

export type ImportCounts = {
  total: number;
  created: number;
  unchanged: number;
  codesAdded: number;
  /** Discount codes still to be linked to their partner in the payment provider. */
  discountCodes: number;
  errors: number;
  noFirstPaymentDate: number;
};

/** What happens to one file: rows with something to do, and rows with a problem. */
export type FilePlan<A> = {
  rows: PlannedRow<A>[];
  errors: ImportRowError[];
  counts: ImportCounts;
};

/** A group the file names that the program does not have, and how many new partners are in it. */
export type MissingGroup = { name: string; partners: number };

export type ImportPlan = {
  partners: FilePlan<PartnerAction> | null;
  customers: FilePlan<CustomerAction> | null;
  missingGroups: MissingGroup[];
};

export type PlanImportInput = {
  partners: PartnerTable | null;
  customers: { table: CustomerTable; provider: ImportCustomerProvider } | null;
  /**
   * The groups the import may create, by lower-cased name; "any" while previewing, where the
   * missing ones are only reported.
   */
  newGroups: ReadonlySet<string> | "any";
  state: ImportState;
  now: Date;
};

/** Why a row is skipped; the caller adds the line and the cells. */
type Problem = { problem: string; message: string; detail?: string };

const problem = (code: string, message: string, detail?: string): Problem => ({
  problem: code,
  message,
  ...(detail ? { detail } : {}),
});
const isProblem = (value: object): value is Problem => "problem" in value;

const isEmail = (value: string) => z.email().safeParse(value).success;
const invalidEmail = () => problem("invalid_email", "Enter a valid email address");
const invalidCode = (code: string) =>
  problem("invalid_code", "Codes use 2 to 63 letters, digits, - or _", code);

const skippedPartner = (line: number) =>
  problem(
    "partner_skipped",
    `This partner is on line ${line} of the partners file, which has a problem`,
    String(line),
  );
const sameRef = (a: PartnerRef, b: PartnerRef) =>
  "id" in a ? "id" in b && a.id === b.id : "newEmail" in b && a.newEmail === b.newEmail;

/** Why this partner can take no codes or customers, or null when they are in the program. */
function inactivePartner(partner: StatePartner): Problem | null {
  if (partner.leftAt) return problem("partner_left", "This partner left the program");
  if (partner.status === "pending") {
    return problem("partner_pending", "This partner has not been approved yet");
  }
  if (partner.status === "rejected") {
    return problem("partner_rejected", "This partner was rejected");
  }
  return null;
}

function generateImportCode(name: string, isTaken: (code: string) => boolean): string {
  const base = slugify(name).replaceAll("-", "").slice(0, 16) || "partner";
  const usable = base.length >= 2 ? base : `${base}x`;
  if (!isTaken(usable)) return usable;
  for (let attempt = 2; attempt < 10_000; attempt++) {
    const candidate = `${usable}${attempt}`;
    if (!isTaken(candidate)) return candidate;
  }
  return `${usable}x${createId("x").slice(-6)}`;
}

/** Decides every row of one file: an action, or the first problem found and nothing done. */
function planFile<F extends string, A extends object>(
  table: { rows: ImportRow<F>[]; errors: ImportRowError[] },
  labelOf: (values: ImportRow<F>["values"]) => string,
  decide: (row: ImportRow<F>) => A | Problem,
  count: (actions: A[]) => Partial<ImportCounts>,
): FilePlan<A> {
  const rows: PlannedRow<A>[] = [];
  const errors = [...table.errors];
  for (const row of table.rows) {
    const decided = decide(row);
    if (isProblem(decided)) {
      const { problem: code, ...reason } = decided;
      const label = labelOf(row.values);
      errors.push({ line: row.line, code, ...reason, ...(label && { label }), cells: row.cells });
    } else {
      rows.push({ line: row.line, label: labelOf(row.values), action: decided });
    }
  }
  return {
    rows,
    errors: errors.toSorted((a, b) => a.line - b.line),
    counts: {
      total: table.rows.length + table.errors.length,
      created: 0,
      unchanged: 0,
      codesAdded: 0,
      discountCodes: 0,
      noFirstPaymentDate: 0,
      ...count(rows.map((row) => row.action)),
      errors: errors.length,
    },
  };
}

/**
 * Decides an import. A row is all-or-nothing: the first problem found is its error and no
 * action is planned for it, so the import transaction only ever holds rows that will work.
 * Partners are decided first and customers against the outcome, so a customer may belong to a
 * partner this same import creates. Codes and emails claimed by earlier rows are tracked, so a
 * file cannot create two partners with one email or hand one code to two people.
 */
export function planImport(input: PlanImportInput): ImportPlan {
  const { state } = input;
  const partnerRows = input.partners?.rows ?? [];

  /** What the rows decided so far have taken: codes and new partners, by the row's email. */
  const codeClaimedBy = new Map<string, string>();
  const seenEmails = new Set<string>();
  const newPartners = new Set<string>();
  const seenExternalIds = new Set<string>();
  const missingGroups = new Map<string, MissingGroup>();
  /** Partners-file rows with a problem: whose customers and codes cannot be placed, by line. */
  const skippedEmails = new Map<string, number>();
  const skippedCodes = new Map<string, number>();

  // Codes a later row brings along are links people already share: a generated code never
  // gets in their way.
  const listedCodes = new Set(
    partnerRows.flatMap(({ values }) =>
      splitImportCodes(`${values.codes ?? ""} ${values.discountCodes ?? ""}`).map((code) =>
        code.toLowerCase(),
      ),
    ),
  );
  const isTaken = (code: string) =>
    listedCodes.has(code) ||
    codeClaimedBy.has(code) ||
    state.referralCodeOwner.has(code) ||
    state.promotionCodeOwner.has(code) ||
    state.requestedCodeOwner.has(code);

  /** Whether this row's partner may have the code: nobody else has it, here or in the file. */
  const codeConflict = (code: string, email: string, partnerId: string | null): Problem | null => {
    const key = code.toLowerCase();
    for (const owners of [
      state.referralCodeOwner,
      state.promotionCodeOwner,
      state.requestedCodeOwner,
    ]) {
      const owner = owners.get(key);
      if (owner && owner !== partnerId) {
        return problem("code_taken", "This code is already taken", code);
      }
    }
    const claimedBy = codeClaimedBy.get(key);
    return claimedBy && claimedBy !== email
      ? problem("duplicate_in_file", "This code appears more than once in the file", code)
      : null;
  };

  const planPartner = ({ line, values }: PartnerTable["rows"][number]): PartnerAction | Problem => {
    const email = (values.email ?? "").toLowerCase();
    if (!isEmail(email)) return invalidEmail();
    if (seenEmails.has(email)) {
      return problem("duplicate_in_file", "This email appears more than once in the file");
    }
    seenEmails.add(email);
    const existing = state.partnersByEmail.get(email);

    const codes = new Set<string>();
    for (const raw of splitImportCodes(values.codes ?? "")) {
      const code = normalizeCode(raw);
      if (!code) return invalidCode(raw);
      codes.add(code);
    }
    // By lower-cased text, kept as written: the payment provider shows them that way.
    const discountCodes = new Map<string, string>();
    for (const code of splitImportCodes(values.discountCodes ?? "")) {
      if (code.length > MAX_DISCOUNT_CODE_LENGTH) return invalidCode(code.slice(0, 40));
      const key = code.toLowerCase();
      if (!existing || state.promotionCodeOwner.get(key) !== existing.id) {
        discountCodes.set(key, code);
      }
    }
    const externalId = values.externalId ?? null;
    if (externalId && externalId.length > MAX_EXTERNAL_ID_LENGTH) {
      return problem("invalid_external_id", "External id is too long");
    }

    const claim = (added: readonly string[]) => {
      for (const code of [...added, ...discountCodes.keys()]) codeClaimedBy.set(code, email);
    };

    if (existing) {
      // An existing partner keeps their status, name, group, terms and external id: only
      // codes they do not have yet are added, and the row says so in the preview.
      const added = [...codes].filter((code) => state.referralCodeOwner.get(code) !== existing.id);
      for (const code of [...added, ...discountCodes.values()]) {
        const conflict = codeConflict(code, email, existing.id);
        if (conflict) return conflict;
      }
      const isMember = existing.status === "approved" || existing.status === "suspended";
      if (codes.size === 0 && isMember && !state.codesByPartner.get(existing.id)?.length) {
        added.push(generateImportCode(email.split("@")[0] ?? "", isTaken));
      }
      // A code is a working link: someone who left or is not approved gets none.
      const inactive = added.length + discountCodes.size > 0 ? inactivePartner(existing) : null;
      if (inactive) return inactive;
      claim(added);
      const known = { line, partnerId: existing.id, discountCodes: [...discountCodes.values()] };
      return added.length > 0
        ? { type: "add_codes", ...known, codes: added }
        : { type: "unchanged_partner", ...known };
    }

    const name = values.name ?? "";
    if (!name) return problem("missing_name", "Enter the partner's name");
    if (name.length > MAX_NAME_LENGTH) return problem("name_too_long", "The name is too long");
    // Terms are read for new partners only: an existing one keeps theirs whatever the row says.
    const rate = parseCommission(values.commission ?? "");
    if (rate === undefined) {
      return problem(
        "invalid_commission",
        "Commission must be a percentage from 0 to 100, or an amount with its currency (10 USD)",
        values.commission,
      );
    }
    if (externalId && (seenExternalIds.has(externalId) || state.externalIdOwner.has(externalId))) {
      return problem(
        "duplicate_external_id",
        "This external id is already used in the program",
        externalId,
      );
    }
    const userId = state.usersByEmail.get(email) ?? null;
    if (userId && state.memberUserIds.has(userId)) {
      return problem(
        "already_partner",
        "The account with this email is already a partner in the program, under another email",
      );
    }
    for (const code of [...codes, ...discountCodes.values()]) {
      const conflict = codeConflict(code, email, null);
      if (conflict) return conflict;
    }
    const groupName = values.group;
    const groupKey = groupName?.toLowerCase();
    let group: { id: string } | { newName: string } | null = null;
    if (groupName && groupKey) {
      const groupId = state.groupsByName.get(groupKey);
      if (groupName.length > MAX_GROUP_NAME_LENGTH) {
        return problem("invalid_group", "The group name is too long", groupName.slice(0, 40));
      }
      if (!groupId && input.newGroups !== "any" && !input.newGroups.has(groupKey)) {
        return problem("unknown_group", "This group does not exist in the program", groupName);
      }
      group = groupId ? { id: groupId } : { newName: groupKey };
      if (!groupId) {
        const missing = missingGroups.get(groupKey) ?? { name: groupName, partners: 0 };
        missingGroups.set(groupKey, { ...missing, partners: missing.partners + 1 });
      }
    }

    const finalCodes = codes.size > 0 ? [...codes] : [generateImportCode(name, isTaken)];
    claim(finalCodes);
    newPartners.add(email);
    if (externalId) seenExternalIds.add(externalId);
    return {
      type: "create_partner",
      line,
      name,
      email,
      userId,
      externalId,
      group,
      codes: finalCodes,
      rate,
      discountCodes: [...discountCodes.values()],
    };
  };

  const partnersPlan = input.partners
    ? planFile(
        input.partners,
        (values) => values.name ?? values.email ?? "",
        (row) => {
          const decided = planPartner(row);
          if (isProblem(decided)) noteSkipped(row);
          return decided;
        },
        (actions: PartnerAction[]) => ({
          created: actions.filter(({ type }) => type === "create_partner").length,
          unchanged: actions.filter(({ type }) => type === "unchanged_partner").length,
          codesAdded: actions.filter(({ type }) => type === "add_codes").length,
          discountCodes: actions.reduce((sum, action) => sum + action.discountCodes.length, 0),
        }),
      )
    : null;

  /**
   * Remembers whose row was skipped, so their customers are reported as waiting for that row.
   * Its codes too: one may be taken here by someone else (that is often why the row failed),
   * and that person must not get this partner's customers. Codes the partner already holds
   * here stay theirs.
   */
  function noteSkipped({ line, values }: PartnerTable["rows"][number]): void {
    const email = (values.email ?? "").toLowerCase();
    const existing = state.partnersByEmail.get(email);
    if (email && !existing && !newPartners.has(email)) skippedEmails.set(email, line);
    for (const raw of splitImportCodes(values.codes ?? "")) {
      const code = normalizeCode(raw);
      if (!code || codeClaimedBy.get(code) === email) continue;
      if (!existing || state.referralCodeOwner.get(code) !== existing.id) {
        skippedCodes.set(code, line);
      }
    }
  }

  const partnerByEmail = (email: string): PartnerRef | Problem => {
    if (!isEmail(email)) return invalidEmail();
    const existing = state.partnersByEmail.get(email);
    if (existing) return { id: existing.id };
    if (newPartners.has(email)) return { newEmail: email };
    const skipped = skippedEmails.get(email);
    return skipped
      ? skippedPartner(skipped)
      : problem("partner_not_found", "No partner with this email is in this program", email);
  };

  const partnerByCode = (raw: string): PartnerRef | Problem => {
    const code = normalizeCode(raw);
    if (!code) return invalidCode(raw);
    const skipped = skippedCodes.get(code);
    if (skipped) return skippedPartner(skipped);
    const claimedBy = codeClaimedBy.get(code);
    if (claimedBy) return partnerByEmail(claimedBy);
    const owner = state.partnersById.get(
      state.referralCodeOwner.get(code) ?? state.promotionCodeOwner.get(code) ?? "",
    );
    if (!owner) return problem("partner_not_found", "No partner has this code", raw);
    return owner.programId === state.programId
      ? { id: owner.id }
      : problem("partner_wrong_program", "This code belongs to a partner in another program", raw);
  };

  /** The partner a customer row names. The email decides; a code must not contradict it. */
  const customerPartner = (
    values: CustomerTable["rows"][number]["values"],
  ): PartnerRef | Problem => {
    const { partnerEmail, partnerCode } = values;
    if (!partnerEmail && !partnerCode) {
      return problem(
        "missing_partner",
        "Say which partner the customer belongs to, by email or by code",
      );
    }
    const byEmail = partnerEmail ? partnerByEmail(partnerEmail.toLowerCase()) : null;
    if (byEmail && isProblem(byEmail)) return byEmail;
    const byCode = partnerCode ? partnerByCode(partnerCode) : null;
    if (byCode && isProblem(byCode)) {
      // A code whose own row was skipped says nothing against an email that is known.
      if (!byEmail || byCode.problem !== "partner_skipped") return byCode;
      return byEmail;
    }
    if (byEmail && byCode && !sameRef(byEmail, byCode)) {
      return problem("partner_mismatch", "The email and the code name different partners");
    }
    const partner = byEmail ?? byCode;
    if (!partner) return problem("partner_not_found", "No such partner in this program");
    const existing = "id" in partner ? state.partnersById.get(partner.id) : undefined;
    return (existing && inactivePartner(existing)) ?? partner;
  };

  const seenCustomers = new Set<string>();
  const planCustomer =
    (provider: ImportCustomerProvider) =>
    ({ line, values }: CustomerTable["rows"][number]): CustomerAction | Problem => {
      if (!values.customerId) {
        return problem("missing_customer_id", "Enter the customer's id in the payment provider");
      }
      const customerKey = importCustomerKey(provider, values.customerId);
      if (!customerKey) {
        return problem(
          "invalid_customer_id",
          "This does not look like a customer id of the chosen provider",
        );
      }
      if (seenCustomers.has(customerKey)) {
        return problem("duplicate_in_file", "This customer appears more than once in the file");
      }
      seenCustomers.add(customerKey);

      const firstPaymentAt = parseImportDate(values.firstPaymentDate ?? "");
      if (firstPaymentAt === undefined) {
        return problem("invalid_date", "Enter the first payment date as YYYY-MM-DD");
      }
      if (firstPaymentAt && firstPaymentAt.getTime() > input.now.getTime()) {
        return problem("future_date", "The first payment date cannot be in the future");
      }
      const partner = customerPartner(values);
      if (isProblem(partner)) return partner;

      const owner = state.referralByCustomerKey.get(customerKey);
      if (!owner) return { type: "create_customer", line, customerKey, partner, firstPaymentAt };
      return "id" in partner && partner.id === owner
        ? { type: "unchanged_customer", line, partnerId: owner, customerKey }
        : problem(
            "customer_belongs_to_another",
            "This customer already belongs to another partner and is never moved",
          );
    };

  const customersPlan = input.customers
    ? planFile(
        input.customers.table,
        (values) => values.customerId ?? values.partnerEmail ?? values.partnerCode ?? "",
        planCustomer(input.customers.provider),
        (actions: CustomerAction[]) => ({
          created: actions.filter(({ type }) => type === "create_customer").length,
          unchanged: actions.filter(({ type }) => type === "unchanged_customer").length,
          noFirstPaymentDate: actions.filter(
            (action) => action.type === "create_customer" && !action.firstPaymentAt,
          ).length,
        }),
      )
    : null;

  return {
    partners: partnersPlan,
    customers: customersPlan,
    missingGroups: [...missingGroups.values()],
  };
}
