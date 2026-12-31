/**
 * Person names accept Unicode letters used by the supported MASAR locales
 * (Arabic, English, and French), combining marks for decomposed accents,
 * single internal spaces, and a single internal hyphen or apostrophe between
 * letters. Digits, code fragments, markup characters, emoji, control
 * characters, and all other symbols are rejected.
 */
export const PERSON_NAME_PATTERN =
  /^[\p{L}\p{M}]+(?:(?: +|[-'’])[\p{L}\p{M}]+)*$/u;

export const PERSON_NAME_CHARACTER_MESSAGE =
  "Full name can contain only letters, spaces, hyphens, and apostrophes";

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
