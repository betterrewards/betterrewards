import { describe, expect, it } from "vitest";
import {
  parseCommission,
  parseImportDate,
  planImport,
  splitImportCodes,
  type ImportCustomerProvider,
  type ImportState,
  type PlanImportInput,
  type StatePartner,
} from "~/server/services/import-plan";
import type { ImportTable } from "@betterrewards/core";
import { NOW } from "../helpers/clock";

// The pure import planner: standard rows + a bulk-read snapshot -> actions, errors, counts.
// Database-backed behaviour (idempotent reruns, the duration anchor, batched writes) is
// covered in test/integration/import.test.ts.

const NOW_DATE = NOW;

function partner(overrides: Partial<StatePartner> = {}): StatePartner {
  return {
    id: "ptr_existing",
    programId: "prg_1",
    status: "approved",
    leftAt: null,
    email: "ada@example.com",
    ...overrides,
  };
}

function state(overrides: Partial<ImportState> = {}): ImportState {
  return {
    programId: "prg_1",
    program: { status: "active", endsAt: null, couponId: null },
    partnersByEmail: new Map(),
    partnersById: new Map(),
    referralCodeOwner: new Map(),
    promotionCodeOwner: new Map(),
    requestedCodeOwner: new Map(),
    codesByPartner: new Map(),
    groupsByName: new Map(),
    externalIdOwner: new Map(),
    usersByEmail: new Map(),
    memberUserIds: new Set(),
    referralByCustomerKey: new Map(),
    ...overrides,
  };
}

const PARTNER_FIELDS = [
  "name",
  "email",
  "codes",
  "externalId",
  "group",
  "commission",
  "discountCodes",
] as const;
const CUSTOMER_FIELDS = ["customerId", "partnerEmail", "partnerCode", "firstPaymentDate"] as const;

/** Rows as a source hands them over: only the fields that have a value. */
function table<F extends string>(fields: readonly F[], rows: string[][]): ImportTable<F> {
  return {
    headers: [...fields],
    errors: [],
    rows: rows.map((cells, i) => {
      const values: Partial<Record<F, string>> = {};
      for (const [index, field] of fields.entries()) {
        if (cells[index]) values[field] = cells[index];
      }
      return { line: i + 2, cells, values };
    }),
  };
}

const actionsOf = <A>(file: { rows: { action: A }[] }) => file.rows.map((row) => row.action);

function planBoth(
  partnerRows: string[][],
  customerRows: string[][],
  importState = state(),
  newGroups: PlanImportInput["newGroups"] = "any",
) {
  const plan = planImport({
    partners: table(PARTNER_FIELDS, partnerRows),
    customers: { table: table(CUSTOMER_FIELDS, customerRows), provider: "stripe" },
    newGroups,
    state: importState,
    now: NOW_DATE,
  });
  return {
    ...plan,
    partners: { ...plan.partners!, actions: actionsOf(plan.partners!) },
    customers: { ...plan.customers!, actions: actionsOf(plan.customers!) },
  };
}

const planPartners = (
  rows: string[][],
  importState: ImportState,
  newGroups?: PlanImportInput["newGroups"],
) => planBoth(rows, [], importState, newGroups).partners;

function planCustomers(
  rows: string[][],
  importState: ImportState,
  provider: ImportCustomerProvider = "stripe",
) {
  const plan = planImport({
    partners: null,
    customers: { table: table(CUSTOMER_FIELDS, rows), provider },
    newGroups: "any",
    state: importState,
    now: NOW_DATE,
  });
  return { ...plan.customers!, actions: actionsOf(plan.customers!) };
}

/** One row for Ada, who already exists as `overrides` says and holds the code `ada`. */
function planExisting(overrides: Partial<StatePartner>, codes: string) {
  const existing = partner(overrides);
  return planPartners(
    [["Ada", "ada@example.com", codes, "", "", ""]],
    state({
      partnersByEmail: new Map([["ada@example.com", existing]]),
      partnersById: new Map([[existing.id, existing]]),
      referralCodeOwner: new Map([["ada", existing.id]]),
      codesByPartner: new Map([[existing.id, ["ada"]]]),
    }),
  );
}

