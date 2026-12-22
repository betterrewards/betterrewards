import {
  createId,
  importErrorsToCsv,
  isProgramOpen,
  parseCsv,
  type ParsedCsv,
} from "@betterrewards/core";
import { creemCustomerKey } from "@betterrewards/creem";
import { dodoCustomerKey } from "@betterrewards/dodo";
import { paddleCustomerKey } from "@betterrewards/paddle";
import { polarCustomerKey } from "@betterrewards/polar";
import { eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { JobSender } from "../queue";
import { QUEUES, sendJobs } from "../queue";
import type { Database, Executor } from "../db/index";
import { lockKey } from "../db/lock";
import {
  partnerGroups,
  partnerOverrides,
  partners,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  users,
} from "../db/schema/index";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import { normalizeCode } from "../tracking/clicks";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { slugify } from "./programs";
import { enqueueWebhookEvents } from "./webhooks";

// Importing partners and their customers from the old platform. Nothing here
// reads a browser-computed preview: the raw CSV text and the column mapping are re-parsed and
// re-validated on every call, one pure `planImportRows` decides every row against a bulk-read
// snapshot of the current state, and the import re-plans inside its transaction under an
// advisory lock before writing anything in batches. No file content is stored or logged; the
// audit record carries counts only.

export const IMPORT_MAX_ROWS = 2000;
export const IMPORT_MAX_BYTES = 1_000_000;
/** Partners per promotion-code job: one job per partner would mean thousands of queue sends. */
export const PROMOTION_CODE_JOB_PARTNERS = 50;
const INSERT_CHUNK = 500;
/** As when adding one partner by hand. */
const MAX_NAME_LENGTH = 120;

export type ImportKind = "partners" | "customers";

export const PARTNER_IMPORT_FIELDS = [
  "name",
  "email",
  "codes",
  "externalId",
  "group",
  "commission",
] as const;
export const CUSTOMER_IMPORT_FIELDS = [
  "customerId",
  "partnerEmail",
  "partnerCode",
  "firstPaymentDate",
] as const;
export type PartnerImportField = (typeof PARTNER_IMPORT_FIELDS)[number];
export type CustomerImportField = (typeof CUSTOMER_IMPORT_FIELDS)[number];

/** Field -> the header it was matched to (null when the field is not in the file). */
export type ImportMapping = Partial<
  Record<PartnerImportField | CustomerImportField, string | null>
>;

/** The payment providers whose customers can be imported. */
export const IMPORT_CUSTOMER_PROVIDERS = ["stripe", "paddle", "polar", "creem", "dodo"] as const;
export type ImportCustomerProvider = (typeof IMPORT_CUSTOMER_PROVIDERS)[number];

/**
 * How a provider's customer id becomes a `referrals.customer_key`: Stripe's id is the key
 * itself, the web providers keep their plugins' own functions (one table, never hand-built
 * here). The pattern is the documented id shape where the provider has one, so an email or a
 * subscription id pasted in that column is a row error, not a dead row. Polar documents no
 * prefix (its ids are UUIDs), so any token-like id passes.
 */
export const CUSTOMER_KEY_PROVIDERS = {
  stripe: { pattern: /^cus_[A-Za-z0-9]+$/, makeKey: (id: string) => id },
  paddle: { pattern: /^ctm_[A-Za-z0-9]+$/, makeKey: paddleCustomerKey },
  polar: { pattern: /^[A-Za-z0-9_-]{8,128}$/, makeKey: polarCustomerKey },
  creem: { pattern: /^cust_[A-Za-z0-9]+$/, makeKey: creemCustomerKey },
  dodo: { pattern: /^cus_[A-Za-z0-9]+$/, makeKey: dodoCustomerKey },
} as const satisfies Record<
  ImportCustomerProvider,
  { pattern: RegExp; makeKey: (id: string) => string }
>;

export type ImportInput = {
  kind: ImportKind;
  programId: string;
  /** Customers only: which payment provider the customer ids belong to. */
  provider?: ImportCustomerProvider | null;
  csvText: string;
  mapping: ImportMapping;
  /** Providers connected on this instance (customers can only be imported for those). */
  connectedProviders: readonly string[];
  now?: Date;
};

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit-tested without a database)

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

/** A commission percentage cell ("20", "20%", "20.5", or "20,5" in a semicolon file) to bps. */
export function parseCommissionPercent(value: string): number | null | undefined {
  const trimmed = value.trim().replace(/%$/, "").trim();
  if (!trimmed) return null;
  const normalized =
    trimmed.includes(",") && !trimmed.includes(".") ? trimmed.replace(",", ".") : trimmed;
  if (!/^\d+(\.\d+)?$/.test(normalized)) return undefined;
  const bps = Math.round(Number(normalized) * 100);
  return bps >= 0 && bps <= 10_000 ? bps : undefined;
}

