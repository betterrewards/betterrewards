import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { applyFn, checkCodeFn } from "~/server/fns/portal";

type CodeState = "idle" | "checking" | "available" | "taken" | "invalid";

/** The application form on the join page and in the portal, with an optional chosen code. */
export function ApplyForm(props: {
  programSlug: string;
  defaultName: string;
  defaultNote?: string | null;
  /** Hide duplicate name & note inputs when the partner already filled them in onboarding step 1. */
  hideProfileFields?: boolean;
  submitLabel: string;
  /** The partner agreement; when set, it must be accepted. */
  terms?: string | null;
  /** The program gives referred customers a discount, so the code doubles as a promotion code. */
  hasDiscount?: boolean;
  onApplied?: (status: string) => void;
}) {
  const t = useTranslations("join");
  const { run, pending } = useAction();
  const [name, setName] = useState(props.defaultName);
  const [note, setNote] = useState(props.defaultNote ?? "");
  const [code, setCode] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [checked, setChecked] = useState<{ code: string; state: CodeState } | null>(null);
  const [fieldError, setFieldError] = useState<"name" | "terms" | null>(null);
  const value = code.trim();
  const codeState: CodeState = !value
    ? "idle"
    : checked?.code === value
      ? checked.state
      : "checking";

  useEffect(() => {
    let stale = false;
    const timer = value
      ? setTimeout(() => {
          void checkCodeFn({ data: { code: value } })
            .then((result) => {
              if (stale) return;
              const state = !result.valid ? "invalid" : result.available ? "available" : "taken";
              setChecked({ code: value, state });
            })
            .catch(() => {
              // A failed check does not block the form; the server checks again on submit.
              if (!stale) setChecked({ code: value, state: "idle" });
            });
        }, 300)
      : undefined;
    return () => {
      stale = true;
      if (timer) clearTimeout(timer);
    };
  }, [value]);

  const blocked = codeState === "checking" || codeState === "taken" || codeState === "invalid";
  return (
    <form
      noValidate
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (blocked) return;
        if (!props.hideProfileFields && !name.trim()) {
          setFieldError("name");
          return;
        }
        if (props.terms && !accepted) {
          setFieldError("terms");
          return;
        }
        setFieldError(null);
        void run(() =>
          applyFn({
            data: {
              programSlug: props.programSlug,
              name: name.trim(),
              note: note || null,
              customCode: value || null,
              acceptedTerms: accepted,
            },
          }),
        ).then((result) => {
          if (result) props.onApplied?.(result.status);
        });
      }}
    >
      {props.hideProfileFields ? null : (
        <>
          <Label htmlFor="name">{t("nameLabel")}</Label>
          <Input
            id="name"
            required
            aria-invalid={fieldError === "name"}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (fieldError === "name") setFieldError(null);
            }}
          />
          {fieldError === "name" ? (
            <p className="text-xs text-destructive">{t("nameRequired")}</p>
          ) : null}
        </>
      )}
      <Label htmlFor="code">{t("codeLabel")}</Label>
      <Input
        id="code"
        maxLength={30}
        autoComplete="off"
        placeholder={t("codePlaceholder")}
        aria-describedby="code-status"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <p
        id="code-status"
        role="status"
        className={
          codeState === "taken" || codeState === "invalid"
            ? "text-xs text-destructive"
            : "text-xs text-muted-foreground"
        }
      >
        {codeState === "idle"
          ? t(props.hasDiscount ? "codeHintDiscount" : "codeHint")
          : t(`codeStatus.${codeState}`)}
      </p>
      {props.hideProfileFields ? null : (
        <>
          <Label htmlFor="note">{t("noteLabel")}</Label>
          <Textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </>
      )}
      {props.terms ? (
        <div className="grid gap-2 rounded-md border p-3 text-sm">
          <details>
            <summary className="cursor-pointer font-medium">{t("termsTitle")}</summary>
            <p className="mt-2 max-h-56 overflow-y-auto text-xs whitespace-pre-wrap text-muted-foreground">
              {props.terms}
            </p>
          </details>
          <label className="flex items-start gap-2">
            <input
              id="accept-terms"
              type="checkbox"
              required
              className="mt-0.5 size-4 accent-primary"
              checked={accepted}
              onChange={(event) => {
                setAccepted(event.target.checked);
                if (fieldError === "terms") setFieldError(null);
              }}
            />
            {t("termsAccept")}
          </label>
          {fieldError === "terms" ? (
            <p className="text-xs text-destructive">{t("termsRequired")}</p>
          ) : null}
        </div>
      ) : null}
      <Button type="submit" disabled={pending || blocked}>
        {props.submitLabel}
      </Button>
    </form>
  );
}
