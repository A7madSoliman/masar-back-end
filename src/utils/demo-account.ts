import { AppError } from "./app-error.js";

const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Parses a comma-separated list (or iterable) of protected demo email addresses
 * into a normalized, lowercase ReadonlySet.
 */
export function parseProtectedDemoEmails(
  raw: string | Iterable<string> | null | undefined,
): ReadonlySet<string> {
  if (!raw) {
    return new Set<string>();
  }

  const entries = typeof raw === "string" ? raw.split(",") : Array.from(raw);

  const normalized = new Set<string>();
  for (const entry of entries) {
    const email = entry.trim().toLowerCase();
    if (email.length === 0) {
      continue;
    }
    if (email.length > 254 || !SIMPLE_EMAIL_PATTERN.test(email)) {
      throw new Error(
        `PROTECTED_DEMO_EMAILS contains an invalid email address: "${entry.trim()}"`,
      );
    }
    normalized.add(email);
  }

  return normalized;
}

export function isProtectedDemoEmail(
  email: string | null | undefined,
  protectedEmails: ReadonlySet<string>,
): boolean {
  if (!email || protectedEmails.size === 0) {
    return false;
  }
  return protectedEmails.has(email.trim().toLowerCase());
}

export function createDemoAccountRestrictedError(
  message = "This action is disabled for the shared portfolio demo account",
): AppError {
  return new AppError({
    statusCode: 403,
    code: "DEMO_ACCOUNT_RESTRICTED",
    message,
  });
}
