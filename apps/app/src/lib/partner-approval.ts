// What happens when someone applies to a program: one choice for the owner, two columns in
// `settings` (a proof only matters while someone reviews it).
export const PARTNER_APPROVALS = ["auto", "review", "review_with_proof"] as const;
export type PartnerApproval = (typeof PARTNER_APPROVALS)[number];

type ApprovalSettings = { autoApprovePartners: boolean; requirePartnerProof: boolean };

export function partnerApproval(settings: ApprovalSettings | null | undefined): PartnerApproval {
  if (settings?.autoApprovePartners) return "auto";
  return settings?.requirePartnerProof ? "review_with_proof" : "review";
}

export const approvalSettings = (approval: PartnerApproval): ApprovalSettings => ({
  autoApprovePartners: approval === "auto",
  requirePartnerProof: approval === "review_with_proof",
});
