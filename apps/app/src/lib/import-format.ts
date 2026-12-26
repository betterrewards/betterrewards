import { guessColumns } from "@betterrewards/core";

// The import file format, as published in docs/guides/import-partners.md. People and scripts
// write files against it, so columns are only ever added: `column` is the published heading
// and never changes, `aliases` are other headings we recognise. Anything that brings partners
// in (a CSV today, another platform's API later) fills these same fields.

/** Discount codes linked per request after an import: each is a call to the payment provider. */
export const DISCOUNT_LINKS_PER_REQUEST = 25;

export type ImportKind = "partners" | "customers";

export type PartnerImportField =
  | "name"
  | "email"
  | "codes"
  | "externalId"
  | "group"
  | "commission"
  | "discountCodes";
export type CustomerImportField =
  | "customerId"
  | "partnerEmail"
  | "partnerCode"
  | "firstPaymentDate";

export type ImportColumn<F extends string = string> = {
  field: F;
  column: string;
  aliases: readonly string[];
  /** Matched word for word only: "unpaid_commission" is an amount, not a rate. */
  exactOnly?: boolean;
};

export const PARTNER_COLUMNS: readonly ImportColumn<PartnerImportField>[] = [
  { field: "name", column: "name", aliases: ["full name", "partner name", "contact"] },
  { field: "email", column: "email", aliases: ["e-mail", "email address", "partner email"] },
  { field: "codes", column: "codes", aliases: ["code", "referral code", "referral codes"] },
  { field: "externalId", column: "external_id", aliases: ["partner id"] },
  { field: "group", column: "group", aliases: ["group name", "team"] },
  {
    field: "commission",
    column: "commission",
    aliases: ["commission %", "commission percent", "commission rate", "rate", "percent"],
    exactOnly: true,
  },
  {
    field: "discountCodes",
    column: "discount_codes",
    aliases: ["discount code", "coupon", "coupon code", "promo code", "promotion code"],
  },
];

export const CUSTOMER_COLUMNS: readonly ImportColumn<CustomerImportField>[] = [
  { field: "customerId", column: "customer_id", aliases: ["customer", "stripe customer id"] },
  { field: "partnerEmail", column: "partner_email", aliases: ["email", "partner e-mail"] },
  { field: "partnerCode", column: "partner_code", aliases: ["referral code", "code", "via"] },
  {
    field: "firstPaymentDate",
    column: "first_payment_date",
    aliases: ["first payment", "first paid", "since"],
  },
];

export function importColumns(kind: ImportKind): readonly ImportColumn[] {
  return kind === "partners" ? PARTNER_COLUMNS : CUSTOMER_COLUMNS;
}

/** Field -> the heading it was matched to ("" when the field is not in the file). */
export type ImportColumnMapping = Record<string, string>;

export function guessImportMapping(
  headers: readonly string[],
  kind: ImportKind,
): ImportColumnMapping {
  const columns = importColumns(kind);
  const found = guessColumns(
    headers,
    columns.map((column) => ({ ...column, aliases: [column.column, ...column.aliases] })),
  );
  return Object.fromEntries(
    columns.map(({ field }) => [field, headers[found.get(field) ?? -1] ?? ""]),
  );
}

/** What stops this mapping from being imported: the fields a file cannot do without. */
export function hasRequiredColumns(kind: ImportKind, mapping: ImportColumnMapping): boolean {
  return kind === "partners"
    ? Boolean(mapping.email)
    : Boolean(mapping.customerId && (mapping.partnerEmail || mapping.partnerCode));
}

const SAMPLE_CUSTOMER_IDS: Record<string, string> = {
  stripe: "cus_example123",
  paddle: "ctm_example123",
  polar: "00000000-0000-4000-8000-000000000123",
  creem: "cust_example123",
  dodo: "cus_example123",
};

/** An example file with the published headings; its two halves belong together. */
export function sampleImportCsv(kind: ImportKind, providerId = "stripe"): string {
  const headings = importColumns(kind)
    .map(({ column }) => column)
    .join(",");
  const customerId = SAMPLE_CUSTOMER_IDS[providerId] ?? "cus_example123";
  const rows =
    kind === "partners"
      ? [
          "Ada Example,ada@example.com,ada-creator|ada-videos,ext-100,Core Creators,25%,ADA10",
          "Grace Example,grace@example.com,grace,,,10 USD,",
          "Lin Example,lin@example.com,,,,,",
        ]
      : [
          `${customerId},ada@example.com,,2024-03-15`,
          `${customerId.replace("123", "456")},,grace,`,
        ];
  return [headings, ...rows, ""].join("\r\n");
}
