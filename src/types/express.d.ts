export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  emailVerifiedAt: Date | null;
  createdAt: Date;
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
      validated?: ValidatedRequestData;
    }
  }
}

export {};
