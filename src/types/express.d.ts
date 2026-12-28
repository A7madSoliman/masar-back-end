import type { CorporateRole } from "../generated/prisma/enums.js";

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  emailVerifiedAt: Date | null;
  createdAt: Date;
}

export interface CorporateContext {
  organizationId: string;
  organizationName: string;
  memberId: string;
  role: CorporateRole;
  displayName: string | null;
  invitedEmail: string;
  joinedAt: Date | null;
}

export interface ValidatedRequestData {
  body?: unknown;
  params?: unknown;
  query?: unknown;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      corporate?: CorporateContext;
      validated?: ValidatedRequestData;
    }
  }
}

export {};
