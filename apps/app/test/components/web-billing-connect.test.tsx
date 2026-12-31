import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebBillingConnect } from "~/components/web-billing-connect";
import type { WithPlatforms } from "~/server/billing/connector";
import type { WebBillingView } from "~/server/billing/web/view";
import { renderWithIntl } from "./render";

type AsyncMock = (...args: unknown[]) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  savePaddle: vi.fn<AsyncMock>(),
  testPaddle: vi.fn<AsyncMock>(),
  importPaddle: vi.fn<AsyncMock>(),
  saveWaffo: vi.fn<AsyncMock>(),
  disconnect: vi.fn<AsyncMock>(),
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock("~/server/fns/providers", () => ({
  disconnectBillingProviderFn: mocks.disconnect,
}));
vi.mock("~/server/billing/providers/paddle/fns", () => ({
  savePaddleConfigFn: mocks.savePaddle,
  testPaddleConnectionFn: mocks.testPaddle,
  importPaddleCatalogFn: mocks.importPaddle,
}));
vi.mock("~/server/billing/providers/polar/fns", () => ({
  savePolarConfigFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  testPolarConnectionFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  importPolarCatalogFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("~/server/billing/providers/creem/fns", () => ({
  saveCreemConfigFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  testCreemConnectionFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  importCreemCatalogFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("~/server/billing/providers/dodo/fns", () => ({
  saveDodoConfigFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  testDodoConnectionFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  importDodoCatalogFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("~/server/billing/providers/waffo/fns", () => ({
  saveWaffoConfigFn: mocks.saveWaffo,
  testWaffoConnectionFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  importWaffoCatalogFn: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

const BASE_CONFIG: WithPlatforms<WebBillingView> = {
  connected: false,
  verified: false,
  mode: "sandbox",
  source: "database",
  apiKeyConfigured: true,
  webhookSecretConfigured: false,
  webhookUrl: "https://rewards.example.com/api/webhooks/billing/paddle",
  webhookEndpointManaged: false,
  requiredEvents: ["transaction.completed"],
  catalog: [{ id: "pdl_prod_1", name: "Paddle Pro", active: true, prices: [] }],
  lastEventAt: null,
  platforms: ["web"],
};

describe("WebBillingConnect", () => {
  beforeEach(() => {
    mocks.savePaddle.mockReset();
    mocks.testPaddle.mockReset();
    mocks.importPaddle.mockReset();
    mocks.disconnect.mockReset();
  });

  it("saves the API key and manual signing secret, and calls test/import", async () => {
    mocks.savePaddle.mockResolvedValue({ ok: true });
    mocks.testPaddle.mockResolvedValue({ ok: true });
    mocks.importPaddle.mockResolvedValue({ products: 1, prices: 1 });
    const { user } = renderWithIntl(
      <WebBillingConnect provider="paddle" config={BASE_CONFIG} canEdit />,
    );

    expect(screen.getByText("Paddle Pro")).toBeVisible();
    expect(
      screen.getByText("https://rewards.example.com/api/webhooks/billing/paddle"),
    ).toBeVisible();
    const saveButton = screen.getByRole("button", { name: "Save" });
    // The key says which environment it belongs to: there is nothing to choose.
    expect(screen.queryByLabelText("Environment")).toBeNull();
    expect(screen.getByText("Sandbox")).toBeVisible();

    await user.type(screen.getByLabelText(/Paddle API key/), "pdl_live_key");
    await user.type(screen.getByLabelText("Paddle webhook signing secret"), "pdl_secret");
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);
    expect(mocks.savePaddle).toHaveBeenCalledWith({
      data: { apiKey: "pdl_live_key", webhookSecret: "pdl_secret" },
    });

    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(mocks.testPaddle).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Import products" }));
    expect(mocks.importPaddle).toHaveBeenCalledTimes(1);
  });

  it("needs a key the first time, and keeps the saved one afterwards", async () => {
    mocks.savePaddle.mockResolvedValue({ ok: true });
    const first = renderWithIntl(
      <WebBillingConnect
        provider="paddle"
        config={{ ...BASE_CONFIG, source: "none", apiKeyConfigured: false }}
        canEdit
      />,
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.queryByText("Sandbox")).toBeNull();
    first.unmount();

    // Paddle shows a key once: adding the signing secret later must not ask for it again.
    const { user } = renderWithIntl(
      <WebBillingConnect provider="paddle" config={BASE_CONFIG} canEdit />,
    );
    await user.type(screen.getByLabelText("Paddle webhook signing secret"), "pdl_secret");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.savePaddle).toHaveBeenCalledWith({
      data: { apiKey: "", webhookSecret: "pdl_secret" },
    });
  });

  it("renders recent events and disables edits when managed by the environment", () => {
    renderWithIntl(
      <WebBillingConnect
        provider="paddle"
        config={{
          ...BASE_CONFIG,
          connected: true,
          verified: true,
          source: "environment",
          apiKeyConfigured: true,
          webhookSecretConfigured: true,
          webhookEndpointManaged: true,
        }}
        events={[
          {
            id: "paddle:evt_1",
            provider: "paddle",
            eventType: "transaction.completed",
            environment: "Sandbox",
            transactionId: "txn_1",
            status: "processed",
            result: "earned",
            reason: null,
            error: null,
            receivedAt: new Date("2026-06-10T08:00:00.000Z"),
          },
        ]}
        canEdit
      />,
    );
    expect(screen.getByText(/Managed by Paddle environment variables/)).toBeVisible();
    expect(screen.getByText(/transaction.completed \(Sandbox\)/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    // Managed endpoints show no manual signing-secret field.
    expect(screen.queryByLabelText("Paddle webhook signing secret")).toBeNull();
  });

  it("says where the signing secret goes when the key comes from the environment", () => {
    renderWithIntl(
      <WebBillingConnect
        provider="polar"
        config={{ ...BASE_CONFIG, source: "environment", webhookSecretConfigured: false }}
        canEdit
      />,
    );
    expect(screen.getByText(/set its signing secret as POLAR_WEBHOOK_SECRET/)).toBeVisible();
    // Nothing can be saved here, so nothing asks for it.
    expect(screen.queryByText(/Leave this empty to keep it/)).toBeNull();
    expect(screen.queryByText("I created the webhook myself")).toBeNull();
  });

  it("asks Waffo Pancake's merchant and store instead of a signing secret", async () => {
    mocks.saveWaffo.mockResolvedValue({ ok: true });
    const { user } = renderWithIntl(
      <WebBillingConnect
        provider="waffo"
        config={{ ...BASE_CONFIG, account: { merchantId: null, storeId: "STO_saved" } }}
        canEdit
      />,
    );
    expect(screen.queryByText("Use your own webhook endpoint")).toBeNull();
    expect(screen.queryByLabelText(/signing secret/)).toBeNull();
    const saveButton = screen.getByRole("button", { name: "Save" });
    await user.type(screen.getByLabelText(/private key/i), "MIIE");
    expect(saveButton).toBeDisabled();
    await user.type(screen.getByLabelText(/Merchant ID/), "MER_1");
    await user.selectOptions(screen.getByLabelText("Environment"), "live");
    expect(screen.getByLabelText(/Store ID/)).toHaveValue("STO_saved");
    await user.click(saveButton);
    expect(mocks.saveWaffo).toHaveBeenCalledWith({
      data: { apiKey: "MIIE", merchantId: "MER_1", storeId: "STO_saved", mode: "live" },
    });
  });

  it("is read-only for someone who may not edit", () => {
    renderWithIntl(<WebBillingConnect provider="paddle" config={BASE_CONFIG} canEdit={false} />);
    expect(screen.getByText("Only instance owners can change the connection.")).toBeVisible();
    expect(screen.getByLabelText(/Paddle API key/)).toBeDisabled();
  });
});
