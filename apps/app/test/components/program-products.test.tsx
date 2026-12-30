import { screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  DiscountPreview,
  ProgramProductsField,
  type StoreCatalogProduct,
  type StoreSelection,
} from "~/components/program-products";
import { renderWithIntl } from "./render";

type AsyncMock = (...args: unknown[]) => Promise<unknown>;

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock("~/server/fns/admin", () => ({
  importStoreCatalogFn: vi.fn<AsyncMock>(),
  syncStoreOffersFn: vi.fn<AsyncMock>(),
}));

const product = (
  id: string,
  provider: StoreCatalogProduct["provider"],
  referencePriceMinor = 1000,
): StoreCatalogProduct => ({
  id,
  provider,
  productId: id,
  basePlanId: provider === "google_play" ? "monthly" : "",
  name: id,
  groupName: null,
  billingPeriod: "P1M",
  referencePriceMinor,
  referenceCurrency: "usd",
  active: true,
});
const CATALOG = [product("play_pro", "google_play"), product("apple_pro", "app_store")];
/** The same, with a product at the same price and a cheaper one next to each. */
const WITH_CHEAPER = CATALOG.flatMap((row) => [
  row,
  product(`${row.id}.b`, row.provider),
  product(`${row.id}.partner`, row.provider, 750),
]);

function Form(props: {
  initial: StoreSelection[];
  onChange?: (rows: StoreSelection[]) => void;
  cheaper?: boolean;
}) {
  const catalog = props.cheaper ? WITH_CHEAPER : CATALOG;
  const [selection, setSelection] = useState(props.initial);
  return (
    <>
      <ProgramProductsField
        webCatalog={[]}
        storeCatalog={catalog}
        stores={{ app_store: true, google_play: true }}
        eligible={[]}
        onEligible={() => {}}
        webLocked={false}
        selection={selection}
        onSelection={(rows) => {
          setSelection(rows);
          props.onChange?.(rows);
        }}
      />
      <DiscountPreview
        form={{ enabled: true, percent: "20", months: "12" }}
        webCatalog={[]}
        eligible={[]}
        storeCatalog={catalog}
        selection={selection}
      />
    </>
  );
}

const choice = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "Referred customers" });
const GOOGLE_OFFER = "Get an offer we create on this product";
const APPLE_OFFER = "Buy a product at the same price, with an offer we create";
const CHEAPER = "Buy a product that already costs less";

describe("what referred customers get on a store product", () => {
  it("is an offer on a picked Google Play product, and can be the regular price", async () => {
    const onChange = vi.fn<(rows: StoreSelection[]) => void>();
    const { user } = renderWithIntl(<Form initial={[]} onChange={onChange} />);

    await user.selectOptions(screen.getAllByRole("combobox").at(-1)!, "play_pro");
    expect(choice().selectedOptions[0]).toHaveTextContent(GOOGLE_OFFER);
    expect(screen.getByRole("cell", { name: "$8.00" })).toBeVisible();

    await user.selectOptions(choice(), "Pay the regular price (commissions only)");
    expect(onChange).toHaveBeenLastCalledWith([
      { id: "play_pro", referralProductId: null, createOffer: false },
    ]);
    expect(screen.queryByRole("cell", { name: "$8.00" })).toBeNull();
    expect(screen.getByText("No discount (commissions only)")).toBeVisible();
  });

  it.each(["play_pro", "apple_pro"])("can be a cheaper product in either store: %s", async (id) => {
    const onChange = vi.fn<(rows: StoreSelection[]) => void>();
    const { user } = renderWithIntl(
      <Form
        initial={[{ id, referralProductId: null, createOffer: false }]}
        onChange={onChange}
        cheaper
      />,
    );
    await user.selectOptions(choice(), CHEAPER);
    expect(onChange).toHaveBeenLastCalledWith([
      { id, referralProductId: `${id}.partner`, createOffer: false },
    ]);
    // Its own price, not the program's percentage off it.
    expect(screen.getByRole("cell", { name: "$7.50" })).toBeVisible();

    await user.selectOptions(screen.getByRole("combobox", { name: "Referral product" }), `${id}.b`);
    expect(screen.getByText("This product does not cost less")).toBeVisible();
  });

  it("gives an App Store offer on a separate product at the same price", async () => {
    const onChange = vi.fn<(rows: StoreSelection[]) => void>();
    const { user } = renderWithIntl(
      <Form
        initial={[{ id: "apple_pro", referralProductId: null, createOffer: true }]}
        onChange={onChange}
        cheaper
      />,
    );
    await user.selectOptions(choice(), APPLE_OFFER);
    expect(onChange).toHaveBeenLastCalledWith([
      { id: "apple_pro", referralProductId: "apple_pro.b", createOffer: true },
    ]);
    expect(screen.getByRole("cell", { name: "$8.00" })).toBeVisible();
  });

  it("offers no other product where the store has none", () => {
    renderWithIntl(
      <Form initial={[{ id: "apple_pro", referralProductId: null, createOffer: true }]} />,
    );
    expect(screen.getByRole("option", { name: CHEAPER })).toBeDisabled();
    expect(screen.getByRole("option", { name: APPLE_OFFER })).toBeDisabled();
  });
});
