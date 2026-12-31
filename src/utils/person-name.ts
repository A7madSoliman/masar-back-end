/**
 * Person names accept Arabic and Latin letters plus combining marks for
 * decomposed accents and Arabic tashkeel, with single internal spaces,
 * hyphens, or apostrophes between letter runs. Digits, code fragments,
 * markup characters, emoji, control characters, non-Arabic/non-Latin
 * scripts, and all other symbols are rejected.
 */
const PERSON_NAME_LETTER_RUN_SOURCE = String.raw`(?:(?=[\p{Script=Arabic}\p{Script=Latin}])[\p{L}]\p{M}*)+`;

export const PERSON_NAME_PATTERN = new RegExp(
  `^${PERSON_NAME_LETTER_RUN_SOURCE}(?:[ \\-'’]${PERSON_NAME_LETTER_RUN_SOURCE})*$`,
  "u",
);

export const PERSON_NAME_CHARACTER_MESSAGE =
  "Full name can contain only letters, spaces, hyphens, and apostrophes";

export const PERSON_NAME_MIN_LENGTH = 3;
export const PERSON_NAME_MAX_LENGTH = 80;

const ARABIC_OR_LATIN_LETTER_PATTERN =
  /^(?=[\p{Script=Arabic}\p{Script=Latin}])[\p{L}]$/u;
const COMBINING_MARK_PATTERN = /^\p{M}$/u;
const ALLOWED_NAME_SEPARATORS = new Set([" ", "-", "'", "’"]);
const FALLBACK_PERSON_NAME = "MASAR User";

/**
 * Normalizes person names to Unicode NFC so decomposed accented letters are
 * stored in one canonical form.
 */
export function normalizePersonName(value: string): string {
  return value.normalize("NFC");
}

export function isValidPersonName(value: string): boolean {
  return PERSON_NAME_PATTERN.test(normalizePersonName(value));
}

function isValidBoundedPersonName(value: string): boolean {
  return (
    value.length >= PERSON_NAME_MIN_LENGTH &&
    value.length <= PERSON_NAME_MAX_LENGTH &&
    isValidPersonName(value)
  );
}

function stripDisallowedNameCharacters(value: string): string {
  let output = "";
  let hasBaseLetter = false;

  for (const char of value) {
    if (ARABIC_OR_LATIN_LETTER_PATTERN.test(char)) {
      output += char;
      hasBaseLetter = true;
    } else if (COMBINING_MARK_PATTERN.test(char)) {
      if (hasBaseLetter) {
        output += char;
      }
    } else if (ALLOWED_NAME_SEPARATORS.has(char)) {
      output += char;
      hasBaseLetter = false;
    }
  }

  return output;
}

function collapseNameSeparators(value: string): string {
  return value
    .replace(/ +/gu, " ")
    .replace(/ *([-'’]) */gu, "$1")
    .replace(/([-'’])[-'’]+/gu, "$1")
    .replace(/^[ \-'’]+|[ \-'’]+$/gu, "");
}

function truncatePersonName(value: string): string {
  if (value.length <= PERSON_NAME_MAX_LENGTH) {
    return value;
  }

  let truncated = "";
  for (const char of value) {
    if (truncated.length + char.length > PERSON_NAME_MAX_LENGTH) {
      break;
    }
    truncated += char;
  }

  return truncated.replace(/[ \-'’]+$/u, "");
}

function sanitizePersonNameCandidate(raw: string): string {
  const normalized = normalizePersonName(raw.trim());
  const filtered = stripDisallowedNameCharacters(normalized);
  const collapsed = collapseNameSeparators(filtered);
  const truncated = truncatePersonName(collapsed);

  return isValidBoundedPersonName(truncated) ? truncated : "";
}

function sanitizeEmailLocalPart(email: string | null | undefined): string {
  if (!email) {
    return "";
  }
  const normalized = email.trim();
  const atIndex = normalized.indexOf("@");
  const localPart = atIndex >= 0 ? normalized.slice(0, atIndex) : normalized;
  return sanitizePersonNameCandidate(localPart);
}

/**
 * Deterministically turns an untrusted third-party display name (such as a
 * Google profile name) into a persisted person name that satisfies the
 * Arabic/Latin person-name policy.
 */
export function sanitizeThirdPartyPersonName(
  rawName: string | null | undefined,
  fallbackEmail?: string | null,
): string {
  const direct = rawName ? sanitizePersonNameCandidate(rawName) : "";
  if (direct) {
    return direct;
  }

  const fromEmail = sanitizeEmailLocalPart(fallbackEmail);
  if (fromEmail) {
    return fromEmail;
  }

  return FALLBACK_PERSON_NAME;
}
