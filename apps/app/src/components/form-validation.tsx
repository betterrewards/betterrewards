import { useEffect } from "react";
import { useTranslations } from "use-intl";

/** "acme.com" → "https://acme.com"; anything else unchanged. */
export function withScheme(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /^[a-z][a-z\d+.-]*:/i.test(trimmed)) return value;
  return /^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(trimmed) ? `https://${trimmed}` : value;
}

/** Sets a controlled input's value the way typing would, so React state follows. */
function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * App-wide form help, mounted once:
 * - a URL field given a bare domain ("acme.com") gets "https://" instead of a rejection;
 * - the browser's own validation bubbles ("Please fill out this field.") speak the page's
 *   language instead of the browser's.
 */
export function FormValidation() {
  const t = useTranslations("validation");
  useEffect(() => {
    const onFocusOut = (event: FocusEvent) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "url") return;
      const next = withScheme(input.value);
      if (next !== input.value) setInputValue(input, next);
    };
    const onInvalid = (event: Event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
      if (
        input instanceof HTMLInputElement &&
        input.type === "url" &&
        input.validity.typeMismatch
      ) {
        const next = withScheme(input.value);
        if (next !== input.value) {
          // Fix the address and submit again, as if it had been typed in full.
          event.preventDefault();
          setInputValue(input, next);
          // After React has rendered the new value, so the form's handler reads it.
          setTimeout(() => input.form?.requestSubmit(), 50);
          return;
        }
      }
      const v = input.validity;
      const message = v.valueMissing
        ? t("required")
        : v.typeMismatch && input.type === "email"
          ? t("email")
          : v.typeMismatch && input.type === "url"
            ? t("url")
            : v.tooShort
              ? t("tooShort", { min: input.minLength })
              : v.rangeUnderflow || v.rangeOverflow || v.stepMismatch
                ? t("range", {
                    min: ("min" in input && input.min) || "–",
                    max: ("max" in input && input.max) || "–",
                  })
                : "";
      if (message) input.setCustomValidity(message);
    };
    // A custom message sticks until cleared: clear it as soon as the value changes.
    const onInput = (event: Event) => {
      const input = event.target;
      if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
        input.setCustomValidity("");
      }
    };
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("invalid", onInvalid, true);
    document.addEventListener("input", onInput, true);
    return () => {
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("invalid", onInvalid, true);
      document.removeEventListener("input", onInput, true);
    };
  }, [t]);
  return null;
}
