import { useSyncExternalStore } from "react";
import { currencyExponent, type CommissionRate } from "@betterrewards/core";

export function formatMoney(amount: number, currency: string, locale: string): string {
  const exponent = currencyExponent(currency);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(amount / 10 ** exponent);
}

/** A commission rate as shown to staff: "30%" or the flat amount in its own currency. */
export function formatCommissionRate(rate: CommissionRate, locale: string): string {
  return rate.type === "percent"
    ? `${rate.bps / 100}%`
    : formatMoney(rate.amount, rate.currency, locale);
}

const noSubscription = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The viewer's time zone. The server cannot know it, so a component renders in UTC until it has
 * hydrated and then switches, which keeps server and client markup identical.
 */
export function useDisplayTimeZone(): string {
  return useSyncExternalStore(noSubscription, browserTimeZone, () => "UTC");
}

export function formatDate(
  value: Date | string | null | undefined,
  locale: string,
  timeZone = "UTC",
): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(new Date(value));
}

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** The day an instant falls on in the viewer's time zone, as yyyy-mm-dd for a date input. */
export function toLocalDateInput(value: Date | string): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/** The last moment of a yyyy-mm-dd day in the viewer's time zone. */
export function endOfLocalDay(day: string): Date {
  return new Date(`${day}T23:59:59.999`);
}

export function formatDateTime(
  value: Date | string | null | undefined,
  locale: string,
  timeZone = "UTC",
): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(value));
}

/**
 * Customers who came through a link, as a share of the link's visits. A customer can buy in the
 * range after a visit before it, so the share is capped at 100%.
 */
export function formatConversion(linkCustomers: number, visits: number): string {
  if (visits <= 0) return "—";
  return `${Math.min(100, (linkCustomers / visits) * 100).toFixed(1)}%`;
}

export function formatTime(value: Date | string, locale: string, timeZone = "UTC"): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(new Date(value));
}

/**
 * Stripe customer ids are opaque and not the partner's business; the portal only ever shows a
 * masked form, like `cus_…9vBq` (the previous product did the same and hid ids entirely).
 */
export function maskCustomerId(id: string): string {
  return id.length <= 8 ? id : `${id.slice(0, 4)}…${id.slice(-4)}`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A rejected server validator reports its issues as JSON, which is not meant for people. */
export function isValidationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  try {
    const issues: unknown = JSON.parse(error.message);
    return (
      Array.isArray(issues) &&
      issues.length > 0 &&
      issues.every((issue) => typeof issue === "object" && issue !== null && "path" in issue)
    );
  } catch {
    return false;
  }
}

/** Percent change, one decimal; null when there is no previous value to compare against. */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}
