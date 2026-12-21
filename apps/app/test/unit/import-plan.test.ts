import { describe, expect, it } from "vitest";
import {
  CUSTOMER_KEY_PROVIDERS,
  parseCommissionPercent,
  parseImportDate,
  planImportRows,
  splitImportCodes,
  type ImportState,
  type StatePartner,
} from "~/server/services/import";
import { NOW } from "../helpers/clock";

// The pure import planner: parsed rows + a bulk-read snapshot -> actions, errors, counts.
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
    referralByCustomerKey: new Map(),
    ...overrides,
  };
}

const partnerIndex = (field: string) =>
  ({ name: 0, email: 1, codes: 2, externalId: 3, group: 4, commission: 5 })[field] ?? -1;

const customerIndex = (field: string) =>
  ({ customerId: 0, partnerEmail: 1, partnerCode: 2, firstPaymentDate: 3 })[field] ?? -1;

function planPartners(rows: string[][], importState: ImportState) {
  return planImportRows({
    kind: "partners",
    rows: rows.map((cells, i) => ({ line: i + 2, cells })),
    indexOf: partnerIndex,
    state: importState,
    now: NOW_DATE,
  });
}

function planCustomers(rows: string[][], importState: ImportState, provider = "stripe" as const) {
  return planImportRows({
    kind: "customers",
    rows: rows.map((cells, i) => ({ line: i + 2, cells })),
    indexOf: customerIndex,
    state: importState,
    now: NOW_DATE,
    provider: CUSTOMER_KEY_PROVIDERS[provider],
  });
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

describe("parseCommissionPercent", () => {
  it("reads plain, percent-marked and decimal-comma percentages", () => {
    expect(parseCommissionPercent("20")).toBe(2000);
    expect(parseCommissionPercent("20%")).toBe(2000);
    expect(parseCommissionPercent("20.5")).toBe(2050);
    expect(parseCommissionPercent("20,5")).toBe(2050);
  });

  it("treats 0% as a value and empty as unset", () => {
    expect(parseCommissionPercent("0%")).toBe(0);
    expect(parseCommissionPercent("")).toBeNull();
  });

  it("rejects out-of-range and non-numeric cells", () => {
    expect(parseCommissionPercent("101")).toBeUndefined();
    expect(parseCommissionPercent("-5")).toBeUndefined();
    expect(parseCommissionPercent("twenty")).toBeUndefined();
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

describe("planImportRows: partners", () => {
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
        groupId: "grp_1",
        codes: ["ada", "ada-videos"],
        rateBps: 2500,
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
      { type: "add_codes", line: 2, partnerId: existing.id, codes: ["new-code"] },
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
      { type: "add_codes", line: 2, partnerId: existing.id, codes: ["ada10"] },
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
      { type: "unchanged_partner", line: 2, partnerId: existing.id, email: "ada@example.com" },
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

  it("rejects an unknown group instead of creating it silently", () => {
    const plan = planPartners(
      [["Ada", "ada@example.com", "", "", "VIPs", ""]],
      state({ groupsByName: new Map([["core", "grp_1"]]) }),
    );
    expect(plan.actions).toEqual([]);
    expect(plan.errors).toEqual([
      expect.objectContaining({ code: "unknown_group", detail: "VIPs" }),
    ]);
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

  it("keeps a 0% commission on the created partner", () => {
    const plan = planPartners([["Ada", "ada@example.com", "ada", "", "", "0%"]], state());
    expect(plan.actions).toEqual([expect.objectContaining({ type: "create_partner", rateBps: 0 })]);
  });
});

describe("planImportRows: customers", () => {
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
        partnerId: ada.id,
        firstPaymentAt: new Date("2024-03-15T00:00:00.000Z"),
      },
    ]);
    expect(plan.counts.noFirstPaymentDate).toBe(0);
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
    const paddle = planImportRows({
      kind: "customers",
      rows: [{ line: 2, cells: ["ctm_abc", "ada@example.com", "", ""] }],
      indexOf: customerIndex,
      state: customerState(),
      now: NOW_DATE,
      provider: CUSTOMER_KEY_PROVIDERS.paddle,
    });
    expect(paddle.actions).toEqual([
      expect.objectContaining({ type: "create_customer", customerKey: "paddle:ctm_abc" }),
    ]);

    const badPaddle = planImportRows({
      kind: "customers",
      rows: [{ line: 2, cells: ["cus_abc", "ada@example.com", "", ""] }],
      indexOf: customerIndex,
      state: customerState(),
      now: NOW_DATE,
      provider: CUSTOMER_KEY_PROVIDERS.paddle,
    });
    expect(badPaddle.errors).toEqual([expect.objectContaining({ code: "invalid_customer_id" })]);
  });
});
