import { parseCsv } from "@betterrewards/core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  guessImportMapping,
  importColumns,
  sampleImportCsv,
  type ImportKind,
} from "~/lib/import-format";
import { planImport, type ImportState } from "~/server/services/import-plan";
import { readCustomersCsv, readPartnersCsv } from "~/server/services/import-rows";
import { NOW } from "../helpers/clock";

// The published file format. People write files against it: a heading that disappears or
// changes breaks them, so these lists only ever grow.

const guess = (kind: ImportKind, headings: string) =>
  guessImportMapping(parseCsv(headings).headers, kind);
const columnsOf = (kind: ImportKind) => importColumns(kind).map(({ column }) => column);
const fileOf = (kind: ImportKind, csvText: string) => ({
  csvText,
  mapping: guess(kind, csvText),
});

const emptyState: ImportState = {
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
};

describe("the published import format", () => {
  it("keeps its headings", () => {
    expect(columnsOf("partners")).toEqual([
      "name",
      "email",
      "codes",
      "external_id",
      "group",
      "commission",
      "discount_codes",
    ]);
    expect(columnsOf("customers")).toEqual([
      "customer_id",
      "partner_email",
      "partner_code",
      "first_payment_date",
    ]);
  });

  it("is what the guide documents", () => {
    const guide = readFileSync(
      join(import.meta.dirname, "../../../../docs/guides/import-partners.md"),
      "utf8",
    );
    for (const kind of ["partners", "customers"] as const) {
      const section = guide.split(`## \`${kind}.csv\``)[1]?.split("\n## ")[0] ?? "";
      const documented = [...section.matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1]);
      expect(documented).toEqual(columnsOf(kind));
    }
  });

  it("matches every published heading to its own field, whatever the order", () => {
    for (const kind of ["partners", "customers"] as const) {
      const columns = importColumns(kind);
      const headings = columns.map(({ column }) => column);
      const expected = Object.fromEntries(columns.map(({ field, column }) => [field, column]));
      expect(guess(kind, headings.join(","))).toEqual(expected);
      expect(guess(kind, headings.toReversed().join(","))).toEqual(expected);
    }
  });

  it("still reads the headings of files made before the format was published", () => {
    expect(guess("partners", "name,email,codes,external id,group,commission %")).toMatchObject({
      externalId: "external id",
      commission: "commission %",
      discountCodes: "",
    });
    expect(guess("customers", "customer id,partner email,partner code,first payment date")).toEqual(
      {
        customerId: "customer id",
        partnerEmail: "partner email",
        partnerCode: "partner code",
        firstPaymentDate: "first payment date",
      },
    );
  });

  it("never takes a column of amounts for the commission rate", () => {
    expect(guess("partners", "email,unpaid_commission,total commission").commission).toBe("");
  });

  it("has samples that import together without a problem", () => {
    const plan = planImport({
      partners: readPartnersCsv(fileOf("partners", sampleImportCsv("partners"))),
      customers: {
        table: readCustomersCsv(fileOf("customers", sampleImportCsv("customers", "paddle"))),
        provider: "paddle",
      },
      newGroups: "any",
      state: emptyState,
      now: NOW,
    });
    expect(plan.partners?.errors).toEqual([]);
    expect(plan.partners?.counts).toMatchObject({ created: 3, discountCodes: 1 });
    expect(plan.customers?.errors).toEqual([]);
    expect(plan.customers?.counts).toMatchObject({ created: 2, noFirstPaymentDate: 1 });
  });
});
