import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Field, nativeSelectClass, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { en } from "~/i18n/messages";
import { billingProviderInfo, isBillingProvider } from "~/lib/billing-providers";
import { formatMoney } from "~/lib/format";
import { cn } from "~/lib/utils";
import {
  appStoreOfferPlan,
  describeDiscountForPeriods,
  googlePlayOfferPlan,
  MAX_DISCOUNT_MONTHS,
  stripePeriod,
} from "~/lib/referral-discount";
import { importStoreCatalogFn, syncStoreOffersFn } from "~/server/fns/admin";
import type { StoreProvider } from "~/server/billing/store";
import type { StoreOfferView } from "~/server/services/store-offers";

// The products a program pays on and discounts (web providers, App Store, Google Play), its customer
// discount (one percentage for the first N months), and what that discount comes to on each
// selected product. Used by the program form and by onboarding.

export type WebCatalogProduct = {
  id: string;
  /** The web payment provider the product was imported from. */
  provider?: string;
  name: string;
  active: boolean;
  prices: {
    id: string;
    currency: string;
    unitAmount: number | null;
    recurringInterval: string | null;
    recurringIntervalCount: number | null;
    active: boolean;
  }[];
};

/** A web product's provider name, as the admin shows it everywhere. */
function webProviderLabel(provider: string | undefined): string | null {
  return provider && isBillingProvider(provider) ? billingProviderInfo(provider).label : null;
}

export type StoreCatalogProduct = {
  id: string;
  provider: "app_store" | "google_play";
  productId: string;
  basePlanId: string;
  name: string;
  groupName: string | null;
  billingPeriod: string | null;
  referencePriceMinor: number | null;
  referenceCurrency: string | null;
  active: boolean;
};

export type StoreSelection = {
  id: string;
  /** The product referred customers buy instead. */
  referralProductId: string | null;
  /** The instance makes the discount an offer in the store; false = it makes none. */
  createOffer: boolean;
};

const newSelection = (id: string): StoreSelection => ({
  id,
  referralProductId: null,
  createOffer: true,
});

/** What referred customers get on a picked store product. */
const REFERRED_PRICES = ["regular", "offer", "cheaper"] as const;
type ReferredPrice = (typeof REFERRED_PRICES)[number];

function referredPrice(row: StoreSelection, provider: StoreProvider): ReferredPrice {
  if (row.referralProductId) return row.createOffer ? "offer" : "cheaper";
  return provider === "google_play" && row.createOffer ? "offer" : "regular";
}

/** The product most likely meant: named after this one, else priced as the choice needs. */
function likelyReferral(
  product: StoreCatalogProduct,
  options: StoreCatalogProduct[],
  price: ReferredPrice,
): StoreCatalogProduct | undefined {
  const regular = product.referencePriceMinor ?? 0;
  const priced = options.filter((option) => {
    const minor = option.referencePriceMinor ?? 0;
    return price === "cheaper" ? minor < regular : minor === regular;
  });
  const named = (list: StoreCatalogProduct[]) =>
    list.find((option) => option.productId.startsWith(product.productId));
  return named(priced) ?? priced[0] ?? named(options) ?? options[0];
}

export type DiscountForm = { enabled: boolean; percent: string; months: string };

const PERIOD_VALUES = ["P1W", "P1M", "P2M", "P3M", "P6M", "P1Y"] as const;
type PeriodKey = (typeof PERIOD_VALUES)[number];
const PERIOD_KEYS: ReadonlySet<string> = new Set(PERIOD_VALUES);
const isPeriodKey = (period: string): period is PeriodKey => PERIOD_KEYS.has(period);
const isUnsupportedKey = (code: string): code is keyof typeof en.programs.unsupported =>
  Object.hasOwn(en.programs.unsupported, code);
const isOfferErrorKey = (code: string): code is keyof typeof en.programs.offerError =>
  Object.hasOwn(en.programs.offerError, code);

function usePeriodLabel() {
  const t = useTranslations("programs.period");
  return (period: string | null) =>
    period === null ? t("none") : isPeriodKey(period) ? t(period) : period;
}

/** The discount in the form, as the store mappers take it. */
export function discountTerms(form: DiscountForm) {
  const months = Math.min(Math.max(Math.round(Number(form.months) || 1), 1), MAX_DISCOUNT_MONTHS);
  return {
    percentOff: Number(form.percent) || 0,
    duration: months <= 1 ? ("once" as const) : ("repeating" as const),
    months: months <= 1 ? null : months,
  };
}

