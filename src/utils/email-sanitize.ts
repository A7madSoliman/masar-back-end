export const SUPPORTED_EMAIL_LOCALES = ["ar", "en", "fr"] as const;

export type SupportedEmailLocale = (typeof SUPPORTED_EMAIL_LOCALES)[number];

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const BASIC_EMAIL_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const DISPLAY_FROM_REGEX = /^([^<>]+)<([^<>]+)>$/;

/**
 * Escapes HTML special characters so untrusted user text cannot inject markup
 * or attributes into transactional HTML email templates.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

/**
 * Normalizes line breaks, escapes HTML entities, and converts newlines to `<br />`.
 */
export function escapeHtmlMultiline(value: string): string {
  const normalized = value.replace(/\r\n?/g, "\n");
  return escapeHtml(normalized).replace(/\n/g, "<br />");
}

/**
 * Returns true if a string contains CR, LF, or NUL bytes that could inject
 * extra RFC-5322 email headers.
 */
export function hasHeaderControlChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

/**
 * Strips CR/LF/NUL and ASCII control characters from single-line email headers
 * (Subject, display names) as defense-in-depth against header injection.
 */
export function sanitizeEmailHeader(value: string, maxLength = 254): string {
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Validates and normalizes a single addr-spec email address, rejecting CRLF,
 * NUL bytes, whitespace, angle brackets, or malformed addresses.
 */
export function assertSafeEmailAddress(email: string): string {
  if (hasHeaderControlChars(email)) {
    throw new Error("Email address contains invalid control characters");
  }
  const normalized = email.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized.length > 254 ||
    !BASIC_EMAIL_REGEX.test(normalized)
  ) {
    throw new Error("Invalid email address format");
  }
  return normalized;
}

export interface ParsedEmailFrom {
  name?: string;
  address: string;
}

/**
 * Parses either a bare email address or `Display Name <addr@domain>` format.
 * Throws if the sender contains header control characters or invalid addr-spec.
 */
export function parseEmailFrom(raw: string): ParsedEmailFrom {
  if (hasHeaderControlChars(raw)) {
    throw new Error("EMAIL_FROM contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("EMAIL_FROM cannot be empty");
  }

  const displayMatch = DISPLAY_FROM_REGEX.exec(trimmed);
  if (displayMatch) {
    const rawName = displayMatch[1] ?? "";
    const rawAddress = displayMatch[2] ?? "";
    const name = sanitizeEmailHeader(rawName, 120);
    const address = assertSafeEmailAddress(rawAddress);
    return name ? { name, address } : { address };
  }

  return { address: assertSafeEmailAddress(trimmed) };
}

export function isValidEmailFrom(raw: string): boolean {
  try {
    parseEmailFrom(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a supported locale (`ar`, `en`, `fr`) from an explicit value or
 * an HTTP `Accept-Language` header, honoring RFC-9110 q-values and defaulting to `ar`.
 */
export function resolveRequestLocale(
  acceptLanguageHeader: string | undefined,
  explicitLocale?: SupportedEmailLocale,
): SupportedEmailLocale {
  if (explicitLocale && SUPPORTED_EMAIL_LOCALES.includes(explicitLocale)) {
    return explicitLocale;
  }
  if (!acceptLanguageHeader || acceptLanguageHeader.trim().length === 0) {
    return "ar";
  }

  const candidates: Array<{ locale: SupportedEmailLocale; quality: number }> =
    [];
  for (const part of acceptLanguageHeader.split(",")) {
    const [tagPart, ...params] = part.trim().split(";");
    const primarySubtag = tagPart?.trim().toLowerCase().split("-")[0] ?? "";
    if (
      primarySubtag !== "ar" &&
      primarySubtag !== "en" &&
      primarySubtag !== "fr"
    ) {
      continue;
    }

    let quality = 1;
    for (const param of params) {
      const [key, val] = param.trim().split("=");
      if (key?.trim().toLowerCase() === "q" && val !== undefined) {
        const parsed = Number.parseFloat(val.trim());
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
          quality = parsed;
        } else {
          quality = 0;
        }
      }
    }

    if (quality > 0) {
      candidates.push({ locale: primarySubtag, quality });
    }
  }

  if (candidates.length === 0) {
    return "ar";
  }

  candidates.sort((a, b) => b.quality - a.quality);
  return candidates[0]?.locale ?? "ar";
}

/**
 * Builds the corporate invitation acceptance link aligned with the frontend route
 * `${FRONTEND_ORIGIN}/${locale}/dashboard/accept-invite?token=${rawToken}`.
 */
export function buildCorporateInviteUrl(
  frontendOrigin: string,
  locale: SupportedEmailLocale,
  rawToken: string,
): string {
  const base = new URL(frontendOrigin);
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new Error("FRONTEND_ORIGIN must use http or https");
  }
  const url = new URL(`/${locale}/dashboard/accept-invite`, base.origin);
  url.searchParams.set("token", rawToken);
  return url.toString();
}