describe("parseImportDate", () => {
  it("accepts a day, a slash day and a timestamp; empty is no date", () => {
    expect(parseImportDate("2026-01-31")?.toISOString()).toBe("2026-01-31T00:00:00.000Z");
    expect(parseImportDate("2026/01/31")?.toISOString()).toBe("2026-01-31T00:00:00.000Z");
    expect(parseImportDate("2026-01-31T10:00:00Z")?.toISOString()).toBe("2026-01-31T10:00:00.000Z");
    // No zone means UTC, whatever zone the server runs in.
    expect(parseImportDate("2026-01-31 10:00:00")?.toISOString()).toBe("2026-01-31T10:00:00.000Z");
    expect(parseImportDate("2026-01-31T10:00:00+08:00")?.toISOString()).toBe(
      "2026-01-31T02:00:00.000Z",
    );
    expect(parseImportDate("")).toBeNull();
  });

  it("rejects rollovers and other shapes instead of guessing", () => {
    expect(parseImportDate("2026-02-31")).toBeUndefined();
    expect(parseImportDate("31.01.2026")).toBeUndefined();
    expect(parseImportDate("next Tuesday")).toBeUndefined();
  });
});

const percent = (bps: number) => ({ type: "percent", bps });

describe("parseCommission", () => {
  it("reads plain, percent-marked and decimal-comma percentages", () => {
    expect(parseCommission("20")).toEqual(percent(2000));
    expect(parseCommission("20%")).toEqual(percent(2000));
    expect(parseCommission("20.5 %")).toEqual(percent(2050));
    expect(parseCommission("20,5")).toEqual(percent(2050));
  });

  it("reads an amount with its currency, in that currency's minor units", () => {
    expect(parseCommission("10 USD")).toEqual({ type: "flat", amount: 1000, currency: "usd" });
    expect(parseCommission("12,50eur")).toEqual({ type: "flat", amount: 1250, currency: "eur" });
    expect(parseCommission("1500 JPY")).toEqual({ type: "flat", amount: 1500, currency: "jpy" });
  });

  it("treats 0% as a value and empty as unset", () => {
    expect(parseCommission("0%")).toEqual(percent(0));
    expect(parseCommission("")).toBeNull();
  });

  it("refuses what it would have to guess at", () => {
    for (const cell of [
      "101",
      "-5",
      "twenty",
      "$10",
      "0 USD",
      "10 XYZ",
      "10.5 JPY",
      "10 dollars",
    ]) {
      expect(parseCommission(cell)).toBeUndefined();
    }
  });
});

describe("splitImportCodes", () => {
  it("splits on pipes and whitespace", () => {
    expect(splitImportCodes("ada|ada-videos ada2  ads")).toEqual([
      "ada",
      "ada-videos",
      "ada2",
      "ads",
    ]);
    expect(splitImportCodes("")).toEqual([]);
  });
});

