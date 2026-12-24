import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { CodeForm } from "~/components/confirm-identity";
import { Card, ConfirmButton, CopyField, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { qrPath } from "~/lib/qr";
import {
  finishSecondFactorFn,
  removeSecondFactorFn,
  renewRecoveryCodesFn,
  startSecondFactorFn,
} from "~/server/fns/identity";

function QrImage({ value, label }: { value: string; label: string }) {
  const { path, size } = useMemo(() => qrPath(value), [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className="size-40 rounded-md border bg-white"
    >
      <path d={path} fill="#0a0a0b" />
    </svg>
  );
}

/** Two-step verification for the signed-in account: set up, new recovery codes, turn off. */
export function TwoStepCard(props: {
  status: { enabled: false } | { enabled: true; recoveryCodesLeft: number };
  className?: string;
}) {
  const t = useTranslations("twoStep");
  const { run, pending } = useAction();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const { status } = props;

  return (
    <Card title={t("title")} className={props.className}>
      <p className="-mt-2 mb-4 text-sm text-muted-foreground">
        {status.enabled ? t("onHint") : t("offHint")}
      </p>
      {codes ? (
        <div className="grid gap-3">
          <p className="text-sm font-medium">{t("codesTitle")}</p>
          <p className="text-sm text-muted-foreground">{t("codesHint")}</p>
          <ul className="grid grid-cols-2 gap-1 rounded-lg border bg-muted p-3 font-mono text-sm">
            {codes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <CopyField value={codes.join(" ")} label={t("copyCodes")} />
          <div>
            <Button type="button" onClick={() => setCodes(null)}>
              {t("codesSaved")}
            </Button>
          </div>
        </div>
      ) : status.enabled ? (
        <div className="grid gap-3">
          <p className="text-sm">{t("codesLeft", { count: status.recoveryCodesLeft })}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              loading={pending}
              onClick={() =>
                void run(() => renewRecoveryCodesFn()).then((result) => {
                  if (result) setCodes(result.recoveryCodes);
                })
              }
            >
              {t("newCodes")}
            </Button>
            <ConfirmButton
              label={t("turnOff")}
              title={t("turnOffTitle")}
              description={t("turnOffHint")}
              confirmLabel={t("turnOff")}
              variant="danger"
              loading={pending}
              onConfirm={() => void run(() => removeSecondFactorFn(), t("turnedOff"))}
            />
          </div>
        </div>
      ) : setup ? (
        <div className="grid gap-4">
          <p className="text-sm">{t("scan")}</p>
          <QrImage value={setup.uri} label={t("qr")} />
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">{t("typeSecret")}</span>
            <CopyField value={setup.secret} />
          </div>
          <CodeForm
            submitLabel={t("turnOn")}
            submit={async (code) => {
              const result = await run(async () => {
                const finished = await finishSecondFactorFn({ data: { code } });
                if (finished.result === "ok") {
                  setCodes(finished.recoveryCodes);
                  setSetup(null);
                }
                return finished;
              });
              return result?.result ?? "wrong";
            }}
          >
            <Button type="button" variant="ghost" size="sm" onClick={() => setSetup(null)}>
              {t("cancel")}
            </Button>
          </CodeForm>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          loading={pending}
          onClick={() =>
            void run(() => startSecondFactorFn()).then((result) => {
              if (result) setSetup(result);
            })
          }
        >
          {t("setUp")}
        </Button>
      )}
    </Card>
  );
}
