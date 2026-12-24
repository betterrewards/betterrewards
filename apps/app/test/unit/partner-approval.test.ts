import { describe, expect, it } from "vitest";
import { approvalSettings, PARTNER_APPROVALS, partnerApproval } from "~/lib/partner-approval";

describe("what happens when someone applies", () => {
  it.each(PARTNER_APPROVALS)("%s is stored and read back as itself", (approval) => {
    expect(partnerApproval(approvalSettings(approval))).toBe(approval);
  });

  it("is a review until chosen, and automatic whatever an older setting says of proof", () => {
    expect(partnerApproval(null)).toBe("review");
    expect(partnerApproval({ autoApprovePartners: true, requirePartnerProof: true })).toBe("auto");
  });
});
