import { getCookie, getRequestHeader, setCookie } from "@tanstack/react-start/server";
import { LOCALES, type Locale } from "./messages";

const isLocale = (value: unknown): value is Locale =>
  typeof value === "string" && (LOCALES as readonly string[]).includes(value);

/** Locale from the `locale` cookie, else the browser's Accept-Language, else English. */
export function readLocale(): Locale {
  const cookie = getCookie("locale");
  if (isLocale(cookie)) return cookie;
  const accept = getRequestHeader("accept-language") ?? "";
  return accept.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function writeLocale(locale: Locale): void {
  setCookie("locale", locale, { path: "/", maxAge: 365 * 24 * 60 * 60, sameSite: "lax" });
}
