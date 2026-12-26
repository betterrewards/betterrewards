import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DiscountLinks, useDiscountLinks } from "~/components/import-discount-links";
import { DISCOUNT_LINKS_PER_REQUEST } from "~/lib/import-format";
import { renderWithIntl } from "./render";

type Link = { partnerId: string; code: string };
const { linkCodes } = vi.hoisted(() => ({
  linkCodes: vi.fn<(input: { data: { programId: string; links: Link[] } }) => Promise<object[]>>(),
}));
vi.mock("~/server/fns/admin", () => ({ linkDiscountCodesFn: linkCodes }));

const links = Array.from({ length: DISCOUNT_LINKS_PER_REQUEST + 5 }, (_, i) => ({
  partnerId: `ptr_${i}`,
  code: `CODE${i}`,
}));

function Page() {
  const discounts = useDiscountLinks();
  return (
    <>
      <button type="button" onClick={() => void discounts.start("prg_1", links)}>
        {"start"}
      </button>
      {discounts.progress ? (
        <DiscountLinks progress={discounts.progress} onResume={() => void discounts.resume()} />
      ) : null}
    </>
  );
}

describe("linking the discount codes of an import", () => {
  beforeEach(() => {
    linkCodes.mockReset();
    linkCodes.mockImplementation(async ({ data }) =>
      data.links.map((link) => ({
        ...link,
        status: link.code === "CODE3" ? "not_found" : "linked",
      })),
    );
  });

  it("asks in portions and lists the codes it could not link", async () => {
    const { user } = renderWithIntl(<Page />);
    await user.click(screen.getByText("start"));
    expect(await screen.findByText("29 of 30 discount codes linked")).toBeVisible();
    expect(linkCodes.mock.calls.map(([{ data }]) => data.links.length)).toEqual([25, 5]);
    expect(screen.getByText("CODE3")).toBeVisible();
    expect(screen.getByText("no active code with this name in the payment provider")).toBeVisible();
  });

  it("stops when a request fails and goes on from there, asking for nothing twice", async () => {
    linkCodes.mockImplementationOnce(async ({ data }) =>
      data.links.map((link) => ({ ...link, status: "linked" })),
    );
    linkCodes.mockRejectedValueOnce(new Error("rate limited"));
    const { user } = renderWithIntl(<Page />);
    await user.click(screen.getByText("start"));
    expect(await screen.findByText(/5 codes are not linked yet/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByText("30 of 30 discount codes linked")).toBeVisible());
    expect(linkCodes.mock.calls.map(([{ data }]) => data.links[0]?.code)).toEqual([
      "CODE0",
      "CODE25",
      "CODE25",
    ]);
  });
});