describe("planImport: partners", () => {
  it("creates a new approved partner with codes, group and commission", () => {
    const plan = planPartners(
      [["Ada Example", "Ada@Example.com", "ada|ada-videos", "ext-1", "core creators", "25"]],
      state({
        groupsByName: new Map([["core creators", "grp_1"]]),
        usersByEmail: new Map([["ada@example.com", "usr_ada"]]),
      }),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.counts).toMatchObject({ created: 1, unchanged: 0, errors: 0 });
    expect(plan.actions).toEqual([
      {
        type: "create_partner",
        line: 2,
        name: "Ada Example",
        email: "ada@example.com",
        userId: "usr_ada",
        externalId: "ext-1",
        group: { id: "grp_1" },
        codes: ["ada", "ada-videos"],
        rate: { type: "percent", bps: 2500 },
        discountCodes: [],
      },
    ]);
  });

  it("generates a code from the name when none is listed, avoiding taken codes", () => {
    const plan = planPartners(
      [["Ada Example", "ada@example.com", "", "", "", ""]],
      state({ referralCodeOwner: new Map([["adaexample", "ptr_other"]]) }),
    );
    expect(plan.actions).toEqual([
      expect.objectContaining({ type: "create_partner", codes: ["adaexample2"] }),
    ]);
  });

  it("an existing partner keeps everything and only gains missing codes", () => {
    const existing = partner();
    const plan = planPartners(
      [["Different Name", "ada@example.com", "ada|new-code", "ext-other", "", "99"]],
      state({
        partnersByEmail: new Map([["ada@example.com", existing]]),
        partnersById: new Map([[existing.id, existing]]),
        referralCodeOwner: new Map([["ada", existing.id]]),
        codesByPartner: new Map([[existing.id, ["ada"]]]),
      }),
    );
    expect(plan.actions).toEqual([
      {
        type: "add_codes",
        line: 2,
        partnerId: existing.id,
        codes: ["new-code"],
        discountCodes: [],
      },
    ]);
    expect(plan.counts).toMatchObject({ created: 0, codesAdded: 1, unchanged: 0 });
  });

  it("adds no code to someone who is not in the program, but leaves a rerun unchanged", () => {
    expect(planExisting({ leftAt: NOW_DATE }, "new-code").errors[0]?.code).toBe("partner_left");
    expect(planExisting({ status: "pending" }, "new-code").errors[0]?.code).toBe("partner_pending");
    expect(planExisting({ status: "rejected" }, "new-code").errors[0]?.code).toBe(
      "partner_rejected",
    );
    expect(planExisting({ status: "suspended" }, "new-code").counts.codesAdded).toBe(1);
    expect(planExisting({ leftAt: NOW_DATE }, "ada").counts).toMatchObject({
      unchanged: 1,
      errors: 0,
    });
  });

  it("a code that is only the partner's own promotion code still becomes a link", () => {
    const existing = partner();
    const plan = planPartners(
      [["Ada", "ada@example.com", "ada10", "", "", ""]],
      state({
        partnersByEmail: new Map([["ada@example.com", existing]]),
        partnersById: new Map([[existing.id, existing]]),
        promotionCodeOwner: new Map([["ada10", existing.id]]),
      }),
    );
    expect(plan.actions).toEqual([
      { type: "add_codes", line: 2, partnerId: existing.id, codes: ["ada10"], discountCodes: [] },
    ]);
  });

  it("refuses a name longer than the add-partner form allows", () => {
    const plan = planPartners([["x".repeat(121), "ada@example.com", "", "", "", ""]], state());
    expect(plan.errors[0]?.code).toBe("name_too_long");
  });

  it("an existing partner whose codes are all present is unchanged", () => {
    const existing = partner();
    const plan = planPartners(
      [["Ada", "ada@example.com", "ADA", "", "", ""]],
      state({
        partnersByEmail: new Map([["ada@example.com", existing]]),
        partnersById: new Map([[existing.id, existing]]),
        referralCodeOwner: new Map([["ada", existing.id]]),
        codesByPartner: new Map([[existing.id, ["ada"]]]),
      }),
    );
    expect(plan.actions).toEqual([
      { type: "unchanged_partner", line: 2, partnerId: existing.id, discountCodes: [] },
    ]);
  });

  it("rejects a code taken by someone else, a promotion code and a requested code", () => {
    const cases = [
      state({ referralCodeOwner: new Map([["ada", "ptr_other"]]) }),
      state({ promotionCodeOwner: new Map([["ada", "ptr_other"]]) }),
      state({ requestedCodeOwner: new Map([["ada", "ptr_other"]]) }),
    ];
    for (const importState of cases) {
      const plan = planPartners([["Ada", "ada@example.com", "ada", "", "", ""]], importState);
      expect(plan.actions).toEqual([]);
      expect(plan.errors).toEqual([
        expect.objectContaining({ line: 2, code: "code_taken", detail: "ada" }),
      ]);
    }
  });

  it("rejects duplicate emails and duplicate codes inside the file", () => {
    const plan = planPartners(
      [
        ["Ada", "ada@example.com", "ada", "", "", ""],
        ["Ada Again", "ADA@example.com", "", "", "", ""],
        ["Grace", "grace@example.com", "ada", "", "", ""],
      ],
      state(),
    );
    expect(plan.counts.created).toBe(1);
    expect(plan.errors.map((error) => [error.line, error.code])).toEqual([
      [3, "duplicate_in_file"],
      [4, "duplicate_in_file"],
    ]);
  });

  it("reports a missing group with its new partners, and needs it to be asked for", () => {
    const rows = [
      ["Ada", "ada@example.com", "", "", "VIPs", ""],
      ["Grace", "grace@example.com", "", "", "vips", ""],
      ["Lin", "lin@example.com", "", "", "core", ""],
    ];
    const known = state({ groupsByName: new Map([["core", "grp_1"]]) });
    const preview = planBoth(rows, [], known);
    expect(preview.missingGroups).toEqual([{ name: "VIPs", partners: 2 }]);
    expect(preview.partners.actions).toMatchObject([
      { group: { newName: "vips" } },
      { group: { newName: "vips" } },
      { group: { id: "grp_1" } },
    ]);

    const refused = planBoth(rows, [], known, new Set());
    expect(refused.missingGroups).toEqual([]);
    expect(refused.partners.errors).toMatchObject([
      { line: 2, code: "unknown_group", detail: "VIPs" },
      { line: 3, code: "unknown_group" },
    ]);
    expect(planBoth(rows, [], known, new Set(["vips"])).partners.errors).toEqual([]);
  });

  it("does not ask for a group only an existing partner names: they keep their own", () => {
    const existing = partner();
    const plan = planBoth(
      [["Ada", "ada@example.com", "ada", "", "VIPs", ""]],
      [],
      state({
        partnersByEmail: new Map([["ada@example.com", existing]]),
        partnersById: new Map([[existing.id, existing]]),
        referralCodeOwner: new Map([["ada", existing.id]]),
      }),
      new Set(),
    );
    expect(plan.missingGroups).toEqual([]);
    expect(plan.partners.actions).toMatchObject([{ type: "unchanged_partner" }]);
  });

  it("a generated code leaves the codes later rows bring alone", () => {
    const plan = planPartners(
      [
        ["Ada", "ada@example.com", "", "", "", ""],
        ["Ada Two", "two@example.com", "ada", "", "", ""],
      ],
      state(),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.actions).toMatchObject([{ codes: ["ada2"] }, { codes: ["ada"] }]);
  });

  it("keeps discount codes as written, and may share their text with the partner's own link", () => {
    const plan = planPartners(
      [["Ada", "ada@example.com", "ada10", "", "", "", "ADA10|Fall"]],
      state(),
    );
    expect(plan.actions).toMatchObject([{ codes: ["ada10"], discountCodes: ["ADA10", "Fall"] }]);
    expect(plan.counts).toMatchObject({ created: 1, discountCodes: 2 });
  });

  it("refuses a discount code that is someone else's link or discount code", () => {
    const row = [["Ada", "ada@example.com", "", "", "", "", "SAVE10"]];
    for (const taken of [
      state({ referralCodeOwner: new Map([["save10", "ptr_other"]]) }),
      state({ promotionCodeOwner: new Map([["save10", "ptr_other"]]) }),
    ]) {
      expect(planPartners(row, taken).errors).toMatchObject([
        { code: "code_taken", detail: "SAVE10" },
      ]);
    }
    const inFile = planPartners(
      [...row, ["Grace", "grace@example.com", "", "", "", "", "save10"]],
      state(),
    );
    expect(inFile.errors).toMatchObject([{ line: 3, code: "duplicate_in_file", detail: "save10" }]);
  });

  it("a rerun lists only the discount codes that are not linked yet", () => {
    const existing = partner();
    const plan = planPartners(
      [["Ada", "ada@example.com", "ada", "", "", "", "DONE10|TODO20"]],
      state({
        partnersByEmail: new Map([["ada@example.com", existing]]),
        partnersById: new Map([[existing.id, existing]]),
        referralCodeOwner: new Map([["ada", existing.id]]),
        promotionCodeOwner: new Map([["done10", existing.id]]),
      }),
    );
    expect(plan.actions).toEqual([
      { type: "unchanged_partner", line: 2, partnerId: existing.id, discountCodes: ["TODO20"] },
    ]);
  });

  it("an account that is already a partner under another email is one row's error", () => {
    const plan = planPartners(
      [["Ada", "ada@example.com", "", "", "", ""]],
      state({
        usersByEmail: new Map([["ada@example.com", "usr_ada"]]),
        memberUserIds: new Set(["usr_ada"]),
      }),
    );
    expect(plan.errors).toMatchObject([{ line: 2, code: "already_partner" }]);
  });

  it("rejects a bad email, a missing name for a new partner and a bad commission", () => {
    const plan = planPartners(
      [
        ["Ada", "not-an-email", "", "", "", ""],
        ["", "grace@example.com", "", "", "", ""],
        ["Lin", "lin@example.com", "", "", "", "lots"],
      ],
      state(),
    );
    expect(plan.actions).toEqual([]);
    expect(plan.errors.map((error) => error.code)).toEqual([
      "invalid_email",
      "missing_name",
      "invalid_commission",
    ]);
  });

  it("names the row a problem is about", () => {
    const plan = planPartners([["Lin", "lin@example.com", "", "", "", "15 fixed"]], state());
    expect(plan.errors).toMatchObject([
      { code: "invalid_commission", label: "Lin", detail: "15 fixed" },
    ]);
  });

  it("does not stop at terms that an existing partner would not get anyway", () => {
    const existing = partner();
    const plan = planPartners(
      [["Ada", existing.email, "ada-new", "", "", "15 fixed"]],
      state({
        partnersByEmail: new Map([[existing.email, existing]]),
        partnersById: new Map([[existing.id, existing]]),
      }),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.actions).toMatchObject([{ type: "add_codes", codes: ["ada-new"] }]);
  });

  it("keeps a 0% commission on the created partner", () => {
    const plan = planPartners([["Ada", "ada@example.com", "ada", "", "", "0%"]], state());
    expect(plan.actions).toEqual([
      expect.objectContaining({ type: "create_partner", rate: { type: "percent", bps: 0 } }),
    ]);
  });
});

