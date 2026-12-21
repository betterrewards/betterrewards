import { createFileRoute } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  ConfirmButton,
  CopyField,
  Field,
  nativeSelectClass,
  PageHeader,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { AdminProgramTabs } from "~/components/admin-sub-nav";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { formatMinorUnits, parseMajorUnits } from "@betterrewards/core";
import {
  DiscountFields,
  type DiscountForm,
  DiscountPreview,
  discountTerms,
  ProgramProductsField,
  selectedPeriods,
  StoreOfferStatus,
} from "~/components/program-products";
import { endOfLocalDay, formatDate, formatMoney, toLocalDateInput } from "~/lib/format";
import { describeDiscount } from "~/lib/referral-discount";
import {
  archiveProgramFn,
  createProgramFn,
  getPrograms,
  updateProgramFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/programs")({
  loader: () => getPrograms(),
  component: ProgramsPage,
});

type Data = Awaited<ReturnType<typeof getPrograms>>;
type Program = Data["programs"][number];

function ProgramsPage() {
  const t = useTranslations("programs");
  const tc = useTranslations("common");
  const locale = useLocale();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [editing, setEditing] = useState<Program | "new" | null>(
    data.programs.length === 0 ? "new" : null,
  );

  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          <Button variant={editing ? "outline" : "default"} onClick={() => setEditing("new")}>
            {t("add")}
          </Button>
        }
      />
      <AdminProgramTabs />
      {editing ? (
        <ProgramForm
          key={editing === "new" ? "new" : editing.id}
          program={editing === "new" ? null : editing}
          data={data}
          onDone={() => setEditing(null)}
        />
      ) : null}
      <div className="grid gap-4">
        {data.programs.map((program) => (
          <Card
            key={program.id}
            title={program.name}
            actions={
              <div className="flex items-center gap-2">
                <StatusBadge state={program.status} />
                <Button size="sm" variant="outline" onClick={() => setEditing(program)}>
                  {t("edit")}
                </Button>
                {program.status === "active" ? (
                  <ConfirmButton
                    label={t("archive")}
                    title={t("archiveTitle", { name: program.name })}
                    description={t("archiveHint")}
                    confirmLabel={t("archiveConfirm", { name: program.name })}
                    variant="danger"
                    loading={pending}
                    onConfirm={() =>
                      void run(() => archiveProgramFn({ data: { id: program.id, archived: true } }))
                    }
                  />
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    loading={pending}
                    onClick={() =>
                      void run(() =>
                        archiveProgramFn({ data: { id: program.id, archived: false } }),
                      )
                    }
                  >
                    {t("restore")}
                  </Button>
                )}
              </div>
            }
          >
            <dl className="grid gap-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">{t("rate")}</dt>
                <dd>
                  {program.rateType === "percent"
                    ? `${(program.rateBps ?? 0) / 100}%`
                    : formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("duration")}</dt>
                <dd>
                  {program.durationKind === "first_payment"
                    ? t("firstPayment")
                    : program.durationKind === "lifetime"
                      ? t("lifetime")
                      : t("monthsCount", { months: Number(program.durationMonths) })}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("holdDays")}</dt>
                <dd>{program.holdDays}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("endsOn")}</dt>
                <dd>{program.endsAt ? formatDate(program.endsAt, locale, "UTC") : tc("none")}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("discount")}</dt>
                <dd>
                  {program.discountBps && program.couponDuration
                    ? describeDiscount(
                        {
                          percentOff: program.discountBps / 100,
                          duration: program.couponDuration,
                          months: program.couponDurationMonths,
                        },
                        locale === "zh" ? "zh" : "en",
                      )
                    : tc("none")}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground">{t("mobileOffers")}</dt>
                <dd className="break-all">
                  {program.appStoreOfferId || program.googlePlayOfferId
                    ? [
                        program.appStoreOfferId ? `iOS ${program.appStoreOfferId}` : null,
                        program.googlePlayOfferId ? `Android ${program.googlePlayOfferId}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : tc("none")}
                </dd>
              </div>
            </dl>
            {program.codesStuckOn > 0 ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {t("codesStuckOn", { count: program.codesStuckOn })}
              </p>
            ) : null}
            {program.codesStuckOff > 0 ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {t("codesStuckOff", { count: program.codesStuckOff })}
              </p>
            ) : null}
            <StoreOfferStatus
              programId={program.id}
              offers={program.storeOffers}
              storeCatalog={data.storeCatalog}
            />
            <div className="mt-4">
              <div className="mb-1 text-xs text-muted-foreground">{t("joinLink")}</div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <CopyField value={`${data.appUrl}/join/${program.slug}`} />
                </div>
                <Button asChild size="sm" variant="outline">
                  <a href={`/join/${program.slug}`} target="_blank" rel="noreferrer">
                    {t("previewJoin")}
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

const slugPreview = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "my-program";

function ProgramForm(props: { program: Program | null; data: Data; onDone: () => void }) {
  const t = useTranslations("programs");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const p = props.program;
  const initialEndsOn = p?.endsAt ? toLocalDateInput(p.endsAt) : "";
  const [form, setForm] = useState({
    name: p?.name ?? "",
    destinationUrl: p?.destinationUrl ?? "https://",
    description: p?.description ?? "",
    promoNotes: p?.promoNotes ?? "",
    slug: "",
    rateType: p?.rateType ?? "percent",
    percent: p?.rateBps != null ? String(p.rateBps / 100) : "30",
    flatAmount:
      p?.rateAmount != null ? formatMinorUnits(p.rateAmount, p.rateCurrency ?? "usd") : "",
    flatCurrency: p?.rateCurrency ?? "usd",
    durationKind: p?.durationKind ?? "first_payment",
    months: p?.durationMonths != null ? String(p.durationMonths) : "12",
    holdDays: String(p?.holdDays ?? 30),
    windowDays: String(p?.attributionWindowDays ?? 90),
    attributionModel: p?.attributionModel ?? "last_click",
    discount: Boolean(p?.discountBps),
    discountPercent: p?.discountBps ? String(p.discountBps / 100) : "10",
    discountMonths:
      p?.couponDuration === "repeating" && p.couponDurationMonths
        ? String(Math.min(p.couponDurationMonths, 12))
        : p?.couponDuration === "forever"
          ? "12"
          : "1",
    appStoreOfferId: p?.appStoreOfferId ?? "",
    googlePlayOfferId: p?.googlePlayOfferId ?? "",
    appLinks: p?.appLinks ?? true,
    listed: p?.listed ?? true,
    eligible: p?.webProductIds ?? [],
    storeProducts: p?.storeProducts ?? [],
    endsOn: initialEndsOn,
  });
  const discountForm: DiscountForm = {
    enabled: form.discount,
    percent: form.discountPercent,
    months: form.discountMonths,
  };
  const periods = selectedPeriods(
    props.data.catalog,
    form.eligible,
    props.data.storeCatalog,
    form.storeProducts,
  );
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });

  function payload() {
    return {
      name: form.name,
      destinationUrl: form.destinationUrl,
      description: form.description.trim() || null,
      promoNotes: form.promoNotes.trim() || null,
      rate:
        form.rateType === "percent"
          ? { type: "percent" as const, bps: Math.round(Number(form.percent) * 100) }
          : {
              type: "flat" as const,
              amount: parseMajorUnits(form.flatAmount, form.flatCurrency) ?? 0,
              currency: form.flatCurrency,
            },
      duration:
        form.durationKind === "fixed_months"
          ? { kind: "fixed_months" as const, months: Number(form.months) }
          : { kind: form.durationKind },
      holdDays: Number(form.holdDays),
      attributionWindowDays: Number(form.windowDays),
      attributionModel: form.attributionModel,
      appStoreOfferId: form.appStoreOfferId.trim() || null,
      googlePlayOfferId: form.googlePlayOfferId.trim() || null,
      appLinks: form.appLinks,
      listed: form.listed,
      webProductIds: form.eligible,
      storeProducts: form.storeProducts.map((row) => ({
        id: row.id,
        referralProductId: row.referralProductId,
      })),
      // The program runs through the chosen day in the admin's time zone. An untouched date
      // keeps its exact moment.
      endsAt:
        form.endsOn === initialEndsOn
          ? p?.endsAt
            ? new Date(p.endsAt)
            : null
          : form.endsOn
            ? endOfLocalDay(form.endsOn)
            : null,
    };
  }

  return (
    <Card className="mb-4" title={p ? p.name : t("add")}>
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          const terms = discountTerms(discountForm);
          const discount = form.discount
            ? {
                bps: Math.round(terms.percentOff * 100),
                duration: terms.duration,
                months: terms.months,
              }
            : null;
          const action: () => Promise<unknown> = p
            ? () =>
                updateProgramFn({
                  data: {
                    id: p.id,
                    ...payload(),
                    // A coupon in the payment provider cannot change its terms; anything else can.
                    ...(p.couponId ? {} : { discount }),
                  },
                })
            : () =>
                createProgramFn({
                  data: {
                    ...payload(),
                    ...(form.slug.trim() ? { slug: form.slug.trim() } : {}),
                    discount,
                  },
                });
          void run(action, p ? tc("saved") : tc("createdToast")).then((result) => {
            if (result !== undefined || p) props.onDone();
          });
        }}
      >
        <Field label={tc("name")}>
          <Input required value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label={t("destinationUrl")}>
          <Input
            required
            type="url"
            value={form.destinationUrl}
            onChange={(e) => set({ destinationUrl: e.target.value })}
          />
        </Field>
        <div className="md:col-span-2">
          <Field label={t("description")} hint={t("descriptionHint")}>
            <Textarea
              rows={2}
              maxLength={2000}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </Field>
        </div>
        {p ? null : (
          <Field label={t("slug")} hint={t("slugHint")}>
            <Input
              maxLength={63}
              pattern="[a-zA-Z0-9][a-zA-Z0-9\-]*"
              placeholder={slugPreview(form.name)}
              value={form.slug}
              onChange={(e) => set({ slug: e.target.value })}
            />
          </Field>
        )}
        <div className="md:col-span-2">
          <Field label={t("promoNotes")} hint={t("promoNotesHint")}>
            <Textarea
              rows={3}
              maxLength={4000}
              value={form.promoNotes}
              onChange={(e) => set({ promoNotes: e.target.value })}
            />
          </Field>
        </div>
        <Field label={t("rate")}>
          <select
            className={nativeSelectClass}
            value={form.rateType}
            onChange={(e) => set({ rateType: e.target.value === "flat" ? "flat" : "percent" })}
          >
            <option value="percent">{t("percent")}</option>
            <option value="flat">{t("flat")}</option>
          </select>
        </Field>
        {form.rateType === "percent" ? (
          <Field label={t("percentValue")}>
            <Input
              type="number"
              min={0}
              max={100}
              step="0.01"
              required
              value={form.percent}
              onChange={(e) => set({ percent: e.target.value })}
            />
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("flatAmount")}>
              <Input
                inputMode="decimal"
                pattern="[0-9]+(\.[0-9]+)?"
                placeholder="10.00"
                required
                value={form.flatAmount}
                onChange={(e) => set({ flatAmount: e.target.value })}
              />
            </Field>
            <Field label={tc("currency")}>
              <Input
                maxLength={3}
                required
                value={form.flatCurrency}
                onChange={(e) => set({ flatCurrency: e.target.value.toLowerCase() })}
              />
            </Field>
          </div>
        )}
        <Field label={t("duration")}>
          <select
            className={nativeSelectClass}
            value={form.durationKind}
            onChange={(e) =>
              set({
                durationKind:
                  e.target.value === "lifetime"
                    ? "lifetime"
                    : e.target.value === "fixed_months"
                      ? "fixed_months"
                      : "first_payment",
              })
            }
          >
            <option value="first_payment">{t("firstPayment")}</option>
            <option value="fixed_months">{t("fixedMonths")}</option>
            <option value="lifetime">{t("lifetime")}</option>
          </select>
        </Field>
        {form.durationKind === "fixed_months" ? (
          <Field label={t("months")}>
            <Input
              type="number"
              min={1}
              max={120}
              required
              value={form.months}
              onChange={(e) => set({ months: e.target.value })}
            />
          </Field>
        ) : (
          <span />
        )}

        <div className="grid gap-2 md:col-span-2">
          <ProgramProductsField
            webCatalog={props.data.catalog}
            storeCatalog={props.data.storeCatalog}
            stores={props.data.stores}
            eligible={form.eligible}
            onEligible={(eligible) => set({ eligible })}
            webLocked={Boolean(p?.couponId)}
            selection={form.storeProducts}
            onSelection={(storeProducts) => set({ storeProducts })}
          />
          {form.discount && !p?.couponId ? (
            <p className="text-xs text-muted-foreground">{t("productsLockHint")}</p>
          ) : null}
        </div>

        <fieldset className="grid gap-3 rounded-xl border border-primary/25 bg-primary/[0.04] p-4 md:col-span-2">
          {p?.couponId ? (
            <div className="grid gap-1">
              <span className="text-sm font-semibold">{t("discount")}</span>
              <p className="text-xs text-muted-foreground">{t("discountLocked")}</p>
            </div>
          ) : (
            <>
              <div className="grid gap-1">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={form.discount}
                    onChange={(e) => set({ discount: e.target.checked })}
                  />
                  {t("discount")}
                </label>
                <p className="text-xs text-muted-foreground">{t("discountHint")}</p>
                <p className="text-xs text-muted-foreground">
                  {props.data.promotionCodesAvailable
                    ? t("discountAppHint")
                    : `${t("discountWithoutStripe")} ${t("discountAppHint")}`}
                </p>
              </div>
              {p?.couponDuration === "forever" ? (
                <p className="text-xs text-muted-foreground">{t("discountLegacyForever")}</p>
              ) : null}
              {form.discount ? (
                <DiscountFields
                  form={discountForm}
                  periods={periods}
                  onChange={(next) =>
                    set({ discountPercent: next.percent, discountMonths: next.months })
                  }
                />
              ) : null}
            </>
          )}
          {form.discount ? (
            <DiscountPreview
              form={discountForm}
              webCatalog={props.data.catalog}
              eligible={form.eligible}
              storeCatalog={props.data.storeCatalog}
              selection={form.storeProducts}
            />
          ) : null}
        </fieldset>

        <details className="rounded-md border p-3 md:col-span-2">
          <summary className="cursor-pointer text-sm font-medium">
            {t("advancedTerms")}
            <span className="ml-2 font-normal text-muted-foreground">
              {t("advancedSummary", {
                hold: form.holdDays || "0",
                window: form.windowDays || "0",
                model: form.attributionModel,
              })}
            </span>
          </summary>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <Field label={t("holdDays")}>
              <Input
                type="number"
                min={0}
                max={365}
                required
                value={form.holdDays}
                onChange={(e) => set({ holdDays: e.target.value })}
              />
            </Field>
            <Field label={t("windowDays")} hint={t("windowDaysHint")}>
              <Input
                type="number"
                min={1}
                max={365}
                required
                value={form.windowDays}
                onChange={(e) => set({ windowDays: e.target.value })}
              />
            </Field>
            <Field label={t("attributionModel")} hint={t("attributionModelHint")}>
              <select
                className={nativeSelectClass}
                value={form.attributionModel}
                onChange={(e) =>
                  set({
                    attributionModel:
                      e.target.value === "first_click" ? "first_click" : "last_click",
                  })
                }
              >
                <option value="last_click">{t("lastClick")}</option>
                <option value="first_click">{t("firstClick")}</option>
              </select>
            </Field>
          </div>
        </details>

        <Field label={t("endsOn")} hint={t("endsOnHint")}>
          <Input
            type="date"
            value={form.endsOn}
            onChange={(e) => set({ endsOn: e.target.value })}
          />
        </Field>

        <div className="grid gap-3 md:col-span-2 sm:grid-cols-2">
          <Field label={t("appStoreOfferId")} hint={t("appStoreOfferIdHint")}>
            <Input
              value={form.appStoreOfferId}
              placeholder="pro_yearly_referral"
              onChange={(e) => set({ appStoreOfferId: e.target.value })}
            />
          </Field>
          <Field label={t("googlePlayOfferId")} hint={t("googlePlayOfferIdHint")}>
            <Input
              value={form.googlePlayOfferId}
              placeholder="partner-20-off"
              onChange={(e) => set({ googlePlayOfferId: e.target.value })}
            />
          </Field>
        </div>

        <div className="grid gap-1 md:col-span-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={form.appLinks}
              onChange={(e) => set({ appLinks: e.target.checked })}
            />
            {t("appLinks")}
          </label>
          <p className="text-xs text-muted-foreground">{t("appLinksHint")}</p>
        </div>

        <div className="grid gap-1 md:col-span-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={form.listed}
              onChange={(e) => set({ listed: e.target.checked })}
            />
            {t("listed")}
          </label>
          <p className="text-xs text-muted-foreground">{t("listedHint")}</p>
        </div>

        <div className="flex justify-end gap-2 md:col-span-2">
          <Button type="button" variant="outline" onClick={props.onDone}>
            {tc("cancel")}
          </Button>
          <Button type="submit" loading={pending}>
            {t("saveProgram")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
