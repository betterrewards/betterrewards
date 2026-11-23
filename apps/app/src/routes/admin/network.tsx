import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Card, Empty, Field, PageHeader, StatusBadge, useAction } from "~/components/kit";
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
} from "~/server/fns/network";

export const Route = createFileRoute("/admin/network")({
  loader: () => getNetworkFn(),
  component: NetworkPage,
});

function NetworkPage() {
  const t = useTranslations("network");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { status, applications, programs, viewerRole } = Route.useLoaderData();
  const { run, pending } = useAction();
  const [code, setCode] = useState("");
  const isOwner = viewerRole === "owner";
  const connected = status.connection?.status === "connected";

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("connection")}>
          {!status.enabled ? (
            <div className="grid gap-2 text-sm">
              <p>{t("off")}</p>
              <p className="text-muted-foreground">{t("offHint")}</p>
              <code className="rounded bg-muted p-2 font-mono text-xs">
                node worker/index.mjs create-network-key
              </code>
            </div>
          ) : connected && status.connection ? (
            <div className="grid gap-2 text-sm">
              <p>
                <StatusBadge state="active" />{" "}
                {t("connectedTo", { url: status.connection.networkUrl })}
              </p>
              <p className="text-muted-foreground">
                {t("instanceId")}: <code className="font-mono">{status.connection.instanceId}</code>
              </p>
              {status.connection.lastSyncAt ? (
                <p className="text-muted-foreground">
                  {t("lastSync", {
                    date: formatDate(status.connection.lastSyncAt, locale, timeZone),
                  })}
                </p>
              ) : null}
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
                <div>
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      if (window.confirm(t("disconnectConfirm")))
                        void run(() => disconnectNetworkFn());
                    }}
                  >
                    {t("disconnect")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => connectNetworkFn({ data: { code } }), t("connected")).then(() =>
                  setCode(""),
                );
              }}
            >
              <p className="text-sm text-muted-foreground">
                {t("connectHint", { url: status.networkUrl ?? "" })}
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
                <Button type="submit" disabled={!isOwner || pending || code.trim().length < 8}>
                  {t("connect")}
                </Button>
              </div>
            </form>
          )}
        </Card>
        <Card title={t("listings")}>
          <p className="mb-3 text-sm text-muted-foreground">{t("listingsHint")}</p>
          {programs.length === 0 ? (
            <Empty>{t("noPrograms")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {programs.map((program) => (
                <li key={program.id}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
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
          <Empty>{t("noApplications")}</Empty>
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
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() =>
                            void run(() =>
                              decideNetworkApplicationFn({
                                data: { id: application.id, decision: "rejected" },
                              }),
                            )
                          }
                        >
                          {t("reject")}
                        </Button>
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
