import type { BillingPlatform } from "../lib/provider-ids";
import { AlertTriangle, Check, ExternalLink } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useHostingEnv } from "~/components/brand";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import { CopyField, Field, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { KEY_PERMISSION_CHECKLIST, stripeRestrictedKeyUrl } from "~/lib/stripe-links";
import { saveStripeKeyFn, saveStripeWebhookSecretFn } from "~/server/billing/providers/stripe/fns";
import type {
  StripeConnectionView,
  StripeConnectResult,
} from "~/server/billing/providers/stripe/setup";

export type StripeConnectData = {
  connection: StripeConnectionView;
  webhookUrl: string;
  appUrl: string;
  requiredEvents: readonly string[];
  platforms: BillingPlatform[];
};

function Notice({ tone, children }: { tone: "ok" | "warn"; children: React.ReactNode }) {
  return (
    <p
      role="status"
      className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
        tone === "ok" ? "border-success/40 bg-success-soft" : "border-warning/40 bg-warning-soft"
      }`}
    >
      {tone === "ok" ? (
        <Check className="mt-0.5 size-4 flex-none text-success-foreground" aria-hidden />
      ) : (
        <AlertTriangle className="mt-0.5 size-4 flex-none" aria-hidden />
      )}
      <span>{children}</span>
    </p>
  );
}

/**
 * Connecting Stripe without environment variables: create a restricted key with one click,
 * paste it, and betterrewards stores it encrypted and creates its webhook endpoint. The
 * manual webhook form only appears when that cannot work (local URL, missing permission).
 */
export function StripeConnect({
  data,
  keyName,
  compact = false,
}: {
  data: StripeConnectData;
  keyName: string;
  /** Wizard: fold the permission list away and skip the platforms picker. */
  compact?: boolean;
}) {
  const t = useTranslations("stripeConnect");
  const tst = useTranslations("stripe");
  const { run, pending } = useAction();
  const { connection } = data;
  const { managed } = useHostingEnv();
  const [apiKey, setApiKey] = useState("");
  const [secret, setSecret] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [result, setResult] = useState<StripeConnectResult | null>(null);

  const keyFromEnv = connection.apiKeySource === "environment";
  const keySaved = connection.apiKeySource === "database";
  const showKeyForm = connection.canEdit && !keyFromEnv && (!keySaved || replacing);
  const needsManualWebhook =
    connection.apiKeySource !== null && connection.webhookSecretSource === null;

  const resultMessage = (outcome: StripeConnectResult) => {
    switch (outcome.webhook) {
      case "created":
        return { tone: "ok" as const, text: t("resultCreated") };
      case "exists":
        return { tone: "ok" as const, text: t("resultExists") };
      case "environment":
        return { tone: "ok" as const, text: t("resultEnvironment") };
      case "needs_public_url":
        return {
          tone: "warn" as const,
          text: t("resultNeedsPublicUrl", { url: data.appUrl, webhookUrl: data.webhookUrl }),
        };
      case "no_permission":
        return { tone: "warn" as const, text: t("resultNoPermission") };
      default:
        return { tone: "warn" as const, text: t("resultConflict") };
    }
  };

  const permissionsList = (
    <dl className="mb-3 grid gap-1.5 rounded-md bg-muted/50 p-2.5 text-xs">
      {(
        [
          ["read", t("permsRead")],
          ["webhook", t("permsWebhook")],
          ["discounts", t("permsDiscounts")],
        ] as const
      ).map(([group, level]) => (
        <div
          key={group}
          className="grid gap-0.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)] sm:gap-3"
        >
          <dt className="font-medium">{KEY_PERMISSION_CHECKLIST[group].join(", ")}</dt>
          <dd className="m-0 text-muted-foreground">{level}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <div className="grid gap-3">
      {connection.undecryptable ? <Notice tone="warn">{t("undecryptable")}</Notice> : null}

      <div className="border-t pt-4 first:border-t-0 first:pt-0">
        <div className="mb-1 text-sm font-medium">{t("stepKey")}</div>
        <p className="mb-2 text-xs text-muted-foreground">{t("stepKeyHint")}</p>
        {compact ? (
          <details className="mb-3 rounded-md bg-muted/50 p-2.5 text-xs">
            <summary className="cursor-pointer font-medium">{tst("permissions")}</summary>
            <div className="mt-2">{permissionsList}</div>
          </details>
        ) : (
          permissionsList
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm" variant="outline">
            <a href={stripeRestrictedKeyUrl({ name: keyName })} target="_blank" rel="noreferrer">
              {tst("createKey")}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a
              href={stripeRestrictedKeyUrl({ name: keyName, testMode: true })}
              target="_blank"
              rel="noreferrer"
            >
              {tst("createTestKey")}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </Button>
        </div>
      </div>

      <div className="border-t pt-4 first:border-t-0 first:pt-0">
        <div className="mb-1 text-sm font-medium">{t("stepPaste")}</div>
        <p className="mb-2 text-xs text-muted-foreground">{t("stepPasteHint")}</p>
        {keyFromEnv ? (
          <Notice tone="ok">{t("fromEnvironment", { last4: connection.apiKeyLast4 ?? "" })}</Notice>
        ) : !connection.canEdit ? (
          <p className="text-xs text-muted-foreground">{t("ownerOnly")}</p>
        ) : null}
        {connection.apiKeyMode ? (
          <p className="mb-2">
            <span className="inline-flex items-center rounded-sm border px-2.5 py-0.5 text-xs font-medium">
              {connection.apiKeyMode === "test" ? t("testModeBadge") : t("liveModeBadge")}
            </span>
          </p>
        ) : null}
        {connection.apiKeyMode === "test" && (keySaved || keyFromEnv) ? (
          <p className="mb-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs">
            {t("testRehearsal")}
          </p>
        ) : null}
        {keySaved && !replacing ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Notice tone="ok">{t("saved", { last4: connection.apiKeyLast4 ?? "" })}</Notice>
            {connection.canEdit ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setReplacing(true)}>
                {t("replace")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {showKeyForm ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => saveStripeKeyFn({ data: { apiKey } })).then((outcome) => {
                if (!outcome) return;
                setResult(outcome);
                setApiKey("");
                setReplacing(false);
              });
            }}
          >
            <div className="min-w-0 flex-1">
              <Field label={t("keyLabel")} htmlFor="stripe-key">
                <Input
                  id="stripe-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  placeholder="rk_live_…"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </Field>
            </div>
            <Button
              type="submit"
              variant={compact ? "outline" : "default"}
              loading={pending}
              disabled={!apiKey.trim()}
            >
              {t("connect")}
            </Button>
            {replacing ? (
              <Button type="button" variant="ghost" onClick={() => setReplacing(false)}>
                {t("cancel")}
              </Button>
            ) : null}
          </form>
        ) : null}
        {result ? (
          <div className="mt-3 grid gap-2">
            {(() => {
              const message = resultMessage(result);
              return <Notice tone={message.tone}>{message.text}</Notice>;
            })()}
            {result.missingPermissions.length > 0 ? (
              <Notice tone="warn">
                {t("missingPermissions", { list: result.missingPermissions.join(", ") })}
              </Notice>
            ) : null}
          </div>
        ) : null}
        {connection.webhookSecretSource ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {t("webhookReady", {
              source:
                connection.webhookSecretSource === "environment"
                  ? t("sourceEnvironment")
                  : t("sourceDatabase"),
            })}
          </p>
        ) : null}
      </div>

      {needsManualWebhook ? (
        <div className="border-t pt-4 first:border-t-0 first:pt-0">
          <div className="mb-1 text-sm font-medium">{t("manualTitle")}</div>
          <p className="mb-2 text-xs text-muted-foreground">{t("manualHint")}</p>
          <div className="grid gap-2">
            <CopyField value={data.webhookUrl} />
            <div className="flex flex-wrap gap-1.5">
              {data.requiredEvents.map((event) => (
                <code key={event} className="rounded border bg-muted px-2 py-0.5 text-xs">
                  {event}
                </code>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <a
                  href="https://dashboard.stripe.com/webhooks/create"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("openWebhooks")}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
              <Button asChild size="sm" variant="ghost">
                <a
                  href="https://dashboard.stripe.com/test/webhooks/create"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("testMode")}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            </div>
            {connection.canEdit ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() => saveStripeWebhookSecretFn({ data: { secret } })).then(
                    (outcome) => {
                      if (outcome?.ok) setSecret("");
                    },
                  );
                }}
              >
                <div className="min-w-0 flex-1">
                  <Field label={t("secretLabel")} htmlFor="stripe-webhook-secret">
                    <Input
                      id="stripe-webhook-secret"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      required
                      placeholder="whsec_…"
                      value={secret}
                      onChange={(event) => setSecret(event.target.value)}
                    />
                  </Field>
                </div>
                <Button type="submit" variant="outline" loading={pending} disabled={!secret.trim()}>
                  {t("saveSecret")}
                </Button>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}

      {managed ? null : (
        <details className="rounded-lg bg-muted/40 p-3 text-xs">
          <summary className="cursor-pointer font-medium">{t("envTitle")}</summary>
          <p className="mt-2 text-muted-foreground">{t("envHint")}</p>
          <pre className="my-2 w-0 min-w-full overflow-x-auto rounded-md bg-muted p-2.5 font-mono">
            {"STRIPE_API_KEY=rk_live_…\nSTRIPE_WEBHOOK_SECRET=whsec_…"}
          </pre>
          <ul className="m-0 grid list-disc gap-1 pl-5 text-muted-foreground">
            <li>{t("envVercel")}</li>
            <li>{t("envCloudflare")}</li>
            <li>{t("envDocker")}</li>
          </ul>
        </details>
      )}

      {compact ? null : (
        <BillingPlatformsPicker
          provider="stripe"
          platforms={data.platforms}
          canEdit={connection.canEdit}
        />
      )}
    </div>
  );
}
