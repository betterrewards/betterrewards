import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button, useHydrated } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { provideConfirmation } from "~/lib/confirm-identity";
import { errorMessage } from "~/lib/format";
import { confirmFn, startConfirmFn } from "~/server/fns/identity";
import type { ConfirmResult } from "~/server/services/second-factor";

/** One code: from the authenticator app, a recovery code, or sent by email. */
export function CodeForm(props: {
  submit: (code: string) => Promise<ConfirmResult>;
  submitLabel: string;
  children?: ReactNode;
}) {
  const t = useTranslations("confirmIdentity");
  const hydrated = useHydrated();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setPending(true);
    setError(null);
    try {
      const result = await props.submit(code);
      if (result !== "ok") {
        setError(t(result === "wrong" ? "wrongCode" : "tooManyTries"));
        setCode("");
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        aria-label={t("code")}
        placeholder={t("code")}
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus
        required
        minLength={6}
        maxLength={32}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        className="font-mono"
      />
      {error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {props.children ?? <span />}
        <Button type="submit" loading={pending} disabled={!hydrated}>
          {props.submitLabel}
        </Button>
      </div>
    </form>
  );
}

type Method = { method: "app" } | { method: "email"; email: string };

/** Asks for a code when the server wants to know it is still the person. Mounted at the root. */
export function ConfirmIdentityDialog() {
  const t = useTranslations("confirmIdentity");
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<Method | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = useRef<((confirmed: boolean) => void) | null>(null);

  const start = useCallback(async () => {
    setMethod(null);
    setError(null);
    try {
      setMethod(await startConfirmFn());
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  const close = useCallback((confirmed: boolean) => {
    setOpen(false);
    answer.current?.(confirmed);
    answer.current = null;
  }, []);

  useEffect(
    () =>
      provideConfirmation(() => {
        // Two actions at once: the later one asks, the earlier one is off.
        answer.current?.(false);
        setOpen(true);
        void start();
        return new Promise<boolean>((resolve) => {
          answer.current = resolve;
        });
      }),
    [start],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {method?.method === "app"
              ? t("appLead")
              : method
                ? t("emailLead", { email: method.email })
                : t("lead")}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {method ? (
          <CodeForm
            submitLabel={t("confirm")}
            submit={async (code) => {
              const { result } = await confirmFn({ data: { code } });
              if (result === "ok") close(true);
              return result;
            }}
          >
            {method.method === "email" ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => void start()}>
                {t("sendAgain")}
              </Button>
            ) : null}
          </CodeForm>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