export function DiscountFields(props: {
  form: DiscountForm;
  onChange: (form: DiscountForm) => void;
  /** Billing periods of the selected products, to say what the discount comes to. */
  periods: (string | null)[];
}) {
  const t = useTranslations("programs");
  const locale = useLocale() === "zh" ? "zh" : "en";
  const { form } = props;
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("discountPercent")}>
          <Input
            type="number"
            min={1}
            max={100}
            step="0.5"
            required
            value={form.percent}
            onChange={(event) => props.onChange({ ...form, percent: event.target.value })}
          />
        </Field>
        <Field label={t("discountMonths")} hint={t("discountMonthsHint")}>
          <Input
            type="number"
            min={1}
            max={MAX_DISCOUNT_MONTHS}
            required
            value={form.months}
            onChange={(event) => props.onChange({ ...form, months: event.target.value })}
          />
        </Field>
      </div>
      {Number(form.percent) > 0 ? (
        <p className="text-sm font-medium">
          {describeDiscountForPeriods(discountTerms(form), locale, props.periods)}
        </p>
      ) : null}
    </div>
  );
}

/** Billing periods of everything selected, for wording the discount. */
export function selectedPeriods(
  webCatalog: WebCatalogProduct[],
  eligible: string[],
  storeCatalog: StoreCatalogProduct[],
  selection: StoreSelection[],
): (string | null)[] {
  const stripe = webCatalog
    .filter((product) => eligible.length === 0 || eligible.includes(product.id))
    .flatMap((product) =>
      product.prices
        .filter((price) => price.active)
        .map((price) => stripePeriod(price.recurringInterval, price.recurringIntervalCount)),
    );
  const ids = new Set(selection.map((row) => row.id));
  const store = storeCatalog.filter((row) => ids.has(row.id)).map((row) => row.billingPeriod);
  return [...stripe, ...store];
}

/** A store product as the stores name it: a product id, with the base plan on Google Play. */
const storeProductId = (product: Pick<StoreCatalogProduct, "productId" | "basePlanId">) =>
  product.basePlanId ? `${product.productId}:${product.basePlanId}` : product.productId;

type PickOption = { key: string; label: string };

/** Billing periods in reading order; anything else (one-time, prepaid) goes last. */
const PERIOD_ORDER = ["P1W", "P1M", "P2M", "P3M", "P6M", "P1Y"];
const OTHER_PERIOD = "other";

const periodRank = (period: string) => {
  const index = PERIOD_ORDER.indexOf(period);
  return index === -1 ? PERIOD_ORDER.length + (period === OTHER_PERIOD ? 1 : 0) : index;
};

/**
 * One store's products within a billing period: each picked product is a select (to swap it)
 * with a remove button, and one more select adds a product.
 */
