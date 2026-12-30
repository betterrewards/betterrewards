import { useCallback, useEffect, useRef, useState } from "react";
import { useBetterRewards } from "./react.js";
import type { ApplyCodeResult, Referral } from "./types.js";

/** `"unknown_code"`: there is no such code. `"try_again"`: offline or busy, the code may be fine. */
export type PartnerCodeError = "unknown_code" | "try_again";

export type PartnerCode = {
  /** The text of the code field. */
  code: string;
  /** For the field's `onChangeText`; it also takes the error away. */
  setCode: (text: string) => void;
  /** Applies the field's text, or the text given (from a paste button). Null when empty or busy. */
  apply: (text?: unknown) => Promise<ApplyCodeResult | null>;
  applying: boolean;
  error: PartnerCodeError | null;
  /** Who referred the user, by a link or a code; null while nobody has. */
  partner: string | null;
  /** The program's customer discount. */
  discount: Referral["discount"];
};

/**
 * Everything behind a partner code field but its looks: the text, applying it, the error and the
 * partner who referred the user. On an iPhone it also picks up, once per install, the partner's
 * link the user copied on the way to the App Store; when that fails (offline), its code is put
 * into the field with the error. Turn that off with `{ copiedLink: false }`.
 */
export function usePartnerCode({ copiedLink = true }: { copiedLink?: boolean } = {}): PartnerCode {
  const { applyCode, applyCopiedLink, clickId, ready, referral, refresh } = useBetterRewards();
  const [code, setText] = useState("");
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<PartnerCodeError | null>(null);
  // Shown until the referral is loaded, and when loading it fails.
  const [applied, setApplied] = useState<{ clickId: string; partner: string } | null>(null);
  const busy = useRef(false);

  const settle = useCallback((entry: string, result: ApplyCodeResult) => {
    if (result.ok) {
      const partner = result.referral?.partner.name ?? entry;
      setApplied({ clickId: result.attributionId, partner });
      setText("");
      setError(null);
      return;
    }
    const unknown = result.reason === "unknown_code" || result.reason === "invalid_code";
    setText((text) => text || entry);
    setError(unknown ? "unknown_code" : "try_again");
  }, []);

  // The paywall opens, and the referral could not be loaded before: try once more.
  const looked = useRef(false);
  useEffect(() => {
    if (!ready || looked.current) return;
    looked.current = true;
    if (clickId && !referral) void refresh();
  }, [clickId, ready, referral, refresh]);

  useEffect(() => {
    if (!copiedLink) return;
    void applyCopiedLink().then((result) => {
      if (result) settle(result.code, result);
    });
  }, [applyCopiedLink, copiedLink, settle]);

  const setCode = useCallback((text: string) => {
    setText(text);
    setError(null);
  }, []);

  const apply = useCallback(
    async (text?: unknown) => {
      // `onPress={apply}` passes the press event.
      const entry = (typeof text === "string" ? text : code).trim();
      if (!entry || busy.current) return null;
      busy.current = true;
      setApplying(true);
      setCode(entry);
      const result = await applyCode(entry);
      busy.current = false;
      setApplying(false);
      settle(entry, result);
      return result;
    },
    [applyCode, code, setCode, settle],
  );

  return {
    code,
    setCode,
    apply,
    applying,
    error,
    partner:
      referral?.partner.name ?? (applied && applied.clickId === clickId ? applied.partner : null),
    discount: referral?.discount ?? null,
  };
}
