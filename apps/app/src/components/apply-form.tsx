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
  submitLabel: string;
  onApplied?: (status: string) => void;
}) {
  const t = useTranslations("join");
  const { run, pending } = useAction();
  const [name, setName] = useState(props.defaultName);
  const [note, setNote] = useState("");
  const [code, setCode] = useState("");
  const [checked, setChecked] = useState<{ code: string; state: CodeState } | null>(null);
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
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (blocked) return;
        void run(() =>
          applyFn({
            data: {
              programSlug: props.programSlug,
              name,
              note: note || null,
              customCode: value || null,
            },
          }),
        ).then((result) => {
          if (result) props.onApplied?.(result.status);
        });
      }}
    >
      <Label htmlFor="name">{t("nameLabel")}</Label>
      <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} />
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
        {codeState === "idle" ? t("codeHint") : t(`codeStatus.${codeState}`)}
      </p>
      <Label htmlFor="note">{t("noteLabel")}</Label>
      <Textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} />
      <Button type="submit" disabled={pending || blocked}>
        {props.submitLabel}
      </Button>
    </form>
  );
}
