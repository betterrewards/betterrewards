import { z } from "zod";

export const BANK_CURRENCIES = ["USD", "EUR", "GBP", "AUD", "CAD", "CNY", "OTHER"] as const;
export type BankCurrency = (typeof BANK_CURRENCIES)[number];

const digitsOnly = (value: string) => value.replace(/[\s-]+/g, "");
const alnumUpper = (value: string) => value.replace(/\s+/g, "").toUpperCase();

const accountHolderName = z.string().trim().min(2, "Enter the account holder's full name").max(140);

const usdBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("USD"),
  accountHolderName,
  routingNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{9}$/, "US ABA routing number must be 9 digits")),
  accountNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{4,17}$/, "Account number must be 4–17 digits")),
  accountType: z.enum(["CHECKING", "SAVINGS"]).default("CHECKING"),
  country: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/, "Use a 2-letter country code"))
    .default("US"),
  state: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/, "Use a 2-letter US state code (e.g. NY, CA)")),
  city: z.string().trim().min(1, "Enter city").max(100),
  firstLine: z.string().trim().min(2, "Enter street address").max(200),
  postCode: z.string().trim().min(2, "Enter postal code").max(20),
});

const eurBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("EUR"),
  accountHolderName,
  iban: z
    .string()
    .transform(alnumUpper)
    .pipe(z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/, "Enter a valid IBAN")),
});

const gbpBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("GBP"),
  accountHolderName,
  sortCode: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{6}$/, "UK sort code must be 6 digits")),
  accountNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{8}$/, "UK account number must be 8 digits")),
});

const audBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("AUD"),
  accountHolderName,
  bsbCode: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{6}$/, "Australian BSB code must be 6 digits")),
  accountNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{6,10}$/, "Australian account number must be 6–10 digits")),
});

const cadBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("CAD"),
  accountHolderName,
  institutionNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{3}$/, "Institution number must be 3 digits")),
  transitNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{5}$/, "Transit number must be 5 digits")),
  accountNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{7,12}$/, "Account number must be 7–12 digits")),
  accountType: z.enum(["CHECKING", "SAVINGS"]).default("CHECKING"),
});

const cnyBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("CNY"),
  accountHolderName: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9\s.,'-]{1,139}$/,
      "Enter account holder name in Latin letters / Pinyin (e.g. Acme Tech Co Ltd)",
    ),
  bic: z
    .string()
    .transform(alnumUpper)
    .pipe(
      z
        .string()
        .regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, "Enter a valid 8 or 11 character SWIFT/BIC"),
    ),
  accountNumber: z
    .string()
    .transform(digitsOnly)
    .pipe(z.string().regex(/^\d{6,30}$/, "Bank account number must be 6–30 digits")),
  city: z.string().trim().min(1, "Enter city (Pinyin, e.g. Shanghai)").max(100),
  firstLine: z.string().trim().min(2, "Enter street address (English/Pinyin)").max(200),
  postCode: z.string().trim().min(2, "Enter postal code").max(20),
});

const swiftBankSchema = z.object({
  kind: z.literal("bank_transfer"),
  currency: z.literal("OTHER"),
  accountHolderName,
  targetCurrency: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code (e.g. SGD, JPY)"))
    .optional(),
  bic: z
    .string()
    .transform(alnumUpper)
    .pipe(
      z
        .string()
        .regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, "Enter a valid 8 or 11 character SWIFT/BIC"),
    ),
  accountNumber: z
    .string()
    .transform(alnumUpper)
    .pipe(z.string().regex(/^[A-Z0-9]{4,34}$/, "Enter a valid account number or IBAN")),
  country: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/, "Use a 2-letter country code"))
    .optional(),
});

export const structuredBankSchema = z.discriminatedUnion("currency", [
  usdBankSchema,
  eurBankSchema,
  gbpBankSchema,
  audBankSchema,
  cadBankSchema,
  cnyBankSchema,
  swiftBankSchema,
]);

export const structuredAlipaySchema = z.object({
  kind: z.literal("alipay"),
  legalNamePinyin: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .regex(
      /^[A-Za-z][A-Za-z\s'-]{1,139}$/,
      "Enter full legal name in Pinyin matching your ID (e.g. San Zhang)",
    ),
  alipayId: z
    .string()
    .trim()
    .min(3, "Enter your Alipay phone number or email")
    .max(120)
    .refine(
      (val) => z.email().safeParse(val).success || /^\+?\d{7,18}$/.test(val.replace(/[\s-]+/g, "")),
      "Enter a valid Alipay email or phone number",
    ),
  // Only Wise's automated Alipay transfers need the address; paid by hand, it can stay empty.
  city: z.string().trim().max(100).optional(),
  firstLine: z.string().trim().max(200).optional(),
  postCode: z.string().trim().max(20).optional(),
  dateOfBirth: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

export const structuredPayeeSchema = z.union([structuredBankSchema, structuredAlipaySchema]);

export type StructuredBankDetails = z.infer<typeof structuredBankSchema>;
export type StructuredAlipayDetails = z.infer<typeof structuredAlipaySchema>;
export type StructuredPayee = z.infer<typeof structuredPayeeSchema>;

function maskTail(value: string, visible = 4): string {
  if (value.length <= visible) return value;
  return `••••${value.slice(-visible)}`;
}

/** Concise human-readable summary stored alongside structured details (for CSV, UI copy, statements). */
export function formatStructuredPayeeSummary(structured: StructuredPayee): string {
  if (structured.kind === "alipay") {
    // The method already reads "Alipay (CNY)" wherever this is shown.
    return `${structured.alipayId} · ${structured.legalNamePinyin}`;
  }
  switch (structured.currency) {
    case "USD":
      return `USD ACH · Routing ${structured.routingNumber} · ${maskTail(structured.accountNumber)} · ${structured.accountHolderName}`;
    case "EUR":
      return `EUR IBAN · ${structured.iban.slice(0, 4)}…${structured.iban.slice(-4)} · ${structured.accountHolderName}`;
    case "GBP":
      return `GBP · ${structured.sortCode} / ${maskTail(structured.accountNumber)} · ${structured.accountHolderName}`;
    case "AUD":
      return `AUD · BSB ${structured.bsbCode} / ${maskTail(structured.accountNumber)} · ${structured.accountHolderName}`;
    case "CAD":
      return `CAD · ${structured.institutionNumber}-${structured.transitNumber} / ${maskTail(structured.accountNumber)} · ${structured.accountHolderName}`;
    case "CNY":
      return `CNY Bank · ${structured.bic} · ${maskTail(structured.accountNumber)} · ${structured.accountHolderName}`;
    case "OTHER":
      return `${structured.targetCurrency ?? "SWIFT"} · ${structured.bic} · ${maskTail(structured.accountNumber)} · ${structured.accountHolderName}`;
    default: {
      const exhaustive: never = structured;
      return String(exhaustive);
    }
  }
}
