import {
  importCodeCells,
  importTable,
  ImportSourceError,
  importText as text,
  type ImportSourceData,
} from "@betterrewards/core";
import type { ToltCustomer, ToltData, ToltPartner } from "./client";

// Tolt's data as standard rows. Pure: no network, and no decision about a row beyond whether
// there is anything to bring over. What cannot be carried over as it is stays in its cell in
// words, so the import reports that row instead of quietly importing something else.

const partnerName = (partner: ToltPartner) =>
  `${text(partner.first_name)} ${text(partner.last_name)}`.trim() ||
  text(partner.display_name) ||
  text(partner.company_name);

/** Every text in a value of unknown shape, the names of its fields included. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, inner]) => [name, ...textsIn(inner)]);
}

/**
 * The partners a flow pays differently, for all they bring or through one of their links. Tolt
 * has such overrides but does not document how they are written, so we only look for whose id is
 * in them: enough to say who has terms of their own, and no guess at what those are.
 */
function partnersWithOverride({ flows, links }: ToltData): Set<string | null> {
  const mentioned = new Set(
    flows
      .filter(({ active }) => active !== false)
      .flatMap((flow) => textsIn([flow.partner_overrides, flow.link_overrides])),
  );
  return new Set([
    ...mentioned,
    ...links.filter(({ id }) => mentioned.has(id)).map(({ partner_id: partner }) => partner),
  ]);
}

/** Whether they ever paid, or can be recognised when they do. */
const isCustomer = (customer: ToltCustomer) =>
  text(customer.customer_id) !== "" ||
  text(customer.active_at) !== "" ||
  customer.status === "active";

export function toStandardRows(data: ToltData): ImportSourceData {
  const active = data.partners.filter(({ status }) => status === "active");
  // One key reads every program of the account, and an import goes into one program here. Mixing
  // two of them would give partners terms and customers of another product.
  const programs = new Set(active.map(({ program_id: program }) => program));
  if (programs.size > 1) {
    throw new ImportSourceError(
      "several_programs",
      `This Tolt account has partners in ${programs.size} programs, and we can only read an account with one. Import from CSV files instead, one program at a time.`,
    );
  }

  // Everyone is in Tolt's default group unless put elsewhere: here, that is no group.
  const groupNames = new Map(
    data.groups.filter((group) => !group.is_default).map(({ id, name }) => [id, text(name)]),
  );
  const emails = new Map(data.partners.map(({ id, email }) => [id, text(email)]));
  const codes = importCodeCells(data.links.map((link) => [link.partner_id, link.value]));
  const discountCodes = importCodeCells(
    data.promotionCodes
      .filter(({ active: usable }) => usable !== false)
      .map((promotion) => [promotion.partner_id, promotion.code]),
  );
  const overridden = partnersWithOverride(data);
  const activeIds = new Set(active.map(({ id }) => id));
  const customers = data.customers.filter(isCustomer);

  return {
    partners: importTable(
      [
        ["name", "name"],
        ["email", "email"],
        ["codes", "codes"],
        ["externalId", "external_id"],
        ["group", "group"],
        ["commission", "commission"],
        ["discountCodes", "discount_codes"],
      ],
      active.map((partner) => ({
        name: partnerName(partner),
        email: text(partner.email),
        codes: codes.get(partner.id) ?? "",
        externalId: text(partner.external_id),
        group: groupNames.get(partner.group_id ?? "") ?? "",
        commission: overridden.has(partner.id) ? "override in Tolt" : "",
        discountCodes: discountCodes.get(partner.id) ?? "",
      })),
    ),
    customers: importTable(
      [
        ["customerId", "customer_id"],
        ["partnerEmail", "partner_email"],
        ["firstPaymentDate", "first_payment_date"],
      ],
      customers.map((customer) => ({
        customerId: text(customer.customer_id),
        partnerEmail: emails.get(customer.partner_id ?? "") ?? "",
        firstPaymentDate: text(customer.active_at),
      })),
    ),
    leftOut: {
      partners: data.partners.length - active.length,
      customers: data.customers.length - customers.length,
    },
    linkParams: [
      ...new Set(
        data.links
          .filter(({ partner_id: owner }) => owner !== null && activeIds.has(owner))
          .map(({ param }) => text(param))
          .filter(Boolean),
      ),
    ],
  };
}