/** Several codes in one cell, separated by `|` or whitespace. */
export function splitImportCodes(value: string): string[] {
  return value
    .split(/[|\s]+/)
    .map((code) => code.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// The plan: parsed rows + a bulk-read snapshot -> actions, row errors, counts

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
  referralByCustomerKey: Map<string, string>;
};

export type PlannedAction =
  | {
      type: "create_partner";
      line: number;
      name: string;
      email: string;
      userId: string | null;
      externalId: string | null;
      groupId: string | null;
      codes: string[];
      rateBps: number | null;
    }
  | { type: "add_codes"; line: number; partnerId: string; codes: string[] }
  | { type: "unchanged_partner"; line: number; partnerId: string; email: string }
  | {
      type: "create_customer";
      line: number;
      customerKey: string;
      partnerId: string;
      firstPaymentAt: Date | null;
    }
  | { type: "unchanged_customer"; line: number; partnerId: string; customerKey: string };

export type ImportRowError = {
  line: number;
  code: string;
  message: string;
  /** A value from the file worth showing next to the reason (a group name, a bad code). */
  detail?: string;
  cells: string[];
};

export type PlannedRow = {
  line: number;
  cells: string[];
  /** What the row is about, as written in the file (a name, an email, a customer id). */
  label: string;
  action: PlannedAction | null;
  error: ImportRowError | null;
};

export type ImportCounts = {
  total: number;
  created: number;
  unchanged: number;
  codesAdded: number;
  errors: number;
  noFirstPaymentDate: number;
};

export type ImportPlan = {
  actions: PlannedAction[];
  rows: PlannedRow[];
  errors: ImportRowError[];
  counts: ImportCounts;
};

const fail = (
  line: number,
  cells: string[],
  code: string,
  message: string,
  detail?: string,
): ImportRowError => ({ line, code, message, ...(detail ? { detail } : {}), cells });

/** Why this partner can take no codes or customers, or null when they are in the program. */
function inactivePartnerError(
  line: number,
  cells: string[],
  partner: StatePartner,
): ImportRowError | null {
  if (partner.leftAt) {
    return fail(line, cells, "partner_left", "This partner left the program");
  }
  if (partner.status === "pending") {
    return fail(line, cells, "partner_pending", "This partner has not been approved yet");
  }
  if (partner.status === "rejected") {
    return fail(line, cells, "partner_rejected", "This partner was rejected");
  }
  return null;
}

function generateImportCode(name: string, taken: ReadonlySet<string>): string {
  const base = slugify(name).replaceAll("-", "").slice(0, 16) || "partner";
  const usable = base.length >= 2 ? base : `${base}x`;
  if (!taken.has(usable)) return usable;
  for (let attempt = 2; attempt < 10_000; attempt++) {
    const candidate = `${usable}${attempt}`.slice(0, 63);
    if (!taken.has(candidate)) return candidate;
  }
  return `${usable}x${createId("x").slice(-6)}`;
}

const emailSchema = z.email();

export type PlanImportRowsInput = {
  kind: ImportKind;
  rows: readonly { line: number; cells: readonly string[] }[];
  /** Resolved column index per field, -1 when the field is not mapped. */
  indexOf: (field: PartnerImportField | CustomerImportField) => number;
  state: ImportState;
  now: Date;
  provider?: (typeof CUSTOMER_KEY_PROVIDERS)[ImportCustomerProvider];
};

/**
 * Decides every row. A row is all-or-nothing: the first problem found is its error and no
 * action is planned for it, so the import transaction only ever holds rows that will work.
 * Codes and emails claimed by earlier rows of the same file are tracked here, so a file
 * cannot create two partners with one email or hand one code to two people.
 */
export function planImportRows(input: PlanImportRowsInput): ImportPlan {
  const { state } = input;
  const cell = (cells: readonly string[], field: PartnerImportField | CustomerImportField) => {
    const index = input.indexOf(field);
    return index >= 0 ? (cells[index] ?? "").trim() : "";
  };
  const taken = new Set<string>([
    ...state.referralCodeOwner.keys(),
    ...state.promotionCodeOwner.keys(),
    ...state.requestedCodeOwner.keys(),
  ]);
  const plannedCodes = new Set<string>();
  const seenEmails = new Set<string>();
  const seenExternalIds = new Set<string>();
  const seenCustomerKeys = new Set<string>();

  const actions: PlannedAction[] = [];
  const rows: PlannedRow[] = [];
  const errors: ImportRowError[] = [];
  let codesAdded = 0;
  let noFirstPaymentDate = 0;

  const record = (row: PlannedRow) => {
    rows.push(row);
    if (row.action) actions.push(row.action);
    if (row.error) errors.push(row.error);
  };

  /**
   * Whether `code` (already normalized) is free for `partnerId` — an existing partner may be
   * re-listing a code that is already theirs. Returns the row error when it is not.
   */
  const codeProblem = (
    line: number,
    cells: string[],
    code: string,
    partnerId: string | null,
  ): ImportRowError | null => {
    const referralOwner = state.referralCodeOwner.get(code);
    if (referralOwner) {
      return referralOwner === partnerId
        ? null
        : fail(line, cells, "code_taken", "This code already belongs to another partner", code);
    }
    const promoOwner = state.promotionCodeOwner.get(code);
    if (promoOwner) {
      // A partner's promotion code is their referral code in the payment provider: already theirs.
      return promoOwner === partnerId
        ? null
        : fail(line, cells, "code_taken", "This code is already a promotion code", code);
    }
    const requestedOwner = state.requestedCodeOwner.get(code);
    if (requestedOwner && requestedOwner !== partnerId) {
      return fail(line, cells, "code_taken", "This code was requested by another applicant", code);
    }
    if (plannedCodes.has(code)) {
      return fail(
        line,
        cells,
        "duplicate_in_file",
        "This code appears more than once in the file",
        code,
      );
    }
    return null;
  };

  for (const row of input.rows) {
    const cells = [...row.cells];
    if (input.kind === "partners") {
      const email = cell(cells, "email").toLowerCase();
      const name = cell(cells, "name");
      const label = name || email;
      const groupName = cell(cells, "group");
      const commission = parseCommissionPercent(cell(cells, "commission"));
      const externalIdRaw = cell(cells, "externalId");

      const emailValid = email !== "" && emailSchema.safeParse(email).success;
      let error: ImportRowError | null = null;
      if (!emailValid) {
        error = fail(row.line, cells, "invalid_email", "Enter a valid email address");
      } else if (seenEmails.has(email)) {
        error = fail(
          row.line,
          cells,
          "duplicate_in_file",
          "This email appears more than once in the file",
        );
      }
      if (emailValid) seenEmails.add(email);

      const codes: string[] = [];
      if (!error) {
        for (const raw of splitImportCodes(cell(cells, "codes"))) {
          const code = normalizeCode(raw);
          if (!code) {
            error = fail(
              row.line,
              cells,
              "invalid_code",
              "Codes use 2 to 63 letters, digits, - or _",
              raw,
            );
            break;
          }
          if (!codes.includes(code)) codes.push(code);
        }
      }
      let groupId: string | null = null;
      if (!error && groupName) {
        groupId = state.groupsByName.get(groupName.toLowerCase()) ?? null;
        if (!groupId) {
          error = fail(
            row.line,
            cells,
            "unknown_group",
            "This group does not exist in the program",
            groupName,
          );
        }
      }
      if (!error && commission === undefined) {
        error = fail(
          row.line,
          cells,
          "invalid_commission",
          "Commission must be a percentage between 0 and 100",
        );
      }
      const externalId = externalIdRaw ? externalIdRaw : null;
      if (!error && externalId && externalId.length > 128) {
        error = fail(row.line, cells, "invalid_external_id", "External id is too long");
      }

      const existing = error ? undefined : state.partnersByEmail.get(email);
      if (!error && existing) {
        // An existing partner keeps their status, name, group, terms and external id: only
        // codes they do not have yet are added, and the row says so in the preview.
        const toAdd: string[] = [];
        for (const code of codes) {
          error = codeProblem(row.line, cells, code, existing.id);
          if (error) break;
          if (state.referralCodeOwner.get(code) === existing.id) continue;
          toAdd.push(code);
        }
        if (!error) {
          if (toAdd.length === 0 && codes.length === 0) {
            const hasCodes = (state.codesByPartner.get(existing.id) ?? []).length > 0;
            if (!hasCodes && (existing.status === "approved" || existing.status === "suspended")) {
              const generated = generateImportCode(
                existing.email.split("@")[0] ?? "partner",
                taken,
              );
              toAdd.push(generated);
            }
          }
          // A code is a working link: someone who left or is not approved gets none.
          if (toAdd.length > 0) error = inactivePartnerError(row.line, cells, existing);
        }
        if (!error) {
          for (const code of toAdd) {
            plannedCodes.add(code);
            taken.add(code);
          }
          if (toAdd.length > 0) {
            codesAdded++;
            record({
              line: row.line,
              cells,
              label,
              error: null,
              action: { type: "add_codes", line: row.line, partnerId: existing.id, codes: toAdd },
            });
          } else {
            record({
              line: row.line,
              cells,
              label,
              error: null,
              action: { type: "unchanged_partner", line: row.line, partnerId: existing.id, email },
            });
          }
          continue;
        }
      }

      if (!error && !existing) {
        if (!name) {
          error = fail(row.line, cells, "missing_name", "Enter the partner's name");
        } else if (name.length > MAX_NAME_LENGTH) {
          error = fail(row.line, cells, "name_too_long", "The name is too long");
        } else if (
          externalId &&
          (seenExternalIds.has(externalId) || state.externalIdOwner.has(externalId))
        ) {
          error = fail(
            row.line,
            cells,
            "duplicate_external_id",
            "This external id is already used in the program",
            externalId,
          );
        }
        if (!error) {
          for (const code of codes) {
            error = codeProblem(row.line, cells, code, null);
            if (error) break;
          }
        }
        if (!error) {
          const finalCodes = codes.length > 0 ? codes : [generateImportCode(name, taken)];
          for (const code of finalCodes) {
            plannedCodes.add(code);
            taken.add(code);
          }
          if (externalId) seenExternalIds.add(externalId);
          record({
            line: row.line,
            cells,
            label,
            error: null,
            action: {
              type: "create_partner",
              line: row.line,
              name,
              email,
              userId: state.usersByEmail.get(email) ?? null,
              externalId,
              groupId,
              codes: finalCodes,
              rateBps: commission ?? null,
            },
          });
          continue;
        }
      }

      record({ line: row.line, cells, label, action: null, error });
      continue;
    }

    // Customers.
    const provider = input.provider;
    if (!provider) throw new Error("customer import without a provider");
    const customerRaw = cell(cells, "customerId");
    const customerKey =
      customerRaw && provider.pattern.test(customerRaw) ? provider.makeKey(customerRaw) : null;
    const label = customerRaw;
    let error: ImportRowError | null = null;
    if (!customerRaw) {
      error = fail(
        row.line,
        cells,
        "missing_customer_id",
        "Enter the customer's id in the payment provider",
      );
    } else if (!customerKey) {
      error = fail(
        row.line,
        cells,
        "invalid_customer_id",
        "This does not look like a customer id of the chosen provider",
      );
    } else if (seenCustomerKeys.has(customerKey)) {
      error = fail(
        row.line,
        cells,
        "duplicate_in_file",
        "This customer appears more than once in the file",
      );
    }
    if (customerKey) seenCustomerKeys.add(customerKey);

    const dateCell = cell(cells, "firstPaymentDate");
    const firstPaymentAt = error ? null : parseImportDate(dateCell);
    if (!error && firstPaymentAt === undefined) {
      error = fail(row.line, cells, "invalid_date", "Enter the first payment date as YYYY-MM-DD");
    }
    if (!error && firstPaymentAt && firstPaymentAt.getTime() > input.now.getTime()) {
      error = fail(
        row.line,
        cells,
        "future_date",
        "The first payment date cannot be in the future",
      );
    }

    let partner: StatePartner | undefined;
    if (!error) {
      const email = cell(cells, "partnerEmail").toLowerCase();
      const codeRaw = cell(cells, "partnerCode");
      let byEmail: StatePartner | undefined;
      let byCode: StatePartner | undefined;
      if (email) {
        if (!emailSchema.safeParse(email).success) {
          error = fail(row.line, cells, "invalid_email", "Enter a valid email address");
        } else {
          byEmail = state.partnersByEmail.get(email);
          if (!byEmail) {
            error = fail(
              row.line,
              cells,
              "partner_not_found",
              "No partner with this email is in this program",
            );
          }
        }
      }
      if (!error && codeRaw) {
        const code = normalizeCode(codeRaw);
        if (!code) {
          error = fail(
            row.line,
            cells,
            "invalid_code",
            "Codes use 2 to 63 letters, digits, - or _",
            codeRaw,
          );
        } else {
          const ownerId = state.referralCodeOwner.get(code);
          const owner = ownerId ? state.partnersById.get(ownerId) : undefined;
          if (!owner) {
            error = fail(row.line, cells, "partner_not_found", "No partner has this code");
          } else if (owner.programId !== state.programId) {
            error = fail(
              row.line,
              cells,
              "partner_wrong_program",
              "This code belongs to a partner in another program",
            );
          } else {
            byCode = owner;
          }
        }
      }
      if (!error && !email && !codeRaw) {
        error = fail(
          row.line,
          cells,
          "missing_partner",
          "Say which partner the customer belongs to, by email or by code",
        );
      }
      if (!error && byEmail && byCode && byEmail.id !== byCode.id) {
        error = fail(
          row.line,
          cells,
          "partner_mismatch",
          "The email and the code name different partners",
        );
      }
      partner = byEmail ?? byCode;
      if (!error && partner) {
        error = inactivePartnerError(row.line, cells, partner);
      }
    }

    if (!error && partner && customerKey) {
      const ownerId = state.referralByCustomerKey.get(customerKey);
      if (ownerId === partner.id) {
        record({
          line: row.line,
          cells,
          label,
          error: null,
          action: {
            type: "unchanged_customer",
            line: row.line,
            partnerId: partner.id,
            customerKey,
          },
        });
        continue;
      }
      if (ownerId) {
        error = fail(
          row.line,
          cells,
          "customer_belongs_to_another",
          "This customer already belongs to another partner and is never moved",
        );
      } else {
        if (!firstPaymentAt) noFirstPaymentDate++;
        record({
          line: row.line,
          cells,
          label,
          error: null,
          action: {
            type: "create_customer",
            line: row.line,
            customerKey,
            partnerId: partner.id,
            firstPaymentAt: firstPaymentAt ?? null,
          },
        });
        continue;
      }
    }
    record({ line: row.line, cells, label, action: null, error });
  }

  const created = actions.filter(
    (action) => action.type === "create_partner" || action.type === "create_customer",
  ).length;
  const unchanged = actions.filter(
    (action) => action.type === "unchanged_partner" || action.type === "unchanged_customer",
  ).length;
  return {
    actions,
    rows,
    errors,
    counts: {
      total: input.rows.length,
      created,
      unchanged,
      codesAdded,
      errors: errors.length,
      noFirstPaymentDate,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Reading the current state in bulk, and validating the request as a whole

type ValidatedImport = {
  parsed: ParsedCsv;
  indexOfField: Map<string, number>;
  provider: (typeof CUSTOMER_KEY_PROVIDERS)[ImportCustomerProvider] | null;
  now: Date;
};

const fieldsOf = (kind: ImportKind): readonly string[] =>
  kind === "partners" ? PARTNER_IMPORT_FIELDS : CUSTOMER_IMPORT_FIELDS;

function validateImport(input: ImportInput): ValidatedImport {
  const now = input.now ?? new Date();
  if (new TextEncoder().encode(input.csvText).length > IMPORT_MAX_BYTES) {
    throw new ServiceError("file_too_large", "The file is bigger than 1 MB", 400);
  }
  // Bytes that were not UTF-8 (Excel's older CSV formats) arrive as U+FFFD: names would be lost.
  if (input.csvText.includes("\uFFFD")) {
    throw new ServiceError(
      "invalid_encoding",
      'The file is not UTF-8. In Excel, save it as "CSV UTF-8" and try again.',
      400,
    );
  }
  const parsed = parseCsv(input.csvText);
  if (parsed.headers.length === 0) {
    throw new ServiceError("empty_file", "No header row found", 400);
  }
  const lowered = parsed.headers.map((header) => header.trim().toLowerCase());
  if (new Set(lowered).size !== lowered.length) {
    throw new ServiceError("duplicate_headers", "Two columns have the same heading", 400);
  }
  if (parsed.rows.length + parsed.errors.length > IMPORT_MAX_ROWS) {
    throw new ServiceError("too_many_rows", `At most ${IMPORT_MAX_ROWS} rows in one import`, 400);
  }

  const allowed = fieldsOf(input.kind);
  const indexOfField = new Map<string, number>();
  const usedHeaders = new Set<string>();
  for (const [field, header] of Object.entries(input.mapping)) {
    if (!allowed.includes(field)) {
      throw new ServiceError(
        "invalid_mapping",
        "That column mapping does not belong to this import",
        400,
      );
    }
    if (header === null || header === undefined || header === "") continue;
    const index = parsed.headers.indexOf(header);
    if (index < 0) {
      throw new ServiceError("invalid_mapping", "A mapped column is not in the file", 400);
    }
    if (usedHeaders.has(header)) {
      throw new ServiceError("invalid_mapping", "One column is mapped twice", 400);
    }
    usedHeaders.add(header);
    indexOfField.set(field, index);
  }
  const has = (field: string) => indexOfField.has(field);
  if (input.kind === "partners" && !has("email")) {
    throw new ServiceError("invalid_mapping", "Map an email column to continue", 400);
  }
  if (input.kind === "customers") {
    if (!has("customerId")) {
      throw new ServiceError("invalid_mapping", "Map a customer id column to continue", 400);
    }
    if (!has("partnerEmail") && !has("partnerCode")) {
      throw new ServiceError(
        "invalid_mapping",
        "Map a partner email or partner code column to continue",
        400,
      );
    }
  }

  let provider: ValidatedImport["provider"] = null;
  if (input.kind === "customers") {
    const name = input.provider ?? null;
    if (!name || !(name in CUSTOMER_KEY_PROVIDERS) || !input.connectedProviders.includes(name)) {
      throw new ServiceError(
        "provider_not_connected",
        "Connect the payment provider these customers belong to first",
        400,
      );
    }
    provider = CUSTOMER_KEY_PROVIDERS[name];
  }
  return { parsed, indexOfField, provider, now };
}

type StateRead = { emails: string[]; customerKeys: string[] };

/** The emails and customer keys a file mentions, so the state read only fetches those. */
function stateReadFor(validated: ValidatedImport, input: ImportInput): StateRead {
  const indexOfField = validated.indexOfField;
  const emails = new Set<string>();
  const customerKeys = new Set<string>();
  const provider = validated.provider;
  for (const row of validated.parsed.rows) {
    const at = (field: string) => {
      const index = indexOfField.get(field);
      return index === undefined ? "" : (row.cells[index] ?? "").trim();
    };
    const email = input.kind === "partners" ? at("email") : at("partnerEmail");
    if (email) emails.add(email.toLowerCase());
    if (provider) {
      const raw = at("customerId");
      if (raw && provider.pattern.test(raw)) customerKeys.add(provider.makeKey(raw));
    }
  }
  return { emails: [...emails], customerKeys: [...customerKeys] };
}

/** One bulk snapshot of everything the plan decides against: a handful of queries, never per row. */
async function readImportState(
  db: Executor,
  programId: string,
  read: StateRead,
): Promise<ImportState> {
  const [programRows, programPartners, allReferralCodes, allPromotionCodes, requested, groups] =
    await Promise.all([
      db
        .select({
          status: programs.status,
          endsAt: programs.endsAt,
          couponId: programs.couponId,
        })
        .from(programs)
        .where(eq(programs.id, programId)),
      db
        .select({
          id: partners.id,
          programId: partners.programId,
          status: partners.status,
          leftAt: partners.leftAt,
          email: partners.email,
          externalId: partners.externalId,
        })
        .from(partners)
        .where(eq(partners.programId, programId)),
      db
        .select({ code: referralCodes.code, partnerId: referralCodes.partnerId })
        .from(referralCodes),
      db
        .select({ code: promotionCodes.code, partnerId: promotionCodes.partnerId })
        .from(promotionCodes),
      db
        .select({ id: partners.id, requestedCode: partners.requestedCode })
        .from(partners)
        .where(isNotNull(partners.requestedCode)),
      db
        .select({ id: partnerGroups.id, name: partnerGroups.name })
        .from(partnerGroups)
        .where(eq(partnerGroups.programId, programId)),
    ]);
  const program = programRows[0];
  if (!program) throw notFound("Program");

  const partnersByEmail = new Map<string, StatePartner>();
  const externalIdOwner = new Map<string, string>();
  for (const partner of programPartners) {
    partnersByEmail.set(partner.email.toLowerCase(), {
      id: partner.id,
      programId: partner.programId,
      status: partner.status,
      leftAt: partner.leftAt,
      email: partner.email,
    });
    if (partner.externalId) externalIdOwner.set(partner.externalId, partner.id);
  }

  const referralCodeOwner = new Map<string, string>();
  const codesByPartner = new Map<string, string[]>();
  const programPartnerIds = new Set(programPartners.map((partner) => partner.id));
  for (const row of allReferralCodes) {
    const code = row.code.toLowerCase();
    referralCodeOwner.set(code, row.partnerId);
    if (programPartnerIds.has(row.partnerId)) {
      const list = codesByPartner.get(row.partnerId) ?? [];
      list.push(code);
      codesByPartner.set(row.partnerId, list);
    }
  }
  const promotionCodeOwner = new Map<string, string>(
    allPromotionCodes.map((row) => [row.code.toLowerCase(), row.partnerId]),
  );
  const requestedCodeOwner = new Map<string, string>(
    requested.flatMap((row) =>
      row.requestedCode ? [[row.requestedCode.toLowerCase(), row.id] as const] : [],
    ),
  );

  // The owners of codes in the file may sit in other programs; those partners are read too.
  const ownerIds = [
    ...new Set([...referralCodeOwner.values()].filter((id) => !programPartnerIds.has(id))),
  ];
  const otherPartners = ownerIds.length
    ? await db
        .select({
          id: partners.id,
          programId: partners.programId,
          status: partners.status,
          leftAt: partners.leftAt,
          email: partners.email,
        })
        .from(partners)
        .where(inArray(partners.id, ownerIds))
    : [];
  const partnersById = new Map<string, StatePartner>();
  for (const partner of [...programPartners, ...otherPartners]) {
    partnersById.set(partner.id, {
      id: partner.id,
      programId: partner.programId,
      status: partner.status,
      leftAt: partner.leftAt,
      email: partner.email,
    });
  }

  const [userRows, referralRows] = await Promise.all([
    read.emails.length
      ? db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(inArray(sql`lower(${users.email})`, read.emails))
      : Promise.resolve([] as { id: string; email: string }[]),
    read.customerKeys.length
      ? db
          .select({ customerKey: referrals.customerKey, partnerId: referrals.partnerId })
          .from(referrals)
          .where(inArray(referrals.customerKey, read.customerKeys))
      : Promise.resolve([] as { customerKey: string; partnerId: string }[]),
  ]);

  return {
    programId,
    program,
    partnersByEmail,
    partnersById,
    referralCodeOwner,
    promotionCodeOwner,
    requestedCodeOwner,
    codesByPartner,
    groupsByName: new Map(groups.map((group) => [group.name.toLowerCase(), group.id])),
    externalIdOwner,
    usersByEmail: new Map(userRows.map((user) => [user.email.toLowerCase(), user.id])),
    referralByCustomerKey: new Map(referralRows.map((row) => [row.customerKey, row.partnerId])),
  };
}

function planWithParserErrors(
  validated: ValidatedImport,
  input: ImportInput,
  state: ImportState,
): ImportPlan & { headers: string[] } {
  const plan = planImportRows({
    kind: input.kind,
    rows: validated.parsed.rows,
    indexOf: (field) => validated.indexOfField.get(field) ?? -1,
    state,
    now: validated.now,
    ...(validated.provider ? { provider: validated.provider } : {}),
  });
  const parserErrors: ImportRowError[] = validated.parsed.errors.map((error) => ({
    line: error.line,
    code: "wrong_columns",
    message: error.message,
    cells: error.cells,
  }));
  const errors = [...plan.errors, ...parserErrors].toSorted((a, b) => a.line - b.line);
  return {
    ...plan,
    errors,
    headers: validated.parsed.headers,
    counts: {
      ...plan.counts,
      total: validated.parsed.rows.length + parserErrors.length,
      errors: errors.length,
    },
  };
}

export type ImportPreview = {
  kind: ImportKind;
  counts: ImportCounts;
  rows: PlannedRow[];
  errors: ImportRowError[];
  headers: string[];
};

/** What the preview step shows: the plan against the current state, nothing written. */
export async function previewImport(db: Database, input: ImportInput): Promise<ImportPreview> {
  const validated = validateImport(input);
  const [program] = await db
    .select({ id: programs.id, status: programs.status, endsAt: programs.endsAt })
    .from(programs)
    .where(eq(programs.id, input.programId));
  if (!program) throw notFound("Program");
  if (input.kind === "partners" && !isProgramOpen(program, validated.now)) {
    throw new ServiceError("program_closed", "This program has ended. Restore it first.", 400);
  }
  const state = await readImportState(db, input.programId, stateReadFor(validated, input));
  const plan = planWithParserErrors(validated, input, state);
  return {
    kind: input.kind,
    counts: plan.counts,
    rows: plan.rows,
    errors: plan.errors,
    headers: plan.headers,
  };
}

// ---------------------------------------------------------------------------------------------
// Writing the plan, in batches, inside one transaction

const importConflict = () =>
  new ServiceError(
    "import_conflict",
    "Partners or customers changed while the import was running, so nothing was imported. Run the import again.",
    409,
  );

async function insertInChunks<T>(
  values: T[],
  insert: (chunk: T[]) => Promise<number>,
): Promise<number> {
  let inserted = 0;
  for (let at = 0; at < values.length; at += INSERT_CHUNK) {
    inserted += await insert(values.slice(at, at + INSERT_CHUNK));
  }
  return inserted;
}

export type ImportResult = ImportPreview & {
  createdPartnerIds: string[];
  /** Partners created or given a new code: the ones a promotion code may be due for. */
  changedPartnerIds: string[];
};

export type ImportDeps = {
  jobs: JobSender | null;
  promotions: PromotionCodeIssuer | null;
  actorUserId: string;
  sendApprovalEmails?: boolean;
};

/**
 * Runs the import: locks the program against another import, re-reads the state, re-plans, and
 * writes only rows the plan says will work — in batches, never a query per row. One
 * `partner.updated` delivery per changed partner (batched), no `partner.applied` (imported
 * partners are approved, not applicants), and one audit record with counts only. A conflict
 * that slips past the plan rolls the whole import back; running it again is safe.
 * Promotion codes and approval emails are queued after the commit.
 */
export async function importCsv(
  db: Database,
  deps: ImportDeps,
  input: ImportInput,
): Promise<ImportResult> {
  const validated = validateImport(input);
  const now = validated.now;

  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(`import:${input.programId}`)})`);
    const state = await readImportState(tx, input.programId, stateReadFor(validated, input));
    if (input.kind === "partners" && !isProgramOpen(state.program, now)) {
      throw new ServiceError("program_closed", "This program has ended. Restore it first.", 400);
    }
    const plan = planWithParserErrors(validated, input, state);
    let createdPartnerIds: string[] = [];
    let changedPartnerIds: string[] = [];

    if (input.kind === "partners") {
      const creates = plan.actions.filter(
        (action): action is Extract<PlannedAction, { type: "create_partner" }> =>
          action.type === "create_partner",
      );
      const createsWithIds = creates.map((create) => ({ ...create, id: createId("ptr") }));
      createdPartnerIds = createsWithIds.map((create) => create.id);
      changedPartnerIds = [...createdPartnerIds];

      const insertedPartners = await insertInChunks(
        createsWithIds,
        async (chunk) =>
          (
            await tx
              .insert(partners)
              .values(
                chunk.map((create) => ({
                  id: create.id,
                  userId: create.userId,
                  programId: input.programId,
                  status: "approved" as const,
                  name: create.name,
                  email: create.email,
                  externalId: create.externalId,
                  groupId: create.groupId,
                  statusChangedAt: now,
                  createdAt: now,
                  updatedAt: now,
                })),
              )
              .onConflictDoNothing()
              .returning({ id: partners.id })
          ).length,
      );
      if (insertedPartners !== createsWithIds.length) throw importConflict();

      const overrides = createsWithIds.filter(
        (create): create is (typeof createsWithIds)[number] & { rateBps: number } =>
          create.rateBps !== null,
      );
      await insertInChunks(overrides, async (chunk) => {
        await tx.insert(partnerOverrides).values(
          chunk.map((create) => ({
            partnerId: create.id,
            rateType: "percent" as const,
            rateBps: create.rateBps,
            rateAmount: null,
            rateCurrency: null,
            durationKind: null,
            durationMonths: null,
            holdDays: null,
          })),
        );
        return chunk.length;
      });

      const codeRows: { id: string; partnerId: string; code: string }[] = [];
      for (const create of createsWithIds) {
        for (const code of create.codes) {
          codeRows.push({ id: createId("rfc"), partnerId: create.id, code });
        }
      }
      for (const action of plan.actions) {
        if (action.type === "add_codes") {
          changedPartnerIds.push(action.partnerId);
          for (const code of action.codes) {
            codeRows.push({ id: createId("rfc"), partnerId: action.partnerId, code });
          }
        }
      }
      const insertedCodes = await insertInChunks(
        codeRows,
        async (chunk) =>
          (
            await tx
              .insert(referralCodes)
              .values(chunk.map((row) => ({ ...row, createdAt: now })))
              .onConflictDoNothing()
              .returning({ id: referralCodes.id })
          ).length,
      );
      if (insertedCodes !== codeRows.length) throw importConflict();

      await enqueueWebhookEvents(
        tx,
        changedPartnerIds.map((partnerId) => ({
          type: "partner.updated" as const,
          data: { partner_id: partnerId, program_id: input.programId },
          now,
        })),
      );
      // The batched partner.updated deliveries above are the change notices createPartner
      // emits per partner, in the same payload shape.
    } else {
      const creates = plan.actions.filter(
        (action): action is Extract<PlannedAction, { type: "create_customer" }> =>
          action.type === "create_customer",
      );
      const inserted = await insertInChunks(
        creates,
        async (chunk) =>
          (
            await tx
              .insert(referrals)
              .values(
                chunk.map((create) => ({
                  id: createId("ref"),
                  partnerId: create.partnerId,
                  customerKey: create.customerKey,
                  source: "manual" as const,
                  earnedSince: create.firstPaymentAt,
                  createdAt: create.firstPaymentAt ?? now,
                  updatedAt: now,
                })),
              )
              .onConflictDoNothing({ target: [referrals.customerKey, referrals.tenantId] })
              .returning({ id: referrals.id })
          ).length,
      );
      if (inserted !== creates.length) {
        // A payment raced the import and created one of these referrals: reading back tells
        // unchanged (same partner) from moved (another partner, which rolls everything back).
        const rows = await tx
          .select({ customerKey: referrals.customerKey, partnerId: referrals.partnerId })
          .from(referrals)
          .where(
            inArray(
              referrals.customerKey,
              creates.map((create) => create.customerKey),
            ),
          );
        const ownerByKey = new Map(rows.map((row) => [row.customerKey, row.partnerId]));
        let becameUnchanged = 0;
        for (const create of creates) {
          const owner = ownerByKey.get(create.customerKey);
          if (owner === create.partnerId) becameUnchanged++;
          else if (owner !== undefined) throw importConflict();
        }
        plan.counts = {
          ...plan.counts,
          created: plan.counts.created - becameUnchanged,
          unchanged: plan.counts.unchanged + becameUnchanged,
        };
      }
    }

    await recordAudit(tx, {
      type: input.kind === "partners" ? "partners.imported" : "customers.imported",
      actorUserId: deps.actorUserId,
      subjectType: "program",
      subjectId: input.programId,
      data: {
        kind: input.kind,
        created: plan.counts.created,
        unchanged: plan.counts.unchanged,
        codesAdded: plan.counts.codesAdded,
        errors: plan.counts.errors,
      },
    });
    return { plan, createdPartnerIds, changedPartnerIds, couponId: state.program.couponId };
  });

  // After the commit only: promotion codes go through the queue (a request must not call the
  // payment provider 2,000 times), approval emails are opt-in.
  if (input.kind === "partners" && deps.jobs) {
    if (outcome.couponId && deps.promotions && outcome.changedPartnerIds.length > 0) {
      await enqueuePromotionCodeJobs(deps.jobs, outcome.changedPartnerIds);
    }
    if (deps.sendApprovalEmails) {
      await sendJobs(
        deps.jobs,
        QUEUES.notification,
        outcome.createdPartnerIds.map((partnerId) => ({
          data: { type: "partner_approved", partnerId },
          singletonKey: `approved:${partnerId}`,
        })),
      );
    }
  }

  return {
    kind: input.kind,
    counts: outcome.plan.counts,
    rows: outcome.plan.rows,
    errors: outcome.plan.errors,
    headers: outcome.plan.headers,
    createdPartnerIds: outcome.createdPartnerIds,
    changedPartnerIds: outcome.changedPartnerIds,
  };
}

/** Queues promotion-code jobs in portions of {@link PROMOTION_CODE_JOB_PARTNERS} partners. */
export async function enqueuePromotionCodeJobs(
  jobs: JobSender,
  partnerIds: readonly string[],
): Promise<number> {
  const ids = [...new Set(partnerIds)];
  const portions: { data: { partnerIds: string[] } }[] = [];
  for (let at = 0; at < ids.length; at += PROMOTION_CODE_JOB_PARTNERS) {
    portions.push({ data: { partnerIds: ids.slice(at, at + PROMOTION_CODE_JOB_PARTNERS) } });
  }
  await sendJobs(jobs, QUEUES.promotionCode, portions);
  return portions.length;
}

/** The downloadable file for the rows that were not imported (formula-injection-safe cells). */
export function importErrorCsv(
  headers: readonly string[],
  errors: readonly ImportRowError[],
): string {
  return importErrorsToCsv(
    headers,
    errors.map((error) => ({ line: error.line, message: error.message, cells: error.cells })),
  );
}
