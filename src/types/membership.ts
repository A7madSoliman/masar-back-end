import type { CorporateRole } from "../generated/prisma/enums.js";

export interface ActiveOrganizationMembershipDto {
  memberId: string;
  organizationId: string;
  organizationName: string;
  role: CorporateRole;
  status: "active";
  joinedAt: string | null;
}