function PickerRow(props: {
  label: string;
  chosen: PickOption[];
  available: PickOption[];
  disabled?: boolean;
  onAdd: (key: string) => void;
  onRemove: (key: string) => void;
  onReplace: (from: string, to: string) => void;
  /** Extra controls under a picked product: how the store gives the discount. */
  extra?: (key: string) => ReactNode;
}) {
  const t = useTranslations("programs");
  return (
    <div className="grid gap-2 sm:grid-cols-[7rem_1fr] sm:items-start">
      <div className="text-xs font-medium text-muted-foreground sm:pt-2.5">{props.label}</div>
      <div className="grid min-w-0 grid-cols-1 gap-2">
        {props.chosen.map((option) => (
          <div key={option.key} className="grid grid-cols-1 gap-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <select
                className={cn(nativeSelectClass, "min-w-0 flex-1")}
                value={option.key}
                disabled={props.disabled}
                onChange={(event) => props.onReplace(option.key, event.target.value)}
              >
                <option value={option.key}>{option.label}</option>
                {props.available.map((other) => (
                  <option key={other.key} value={other.key}>
                    {other.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("removeProduct")}
                disabled={props.disabled}
                onClick={() => props.onRemove(option.key)}
              >
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            {props.extra?.(option.key)}
          </div>
        ))}
        {props.available.length > 0 ? (
          <select
            className={cn(
              nativeSelectClass,
              "h-8 w-auto max-w-full justify-self-start border-dashed text-xs text-muted-foreground",
            )}
            value=""
            disabled={props.disabled}
            onChange={(event) => {
              if (event.target.value) props.onAdd(event.target.value);
            }}
          >
            <option value="">
              {props.chosen.length > 0 ? t("addAnotherProduct") : t("addProduct")}
            </option>
            {props.available.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        ) : null}
      </div>
    </div>
  );
}

export function ProgramProductsField(props: {
  webCatalog: WebCatalogProduct[];
  storeCatalog: StoreCatalogProduct[];
  stores: Record<StoreProvider, boolean>;
  /** Say what connecting a store would add. Only of use to a product sold in one. */
  storeNotes?: boolean;
  eligible: string[];
  onEligible: (ids: string[]) => void;
  /** A Stripe coupon pins the Stripe products. */
  webLocked: boolean;
  selection: StoreSelection[];
  onSelection: (rows: StoreSelection[]) => void;
}) {
  const t = useTranslations("programs");
  const periodLabel = usePeriodLabel();
  const locale = useLocale();
  const { run, pending } = useAction();
  const selected = new Map(props.selection.map((row) => [row.id, row]));
  const storeNotes =
    props.storeNotes ??
    (props.webCatalog.length === 0 || props.stores.app_store || props.stores.google_play);

  const price = (minor: number | null, currency: string | null) =>
    minor !== null && currency ? formatMoney(minor, currency, locale) : null;
  const storeOption = (product: StoreCatalogProduct): PickOption => ({
    key: product.id,
    label: [
      product.name,
      storeProductId(product),
      price(product.referencePriceMinor, product.referenceCurrency),
    ]
      .filter(Boolean)
      .join(" · "),
  });

  // Stripe products by the periods of their prices (a product can sit in several), and store
  // products by their own period.
  // Per billing period, the web products of each provider (one picker row per provider).
  const webByPeriod = new Map<string, Map<string, PickOption[]>>();
  for (const product of props.webCatalog) {
    if (!product.active && !props.eligible.includes(product.id)) continue;
    const byPeriod = new Map<string, string[]>();
    for (const item of product.prices.filter((entry) => entry.active)) {
      const period =
        stripePeriod(item.recurringInterval, item.recurringIntervalCount) ?? OTHER_PERIOD;
      const amount = price(item.unitAmount, item.currency);
      byPeriod.set(period, [...(byPeriod.get(period) ?? []), ...(amount ? [amount] : [])]);
    }
    const label = webProviderLabel(product.provider) ?? t("storeWeb");
    for (const [period, amounts] of byPeriod) {
      const providers = webByPeriod.get(period) ?? new Map<string, PickOption[]>();
      const options = providers.get(label) ?? [];
      options.push({ key: product.id, label: [product.name, ...amounts].join(" · ") });
      providers.set(label, options);
      webByPeriod.set(period, providers);
    }
  }
  const storeByPeriod = new Map<string, StoreCatalogProduct[]>();
  for (const product of props.storeCatalog) {
    if (!product.active && !selected.has(product.id)) continue;
    const period = product.billingPeriod ?? OTHER_PERIOD;
    storeByPeriod.set(period, [...(storeByPeriod.get(period) ?? []), product]);
  }
  const periods = [...new Set([...webByPeriod.keys(), ...storeByPeriod.keys()])].toSorted(
    (a, b) => periodRank(a) - periodRank(b),
  );

  const patch = (key: string, change: Partial<StoreSelection>) =>
    props.onSelection(
      props.selection.map((item) => (item.id === key ? { ...item, ...change } : item)),
    );

  const storeRow = (period: string, provider: "app_store" | "google_play") => {
    const products = (storeByPeriod.get(period) ?? []).filter((row) => row.provider === provider);
    if (products.length === 0) return null;
    const chosen = products.filter((row) => selected.has(row.id));
    const extra = (key: string) => {
      const row = selected.get(key);
      const product = products.find((item) => item.id === key);
      if (!row || !product) return null;
      const gets = referredPrice(row, provider);
      const referralOptions = props.storeCatalog.filter(
        (other) =>
          other.provider === provider &&
          other.id !== product.id &&
          other.billingPeriod === product.billingPeriod &&
          (other.active || other.id === row.referralProductId),
      );
      const choose = (next: ReferredPrice) => {
        const needsProduct = next === "cheaper" || (next === "offer" && provider === "app_store");
        patch(key, {
          createOffer: next === "offer",
          referralProductId: needsProduct
            ? (likelyReferral(product, referralOptions, next)?.id ?? null)
            : null,
        });
      };
      const noOther = referralOptions.length === 0;
      return (
        <div className="ml-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 border-l pl-3 text-xs text-muted-foreground">
          <label className="contents">
            <span>{t("referredCustomers")}</span>
            <select
              className={cn(nativeSelectClass, "h-8 w-full min-w-0 text-xs")}
              value={gets}
              onChange={(event) => {
                const next = REFERRED_PRICES.find((option) => option === event.target.value);
                if (next) choose(next);
              }}
            >
              <option value="regular">{t("referredPrice.regular")}</option>
              <option value="offer" disabled={provider === "app_store" && noOther}>
                {provider === "app_store"
                  ? t("referredPrice.offerAppStore")
                  : t("referredPrice.offerGooglePlay")}
              </option>
              <option value="cheaper" disabled={noOther}>
                {t("referredPrice.cheaper")}
              </option>
            </select>
          </label>
          {row.referralProductId ? (
            <label className="contents">
              <span>{t("referralProduct")}</span>
              <select
                className={cn(nativeSelectClass, "h-8 w-full min-w-0 text-xs")}
                value={row.referralProductId}
                onChange={(event) => patch(key, { referralProductId: event.target.value })}
              >
                {referralOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {storeOption(option).label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      );
    };
    return (
      <PickerRow
        label={provider === "app_store" ? t("storeAppStore") : t("storeGooglePlay")}
        chosen={chosen.map(storeOption)}
        available={products.filter((row) => !selected.has(row.id)).map(storeOption)}
        onAdd={(key) => props.onSelection([...props.selection, newSelection(key)])}
        onRemove={(key) => props.onSelection(props.selection.filter((item) => item.id !== key))}
        onReplace={(from, to) =>
          props.onSelection(
            props.selection.map((item) => (item.id === from ? newSelection(to) : item)),
          )
        }
        extra={extra}
      />
    );
  };

  const anyGets = (provider: StoreProvider, gets: ReferredPrice) =>
    props.selection.some(
      (row) =>
        props.storeCatalog.find((item) => item.id === row.id)?.provider === provider &&
        referredPrice(row, provider) === gets,
    );

  return (
    <fieldset className="grid gap-3">
      <legend className="mb-1 text-sm font-medium">{t("products")}</legend>
      <p className="text-xs text-muted-foreground">{t("productsHint")}</p>
      {props.webLocked ? (
        <p className="text-xs text-muted-foreground">{t("productsLocked")}</p>
      ) : null}
      {periods.map((period) => {
        const web = [...(webByPeriod.get(period) ?? new Map<string, PickOption[]>())];
        return (
          <section key={period} className="grid gap-3 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="text-sm font-semibold">
              {period === OTHER_PERIOD ? t("periodOther") : periodLabel(period)}
            </div>
            {web.map(([label, options]) => (
              <PickerRow
                key={label}
                label={label}
                chosen={options.filter((option) => props.eligible.includes(option.key))}
                available={options.filter((option) => !props.eligible.includes(option.key))}
                disabled={props.webLocked}
                onAdd={(key) => props.onEligible([...props.eligible, key])}
                onRemove={(key) => props.onEligible(props.eligible.filter((id) => id !== key))}
                onReplace={(from, to) =>
                  props.onEligible([...props.eligible.filter((id) => id !== from), to])
                }
              />
            ))}
            {storeRow(period, "app_store")}
            {storeRow(period, "google_play")}
          </section>
        );
      })}
      <div className="grid gap-1 text-xs text-muted-foreground">
        {props.webCatalog.length === 0 ? <p>{t("allProducts")}</p> : null}
        {props.eligible.length > 0 ? <p>{t("stripeWholeProduct")}</p> : null}
        {anyGets("app_store", "offer") ? <p>{t("referralProductHint")}</p> : null}
        {anyGets("app_store", "cheaper") || anyGets("google_play", "cheaper") ? (
          <p>{t("cheaperProductHint")}</p>
        ) : null}
        {storeNotes && !props.stores.app_store ? <p>{t("appleNotConnected")}</p> : null}
        {storeNotes && !props.stores.google_play ? <p>{t("googleNotConnected")}</p> : null}
        {props.stores.app_store || props.stores.google_play ? (
          props.storeCatalog.length === 0 ? (
            <p>{t("noStoreProducts")}</p>
          ) : null
        ) : null}
      </div>
      {props.stores.app_store || props.stores.google_play ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={pending}
            onClick={() =>
              void run(async () => {
                const result = await importStoreCatalogFn();
                if (result.errors.length > 0) {
                  throw new Error(
                    result.errors.map((error) => `${error.provider}: ${error.message}`).join("\n"),
                  );
                }
                return result;
              }, t("storeCatalogImported"))
            }
          >
            {t("importStoreCatalog")}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}

/** What the discount comes to on each selected product, before the stores confirm it. */
export function DiscountPreview(props: {
  form: DiscountForm;
  webCatalog: WebCatalogProduct[];
  eligible: string[];
  storeCatalog: StoreCatalogProduct[];
  selection: StoreSelection[];
}) {
  const t = useTranslations("programs");
  const locale = useLocale();
  const lang = locale === "zh" ? "zh" : "en";
  const periodLabel = usePeriodLabel();
  const terms = discountTerms(props.form);
  const factor = 1 - terms.percentOff / 100;
  const byId = new Map(props.storeCatalog.map((row) => [row.id, row]));

  type Row = {
    key: string;
    store: string;
    name: string;
    period: string | null;
    regular: string | null;
    discounted: string | null;
    note: string | null;
  };
  const money = (minor: number | null, currency: string | null, scale = 1) =>
    minor !== null && currency ? formatMoney(Math.round(minor * scale), currency, locale) : null;
  const span = (period: string | null) =>
    period ? describeDiscountForPeriods(terms, lang, [period]) : null;

  const rows: Row[] = [];
  for (const product of props.webCatalog) {
    if (props.eligible.length > 0 && !props.eligible.includes(product.id)) continue;
    for (const item of product.prices.filter((entry) => entry.active)) {
      const period = stripePeriod(item.recurringInterval, item.recurringIntervalCount);
      rows.push({
        key: item.id,
        store: webProviderLabel(product.provider) ?? t("storeWeb"),
        name: product.name,
        period,
        regular: money(item.unitAmount, item.currency),
        discounted: money(item.unitAmount, item.currency, factor),
        note: span(period),
      });
    }
  }
  for (const row of props.selection) {
    const product = byId.get(row.id);
    if (!product) continue;
    const referral = row.referralProductId ? byId.get(row.referralProductId) : undefined;
    if (referral && !row.createOffer) {
      const lower = (referral.referencePriceMinor ?? 0) < (product.referencePriceMinor ?? 0);
      rows.push({
        key: product.id,
        store: product.provider === "app_store" ? t("storeAppStore") : t("storeGooglePlay"),
        name: `${product.name} → ${storeProductId(referral)}`,
        period: product.billingPeriod,
        regular: money(product.referencePriceMinor, product.referenceCurrency),
        discounted: money(referral.referencePriceMinor, referral.referenceCurrency),
        note: lower ? t("previewOwnPrice") : t("previewNotCheaper"),
      });
      continue;
    }
    if (product.provider === "google_play") {
      const plan = googlePlayOfferPlan(terms, product.billingPeriod);
      rows.push({
        key: product.id,
        store: t("storeGooglePlay"),
        name: `${product.name} (${product.basePlanId})`,
        period: product.billingPeriod,
        regular: money(product.referencePriceMinor, product.referenceCurrency),
        discounted:
          row.createOffer && plan.ok
            ? money(product.referencePriceMinor, product.referenceCurrency, factor)
            : null,
        note: !row.createOffer
          ? t("commissionsOnly")
          : plan.ok
            ? span(product.billingPeriod)
            : t(`unsupported.${plan.reason}`),
      });
      continue;
    }
    const plan = appStoreOfferPlan(terms, referral?.billingPeriod ?? product.billingPeriod);
    rows.push({
      key: product.id,
      store: t("storeAppStore"),
      name: referral ? `${product.name} → ${referral.productId}` : product.name,
      period: product.billingPeriod,
      regular: money(
        (referral ?? product).referencePriceMinor,
        (referral ?? product).referenceCurrency,
      ),
      discounted:
        referral && plan.ok
          ? money(referral.referencePriceMinor, referral.referenceCurrency, factor)
          : null,
      note: !referral
        ? t("commissionsOnly")
        : plan.ok
          ? `${span(product.billingPeriod)} · ${t("previewApprox")}`
          : t(`unsupported.${plan.reason}`),
    });
  }

  if (rows.length === 0 || terms.percentOff <= 0) return null;
  return (
    <div className="grid gap-2">
      <div className="text-sm font-medium">{t("preview")}</div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-normal">{t("previewProduct")}</th>
              <th className="py-1 pr-3 font-normal">{t("previewPeriod")}</th>
              <th className="py-1 pr-3 font-normal">{t("previewRegular")}</th>
              <th className="py-1 pr-3 font-normal">{t("previewDiscounted")}</th>
              <th className="py-1 font-normal">{t("previewFor")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t">
                <td className="py-1 pr-3">
                  <span className="text-xs text-muted-foreground">{row.store}</span> {row.name}
                </td>
                <td className="py-1 pr-3">{periodLabel(row.period)}</td>
                <td className="py-1 pr-3">{row.regular ?? "–"}</td>
                <td className="py-1 pr-3 font-medium">{row.discounted ?? "–"}</td>
                <td className="py-1 text-xs text-muted-foreground">{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** What the stores have for a program's products, with a retry. */
export function StoreOfferStatus(props: {
  programId: string;
  offers: StoreOfferView[];
  storeCatalog: StoreCatalogProduct[];
}) {
  const t = useTranslations("programs");
  const { run, pending } = useAction();
  const byId = new Map(props.storeCatalog.map((row) => [row.id, row]));
  const shown = props.offers.filter((offer) => offer.status !== "removed");
  /** The reason in the owner's words; plan reasons share the preview's wording. */
  const offerErrorText = (code: string, provider: "app_store" | "google_play") => {
    if (isUnsupportedKey(code)) return t(`unsupported.${code}`);
    if (code === "permission") return t(`offerError.permission_${provider}`);
    return isOfferErrorKey(code) ? t(`offerError.${code}`) : t("offerError.unknown");
  };
  if (shown.length === 0) return null;
  return (
    <div className="mt-4 grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{t("storeOffers")}</span>
        <Button
          size="sm"
          variant="outline"
          loading={pending}
          onClick={() =>
            void run(() => syncStoreOffersFn({ data: { id: props.programId } }), t("syncQueued"))
          }
        >
          {t("retrySync")}
        </Button>
      </div>
      <ul className="grid gap-2 text-sm">
        {shown.map((offer) => {
          const product = byId.get(offer.storeProductId);
          return (
            <li key={offer.storeProductId} className="grid gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge state={offer.status} />
                <span>
                  {offer.provider === "app_store" ? t("storeAppStore") : t("storeGooglePlay")}
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  {product
                    ? product.basePlanId
                      ? `${product.productId}:${product.basePlanId}`
                      : product.productId
                    : offer.storeProductId}
                  {offer.externalOfferId ? ` → ${offer.externalOfferId}` : ""}
                  {offer.provider === "app_store" && offer.targetProductId
                    ? ` → ${offer.targetProductId}`
                    : ""}
                </span>
              </div>
              {offer.territories !== null ? (
                <span className="text-xs text-muted-foreground">
                  {t("offerTerritories", {
                    count: offer.territories,
                    min: offer.percentOffRange?.[0] ?? 0,
                    max: offer.percentOffRange?.[1] ?? 0,
                  })}
                </span>
              ) : null}
              {offer.otherOffer.length > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {t("offerOtherOffer", { count: offer.otherOffer.length })}
                </span>
              ) : null}
              {offer.noLowerPrice.length > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {t("offerNoLowerPrice", { count: offer.noLowerPrice.length })}
                </span>
              ) : null}
              {offer.priceMismatch.length > 0 ? (
                <span className="text-xs text-destructive">
                  {t("offerPriceMismatch", { count: offer.priceMismatch.length })}
                </span>
              ) : null}
              {offer.errorCode ? (
                <span className="text-xs">{offerErrorText(offer.errorCode, offer.provider)}</span>
              ) : null}
              {offer.status === "failed" && offer.message ? (
                <span className="text-xs text-muted-foreground">
                  {t("offerStoreMessage", { message: offer.message })}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