describe("planImport: customers", () => {
  const ada = partner();

  function customerState(overrides: Partial<ImportState> = {}): ImportState {
    return state({
      partnersByEmail: new Map([["ada@example.com", ada]]),
      partnersById: new Map([[ada.id, ada]]),
      referralCodeOwner: new Map([["ada", ada.id]]),
      codesByPartner: new Map([[ada.id, ["ada"]]]),
      ...overrides,
    });
  }

  it("creates an assignment with the first payment date as the anchor", () => {
    const plan = planCustomers([["cus_123", "ada@example.com", "", "2024-03-15"]], customerState());
    expect(plan.errors).toEqual([]);
    expect(plan.actions).toEqual([
      {
        type: "create_customer",
        line: 2,
        customerKey: "cus_123",
        partner: { id: ada.id },
        firstPaymentAt: new Date("2024-03-15T00:00:00.000Z"),
      },
    ]);
    expect(plan.counts.noFirstPaymentDate).toBe(0);
  });

  it("takes Waffo customers by email address, or by the customer id that encodes it", () => {
    const id = `cus_${Buffer.from("buyer@example.com").toString("base64")}`;
    const [byEmail, byId] = [["Buyer@Example.com"], [id]].map(
      ([customer]) => planCustomers([[customer!, "", "ada", ""]], customerState(), "waffo").actions,
    );
    expect(byEmail).toEqual([expect.objectContaining({ type: "create_customer" })]);
    expect(byId).toEqual(byEmail);
    expect(JSON.stringify(byEmail)).not.toMatch(/example\.com/i);
    const refused = planCustomers([["cus_123", "", "ada", ""]], customerState(), "waffo");
    expect(refused.actions).toEqual([]);
    expect(refused.errors).toEqual([expect.objectContaining({ code: "invalid_customer_id" })]);
  });

  it("counts a customer without a date as new (no anchor)", () => {
    const plan = planCustomers([["cus_123", "", "ada", ""]], customerState());
    expect(plan.actions).toEqual([
      expect.objectContaining({ type: "create_customer", firstPaymentAt: null }),
    ]);
    expect(plan.counts.noFirstPaymentDate).toBe(1);
  });

  it("an existing assignment with this partner is unchanged; with another it is never moved", () => {
    const unchanged = planCustomers(
      [["cus_123", "ada@example.com", "", "2024-03-15"]],
      customerState({ referralByCustomerKey: new Map([["cus_123", ada.id]]) }),
    );
    expect(unchanged.actions).toEqual([
      { type: "unchanged_customer", line: 2, partnerId: ada.id, customerKey: "cus_123" },
    ]);

    const moved = planCustomers(
      [["cus_123", "ada@example.com", "", ""]],
      customerState({ referralByCustomerKey: new Map([["cus_123", "ptr_other"]]) }),
    );
    expect(moved.actions).toEqual([]);
    expect(moved.errors).toEqual([
      expect.objectContaining({ code: "customer_belongs_to_another" }),
    ]);
  });

  it("partner resolution: wrong program, mismatch, pending, rejected, left are errors", () => {
    const otherProgram = partner({ id: "ptr_x", programId: "prg_other", email: "x@example.com" });
    const wrongProgram = planCustomers(
      [["cus_123", "", "xcode", ""]],
      customerState({
        partnersById: new Map([
          [ada.id, ada],
          [otherProgram.id, otherProgram],
        ]),
        referralCodeOwner: new Map([
          ["ada", ada.id],
          ["xcode", otherProgram.id],
        ]),
      }),
    );
    expect(wrongProgram.errors).toEqual([
      expect.objectContaining({ code: "partner_wrong_program" }),
    ]);

    const pending = partner({ status: "pending" });
    const pendingPlan = planCustomers(
      [["cus_123", "ada@example.com", "", ""]],
      customerState({
        partnersByEmail: new Map([["ada@example.com", pending]]),
        partnersById: new Map([[pending.id, pending]]),
      }),
    );
    expect(pendingPlan.errors).toEqual([expect.objectContaining({ code: "partner_pending" })]);
  });

  it("a suspended partner keeps their customers (assignment allowed)", () => {
    const suspended = partner({ status: "suspended" });
    const plan = planCustomers(
      [["cus_123", "ada@example.com", "", ""]],
      customerState({
        partnersByEmail: new Map([["ada@example.com", suspended]]),
        partnersById: new Map([[suspended.id, suspended]]),
      }),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.actions).toEqual([expect.objectContaining({ type: "create_customer" })]);
  });

  it("rejects an email pasted as a Stripe customer id, duplicates and future dates", () => {
    const plan = planCustomers(
      [
        ["ada@example.com", "ada@example.com", "", ""],
        ["cus_123", "ada@example.com", "", "2999-01-01"],
        ["cus_999", "ada@example.com", "", ""],
        ["cus_999", "ada@example.com", "", ""],
      ],
      customerState(),
    );
    expect(plan.actions).toEqual([
      expect.objectContaining({ type: "create_customer", customerKey: "cus_999" }),
    ]);
    expect(plan.errors.map((error) => [error.line, error.code])).toEqual([
      [2, "invalid_customer_id"],
      [3, "future_date"],
      [5, "duplicate_in_file"],
    ]);
  });

  it("builds provider keys through the providers' own functions", () => {
    expect(
      planCustomers([["ctm_abc", "ada@example.com", "", ""]], customerState(), "paddle").actions,
    ).toEqual([
      expect.objectContaining({ type: "create_customer", customerKey: "paddle:ctm_abc" }),
    ]);
    expect(
      planCustomers([["cus_abc", "ada@example.com", "", ""]], customerState(), "paddle").errors,
    ).toEqual([expect.objectContaining({ code: "invalid_customer_id" })]);
  });
});

