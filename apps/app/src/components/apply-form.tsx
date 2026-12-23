import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { nativeSelectClass, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { withHttps } from "~/lib/links";
import { AUDIENCE_SIZES, detectChannelKind, type AudienceSize } from "~/lib/onboarding";
import { applyFn, checkCodeFn } from "~/server/fns/portal";

type CodeState = "idle" | "checking" | "available" | "taken" | "invalid";
type FieldError = "name" | "terms" | "channel" | "website" | "proof";

const isHttpUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(withHttps(raw));
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname.includes(".")
    );
  } catch {
    return false;
  }
};

/**
 * The application form on the join page and in the portal, with an optional chosen code.
 * With `collectProfile` (the join page) it also collects the partner profile in the same
 * submit — name, code, one channel, and the rest folded away — so the portal's profile
 * step is already done when the partner arrives.
 */
export function ApplyForm(props: {
  programSlug: string;
  defaultName: string;
  defaultNote?: string | null;
  /** Hide duplicate name & note inputs when the partner already filled them in onboarding step 1. */
  hideProfileFields?: boolean;
  /** Join page only: also collect the partner profile with the application. */
  collectProfile?: boolean;
  /** Manual review: the channel link is required with the application. */
  requireChannel?: boolean;
  submitLabel: string;
  /** The partner agreement; when set, it must be accepted. */
  terms?: string | null;
  /** The program gives referred customers a discount, so the code doubles as a promotion code. */
  hasDiscount?: boolean;
  onApplied?: (status: string) => void;
}) {
  const t = useTranslations("join");
  const tp = useTranslations("partnerProfile");
  const { run, pending } = useAction();
  const [name, setName] = useState(props.defaultName);
  const [note, setNote] = useState(props.defaultNote ?? "");
  const [code, setCode] = useState("");
  const [channelUrl, setChannelUrl] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [audienceSize, setAudienceSize] = useState<AudienceSize | "">("");
  const [proofUrl, setProofUrl] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [checked, setChecked] = useState<{ code: string; state: CodeState } | null>(null);
  const [fieldError, setFieldError] = useState<FieldError | null>(null);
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
  const collectProfile = Boolean(props.collectProfile) && !props.hideProfileFields;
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
        if (collectProfile) {
          if (props.requireChannel && !channelUrl.trim()) {
            setFieldError("channel");
            return;
          }
          if (channelUrl.trim() && !isHttpUrl(channelUrl.trim())) {
            setFieldError("channel");
            return;
          }
          if (websiteUrl.trim() && !isHttpUrl(websiteUrl.trim())) {
            setFieldError("website");
            return;
          }
          if (proofUrl.trim() && !isHttpUrl(proofUrl.trim())) {
            setFieldError("proof");
            return;
          }
        }
        if (props.terms && !accepted) {
          setFieldError("terms");
          return;
        }
        setFieldError(null);
        const channel = withHttps(channelUrl);
        const proof = withHttps(proofUrl);
        let proofLabel = "Proof";
        try {
          proofLabel = new URL(proof).hostname;
        } catch {
          // Keep the fallback label; the server still validates the URL.
        }
        void run(() =>
          applyFn({
            data: {
              programSlug: props.programSlug,
              name: name.trim(),
              note: note || null,
              customCode: value || null,
              acceptedTerms: accepted,
              ...(collectProfile
                ? {
                    profile: {
                      displayName: name.trim(),
                      bio: note,
                      websiteUrl: withHttps(websiteUrl) || null,
                      audienceSize: audienceSize || null,
                      channels: channel
                        ? [
                            {
                              kind: detectChannelKind(channel) ?? "other",
                              url: channel,
                              followers: null,
                            },
                          ]
                        : [],
                      proofLinks: proof ? [{ label: proofLabel, url: proof }] : [],
                    },
                  }
                : {}),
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
      {collectProfile ? (
        <>
          <Label htmlFor="apply-channel">
            {tp("channelUrl")}
            {props.requireChannel ? " *" : ""}
          </Label>
          <Input
            id="apply-channel"
            type="url"
            required={Boolean(props.requireChannel)}
            aria-invalid={fieldError === "channel"}
            placeholder="youtube.com/@yourchannel"
            value={channelUrl}
            onChange={(e) => {
              setChannelUrl(e.target.value);
              if (fieldError === "channel") setFieldError(null);
            }}
          />
          {fieldError === "channel" ? (
            <p className="text-xs text-destructive">
              {props.requireChannel && !channelUrl.trim()
                ? tp("channelRequired")
                : tp("urlInvalid")}
            </p>
          ) : null}
          <details className="grid gap-3 rounded-md border p-3">
            <summary className="cursor-pointer text-sm font-medium">{t("tellMore")}</summary>
            <div className="mt-3 grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="note">{t("noteLabel")}</Label>
                <Textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="apply-website">{tp("websiteUrl")}</Label>
                <Input
                  id="apply-website"
                  type="url"
                  aria-invalid={fieldError === "website"}
                  placeholder="https://yoursite.com"
                  value={websiteUrl}
                  onChange={(e) => {
                    setWebsiteUrl(e.target.value);
                    if (fieldError === "website") setFieldError(null);
                  }}
                />
                {fieldError === "website" ? (
                  <p className="text-xs text-destructive">{tp("urlInvalid")}</p>
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="apply-audience">{tp("audienceSize")}</Label>
                <select
                  id="apply-audience"
                  className={nativeSelectClass}
                  value={audienceSize}
                  onChange={(e) =>
                    setAudienceSize(AUDIENCE_SIZES.find((size) => size === e.target.value) ?? "")
                  }
                >
                  <option value="">{tp("audiencePlaceholder")}</option>
                  {AUDIENCE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {tp(`audiences.${size}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="apply-proof">{t("proofLinkLabel")}</Label>
                <Input
                  id="apply-proof"
                  type="url"
                  aria-invalid={fieldError === "proof"}
                  placeholder="https://…"
                  value={proofUrl}
                  onChange={(e) => {
                    setProofUrl(e.target.value);
                    if (fieldError === "proof") setFieldError(null);
                  }}
                />
                {fieldError === "proof" ? (
                  <p className="text-xs text-destructive">{tp("urlInvalid")}</p>
                ) : null}
              </div>
            </div>
          </details>
        </>
      ) : props.hideProfileFields ? null : (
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
      <Button type="submit" loading={pending} disabled={blocked}>
        {props.submitLabel}
      </Button>
    </form>
  );
}
