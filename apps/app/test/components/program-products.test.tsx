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

const product = (id: string, provider: StoreCatalogProduct["provider"]): StoreCatalogProduct => ({
  id,
  provider,
  productId: id,
  basePlanId: provider === "google_play" ? "monthly" : "",
  name: id,
  groupName: null,
  billingPeriod: "P1M",
  referencePriceMinor: 1000,
  referenceCurrency: "usd",
  active: true,
});
const CATALOG = [product("play_pro", "google_play"), product("apple_pro", "app_store")];

function Form(props: { initial: StoreSelection[]; onChange?: (rows: StoreSelection[]) => void }) {
  const [selection, setSelection] = useState(props.initial);
  return (
    <>
      <ProgramProductsField
        webCatalog={[]}
        storeCatalog={CATALOG}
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
        storeCatalog={CATALOG}
        selection={selection}
      />
    </>
  );
}

const offerSwitch = () =>
  screen.queryByRole("checkbox", { name: "Create the discount offer in Google Play" });

describe("the Google Play offer switch", () => {
  it("is on for a picked product, and off leaves it at its regular price", async () => {
    const onChange = vi.fn<(rows: StoreSelection[]) => void>();
    const { user } = renderWithIntl(<Form initial={[]} onChange={onChange} />);
    expect(offerSwitch()).toBeNull();

    await user.selectOptions(screen.getAllByRole("combobox").at(-1)!, "play_pro");
    expect(offerSwitch()).toBeChecked();
    expect(screen.getByRole("cell", { name: "$8.00" })).toBeVisible();

    await user.click(offerSwitch()!);
    expect(onChange).toHaveBeenLastCalledWith([
      { id: "play_pro", referralProductId: null, createOffer: false },
    ]);
    expect(screen.queryByRole("cell", { name: "$8.00" })).toBeNull();
    expect(screen.getByText("No offer created (commissions only)")).toBeVisible();
  });

  it("is not shown for an App Store product, which has its referral product", () => {
    renderWithIntl(
      <Form initial={[{ id: "apple_pro", referralProductId: null, createOffer: true }]} />,
    );
    expect(offerSwitch()).toBeNull();
    expect(screen.getByText("Referral product")).toBeVisible();
  });
});
