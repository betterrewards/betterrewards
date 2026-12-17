import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import {
  Card,
  ConfirmButton,
  Empty,
  Field,
  PageHeader,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate, useDisplayTimeZone } from "~/lib/format";
import {
  connectNetworkFn,
  decideNetworkApplicationFn,
  disconnectNetworkFn,
  getNetworkFn,
  rotateNetworkKeyFn,
  setProgramListedFn,
  setSyncPartnerIndexFn,
} from "~/server/fns/network";

export const Route = createFileRoute("/admin/network")({
  validateSearch: z.object({
    connected: z
      .union([z.literal(1), z.literal("1")])
      .optional()
      .catch(undefined),
    oauth_error: z.string().max(200).optional().catch(undefined),
  }),
  loader: () => getNetworkFn(),
  component: NetworkPage,
});

function NetworkPage() {
  const t = useTranslations("network");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { status, applications, programs, viewerRole } = Route.useLoaderData();
  const search = Route.useSearch();
  const { run, pending } = useAction();
  const [code, setCode] = useState("");
  const isOwner = viewerRole === "owner";
  const connected = status.connection?.status === "connected";

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      {search.oauth_error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl border border-destructive/40 bg-card p-3 text-sm text-destructive"
        >
          {search.oauth_error}
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("connection")}>
          <div className="mb-4 rounded-lg border bg-secondary/40 p-3">
            <p className="text-xs text-muted-foreground">{t("currentProduct")}</p>
            <p className="font-medium">{status.productName}</p>
          </div>
          {connected && status.connection ? (
            <div className="grid gap-2 text-sm">
              <p>
                <StatusBadge state="active" />{" "}
                {t("connectedTo", { url: status.connection.networkUrl })}
              </p>
              <p className="text-muted-foreground">
                {t("instanceId")}: <code className="font-mono">{status.connection.instanceId}</code>
              </p>
              <p className="text-muted-foreground">
                {t("productId")}:{" "}
                <code className="font-mono">{status.connection.productId ?? "—"}</code>
              </p>
              <p className="text-muted-foreground">
                {t("productSlug")}:{" "}
                <code className="font-mono">{status.connection.productSlug ?? "—"}</code>
              </p>
              <p className="text-muted-foreground">
                {t("company")}: {status.connection.companyName ?? "—"}
              </p>
              {status.connection.productConsoleUrl ? (
                <Button asChild variant="outline" className="w-fit">
                  <a
                    href={status.connection.productConsoleUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {t("productConsole")}
                  </a>
                </Button>
              ) : null}
              {status.connection.lastSyncAt ? (
                <p className="text-muted-foreground">
                  {t("lastSync", {
                    date: formatDate(status.connection.lastSyncAt, locale, timeZone),
                  })}
                </p>
              ) : null}
              <label className="mt-1 flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4 cursor-pointer accent-primary"
                  disabled={!isOwner || pending}
                  checked={status.syncPartnerIndex}
                  onChange={(e) =>
                    void run(() => setSyncPartnerIndexFn({ data: { enabled: e.target.checked } }))
                  }
                />
                <span>
                  <span className="block font-medium">{t("syncPartnerIndex")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("syncPartnerIndexHint")}
                  </span>
                </span>
              </label>
              {status.connection.canRotate && isOwner ? (
                <div className="grid gap-2 rounded-md border p-3">
                  <p>{t("rotateHint")}</p>
                  <Button
                    className="w-fit"
                    disabled={pending}
                    onClick={() => void run(() => rotateNetworkKeyFn(), t("rotated"))}
                  >
                    {t("rotate")}
                  </Button>
                </div>
              ) : !status.connection.keyMatches ? (
                <p className="text-destructive">{t("keyMismatch")}</p>
              ) : null}
              {status.connection.lastError ? (
                <p className="text-destructive">{status.connection.lastError}</p>
              ) : null}
              {isOwner ? (
                <div className="mt-2">
                  <ConfirmButton
                    label={t("disconnect")}
                    title={t("disconnectTitle")}
                    description={t("disconnectConfirm")}
                    size="default"
                    variant="danger"
                    disabled={pending}
                    onConfirm={() => void run(() => disconnectNetworkFn())}
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-4 text-sm">
              <p className="text-muted-foreground">{t("oauthHint", { url: status.networkUrl })}</p>
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="mb-1.5 text-xs font-semibold tracking-wide uppercase">
                  {t("stepsTitle")}
                </p>
                <ol className="m-0 grid list-none gap-1 p-0 text-xs text-muted-foreground">
                  <li>{t("step1")}</li>
                  <li>{t("step2")}</li>
                  <li>{t("step3")}</li>
                </ol>
              </div>
              <div>
                {isOwner ? (
                  <Button asChild>
                    <a href="/api/network/oauth/start">{t("connectOAuth")}</a>
                  </Button>
                ) : (
                  <Button disabled>{t("connectOAuth")}</Button>
                )}
              </div>
              {status.enabled ? (
                <details className="rounded-lg border p-3">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                    {t("manualConnect")}
                  </summary>
                  <form
                    className="mt-3 grid gap-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(() => connectNetworkFn({ data: { code } }), t("connected")).then(
                        () => setCode(""),
                      );
                    }}
                  >
                    <p className="text-xs text-muted-foreground">
                      {t("connectHint", { url: status.networkUrl })}
                    </p>
                    <Field label={t("code")}>
                      <Input
                        disabled={!isOwner}
                        placeholder="BRN-XXXX-XXXX-XXXX"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        disabled={!isOwner || pending || code.trim().length < 8}
                      >
                        {t("connect")}
                      </Button>
                    </div>
                  </form>
                </details>
              ) : null}
            </div>
          )}
        </Card>
        <Card title={t("listings")}>
          <p className="mb-3 text-sm text-muted-foreground">
            {t(connected ? "listingsHint" : "listingsHintOffline")}
          </p>
          {programs.length === 0 ? (
            <Empty>{t("noPrograms")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {programs.map((program) => (
                <li key={program.id}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 cursor-pointer accent-primary"
                      disabled={!isOwner || pending}
                      checked={program.networkListed}
                      onChange={(e) =>
                        void run(() =>
                          setProgramListedFn({
                            data: { id: program.id, listed: e.target.checked },
                          }),
                        )
                      }
                    />
                    {program.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <Card title={t("applications")} className="mt-4">
        <p className="mb-3 text-sm text-muted-foreground">{t("applicationsHint")}</p>
        {applications.length === 0 ? (
          <Empty>{t(connected ? "noApplications" : "noApplicationsOffline")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("partner")}</TableHead>
                <TableHead>{t("program")}</TableHead>
                <TableHead>{t("channels")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {applications.map(({ application, programName }) => (
                <TableRow key={application.id}>
                  <TableCell>
                    <div className="font-medium">
                      {application.displayName}
                      {application.verified ? (
                        <span className="ml-2 text-xs text-muted-foreground">{t("verified")}</span>
                      ) : null}
                    </div>
                    {application.reputation ? (
                      <div className="text-xs">
                        {t(`levels.${application.reputation.level}`)}
                        {application.reputation.referrals > 0
                          ? ` · ${t("reputationStats", {
                              companies: application.reputation.companies,
                              referrals: application.reputation.referrals,
                              active: application.reputation.activeCustomers,
                            })}`
                          : ` · ${t("noReferralsYet")}`}
                      </div>
                    ) : null}
                    {application.note ? (
                      <div className="max-w-xs text-xs text-muted-foreground">
                        {application.note}
                      </div>
                    ) : null}
                    <div className="text-xs text-muted-foreground">
                      {formatDate(application.appliedAt, locale, timeZone)}
                    </div>
                  </TableCell>
                  <TableCell>{programName}</TableCell>
                  <TableCell>
                    <ul className="grid gap-1 text-xs">
                      {application.channels.map((channel) => (
                        <li key={channel.url}>
                          <a
                            className="underline"
                            href={channel.url}
                            target="_blank"
                            rel="noreferrer noopener"
                          >
                            {channel.type}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={application.status} />
                    {application.status === "approved" && !application.partnerId ? (
                      <div className="text-xs text-muted-foreground">{t("awaitingConsent")}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {application.status === "pending" ? (
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          disabled={pending}
                          onClick={() =>
                            void run(() =>
                              decideNetworkApplicationFn({
                                data: { id: application.id, decision: "approved" },
                              }),
                            )
                          }
                        >
                          {t("approve")}
                        </Button>
                        <ConfirmButton
                          label={t("reject")}
                          title={t("rejectTitle", { name: application.displayName })}
                          description={t("rejectHint")}
                          variant="danger"
                          disabled={pending}
                          onConfirm={() =>
                            void run(() =>
                              decideNetworkApplicationFn({
                                data: { id: application.id, decision: "rejected" },
                              }),
                            )
                          }
                        />
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
