import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { useTranslations } from "use-intl";
import type { RiskEvidence } from "~/server/db/schema/risk";

/** The parts of a risk flag the evidence wording needs (the risk page and the partner page). */
export type RiskHintFlag = {
  kind: string;
  status?: string;
  evidence: RiskEvidence | null;
  sharedWith: { id: string; name: string }[];
};

export function riskKindKey(kind: string) {
  switch (kind) {
    case "shared_payout":
      return "kindSharedPayout" as const;
    case "disposable_email":
      return "kindDisposableEmail" as const;
    case "paid_search":
      return "kindPaidSearch" as const;
    case "self_referral":
      return "kindSelfReferral" as const;
    default:
      return null;
  }
}

/** A hint's status as a small pill. Own labels (not the generic states): an open hint is
 * "needs a look", not a workflow state. */
export function RiskStatusBadge({ status }: { status: string }) {
  const t = useTranslations("risk");
  const label =
    status === "open"
      ? t("statusOpen")
      : status === "dismissed"
        ? t("statusDismissed")
        : status === "confirmed"
          ? t("statusConfirmed")
          : status === "cleared"
            ? t("statusCleared")
            : status;
  return (
    <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap">
      {label}
    </span>
  );
}

/** What was found, in one sentence, with the other partners linked for a shared payout. */
export function RiskFlagEvidence({ flag }: { flag: RiskHintFlag }) {
  const t = useTranslations("risk");
  let sentence: string;
  if (flag.kind === "shared_payout") {
    sentence = t("evidenceSharedPayout");
  } else if (flag.kind === "disposable_email") {
    sentence =
      flag.evidence && "domain" in flag.evidence
        ? t("evidenceDisposableEmail", { domain: flag.evidence.domain })
        : t("kindDisposableEmail");
  } else if (flag.kind === "paid_search") {
    if (flag.evidence && "clicks" in flag.evidence) {
      const parameters = flag.evidence.parameters.join(", ");
      sentence = flag.evidence.landingPage
        ? t("evidencePaidSearch", {
            month: flag.evidence.month,
            count: flag.evidence.clicks,
            parameters,
            page: flag.evidence.landingPage,
          })
        : t("evidencePaidSearchNoPage", {
            month: flag.evidence.month,
            count: flag.evidence.clicks,
            parameters,
          });
    } else {
      sentence = t("kindPaidSearch");
    }
  } else if (flag.kind === "self_referral") {
    sentence =
      flag.evidence && "count" in flag.evidence
        ? t("evidenceSelfReferral", { month: flag.evidence.month, count: flag.evidence.count })
        : t("kindSelfReferral");
  } else {
    return null;
  }
  return (
    <div className="grid grid-cols-1 gap-1">
      <p className="text-sm break-words">{sentence}</p>
      {flag.kind === "shared_payout" && flag.sharedWith.length > 0 ? (
        <p className="text-sm break-words text-muted-foreground">
          {t("sharedWithLabel")}:{" "}
          {flag.sharedWith.map((partner, index) => (
            <Fragment key={partner.id}>
              {index > 0 ? ", " : null}
              <Link
                to="/admin/partners/$id"
                params={{ id: partner.id }}
                className="font-medium text-foreground underline underline-offset-4"
              >
                {partner.name}
              </Link>
            </Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/** What to check next for this kind of hint. */
export function RiskFlagCheck({ kind }: { kind: string }) {
  const t = useTranslations("risk");
  const key = riskKindKey(kind);
  if (!key) return null;
  const sentence =
    kind === "shared_payout"
      ? t("checkSharedPayout")
      : kind === "disposable_email"
        ? t("checkDisposableEmail")
        : kind === "paid_search"
          ? t("checkPaidSearch")
          : t("checkSelfReferral");
  return <p className="text-sm break-words text-muted-foreground">{sentence}</p>;
}