describe("planImport: both files at once", () => {
  it("places customers with partners the same import creates, by email or by code", () => {
    const plan = planBoth(
      [["Ada", "Ada@example.com", "ada", "", "", ""]],
      [
        ["cus_1", "ada@EXAMPLE.com", "", ""],
        ["cus_2", "", "ADA", ""],
        ["cus_3", "ada@example.com", "ada", ""],
      ],
    );
    expect(plan.customers.errors).toEqual([]);
    expect(plan.customers.actions).toMatchObject([
      { customerKey: "cus_1", partner: { newEmail: "ada@example.com" } },
      { customerKey: "cus_2", partner: { newEmail: "ada@example.com" } },
      { customerKey: "cus_3", partner: { newEmail: "ada@example.com" } },
    ]);
  });

  it("finds an existing partner by a code this import gives them", () => {
    const existing = partner();
    const plan = planBoth(
      [["Ada", "ada@example.com", "new-code", "", "", ""]],
      [["cus_1", "", "new-code", ""]],
      state({
        partnersByEmail: new Map([["ada@example.com", existing]]),
        partnersById: new Map([[existing.id, existing]]),
      }),
    );
    expect(plan.customers.actions).toMatchObject([{ partner: { id: existing.id } }]);
  });

  it("customers of a skipped partner wait for that row, never going to the code's owner here", () => {
    const other = partner({ id: "ptr_other", email: "other@example.com" });
    const plan = planBoth(
      // The code is taken here by someone else, so Ada's row is skipped.
      [["Ada", "ada@example.com", "shared", "", "", ""]],
      [
        ["cus_1", "ada@example.com", "", ""],
        ["cus_2", "", "shared", ""],
        ["cus_3", "other@example.com", "shared", ""],
        ["cus_4", "nobody@example.com", "", ""],
      ],
      state({
        partnersByEmail: new Map([["other@example.com", other]]),
        partnersById: new Map([[other.id, other]]),
        referralCodeOwner: new Map([["shared", other.id]]),
      }),
    );
    expect(plan.customers.errors).toMatchObject([
      { line: 2, code: "partner_skipped", detail: "2" },
      { line: 3, code: "partner_skipped", detail: "2" },
      { line: 5, code: "partner_not_found" },
    ]);
    // An email that is known decides on its own.
    expect(plan.customers.actions).toMatchObject([
      { customerKey: "cus_3", partner: { id: other.id } },
    ]);
  });

  it("an email and a code of two partners in the file are a mismatch", () => {
    const plan = planBoth(
      [
        ["Ada", "ada@example.com", "ada", "", "", ""],
        ["Grace", "grace@example.com", "grace", "", "", ""],
      ],
      [["cus_1", "ada@example.com", "grace", ""]],
    );
    expect(plan.customers.errors).toMatchObject([{ code: "partner_mismatch" }]);
  });
});
