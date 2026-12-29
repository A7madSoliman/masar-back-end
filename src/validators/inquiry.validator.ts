import { z } from "zod";
import { normalizedEmailSchema } from "./auth.validator.js";

export const INQUIRY_TOPICS = ["general", "corporate"] as const;
export const INQUIRY_LOCALES = ["ar", "en", "fr"] as const;

export const MIN_INQUIRY_NAME_LENGTH = 3;
export const MAX_INQUIRY_NAME_LENGTH = 80;
export const MIN_INQUIRY_MESSAGE_LENGTH = 10;
export const MAX_INQUIRY_MESSAGE_LENGTH = 2000;
export const MAX_INQUIRY_PHONE_RAW_LENGTH = 32;

const ALLOWED_PHONE_RAW_CHARS = /^(?:\+|00)?[\d\s().-]+$/;
const CANONICAL_E164_REGEX = /^\+[1-9]\d{7,14}$/;
const COUNTRY_CODE_REGEX = /^\+[1-9]\d{0,3}$/;
// eslint-disable-next-line no-control-regex
const UNSUPPORTED_NAME_CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const UNSUPPORTED_MESSAGE_CONTROL_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/**
 * Converts Arabic-Indic (٠-٩) and Persian/Eastern Arabic-Indic (۰-۹) digits
 * into ASCII digits (0-9).
 */
export function normalizePhoneDigits(value: string): string {
  return value.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (char) => {
    const code = char.charCodeAt(0);
    const base = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - base);
  });
}

export const e164PhoneSchema = z
  .string()
  .transform((value) => normalizePhoneDigits(value).trim())
  .refine(
    (value) => value.length > 0 && value.length <= MAX_INQUIRY_PHONE_RAW_LENGTH,
    "Please enter a valid international phone number",
  )
  .refine(
    (value) => ALLOWED_PHONE_RAW_CHARS.test(value),
    "Please enter a valid international phone number",
  )
  .transform((value) => {
    const compact = value.replace(/[\s().-]/g, "");
    if (compact.startsWith("00")) {
      return `+${compact.slice(2)}`;
    }
    return compact;
  })
  .refine(
    (value) => CANONICAL_E164_REGEX.test(value),
    "Phone number must be a valid E.164 international number (8-15 digits)",
  );

export const inquiryCountryCodeSchema = z
  .string()
  .trim()
  .max(8, "Country code is too long")
  .regex(COUNTRY_CODE_REGEX, "Country code must be in +<digits> format");

export const createInquiryBodySchema = z
  .object({
    topic: z.enum(INQUIRY_TOPICS).default("general"),
    fullName: z
      .string()
      .trim()
      .refine(
        (value) => !UNSUPPORTED_NAME_CONTROL_CHARS.test(value),
        "Full name cannot contain line breaks or control characters",
      )
      .refine(
        (value) => value.length >= MIN_INQUIRY_NAME_LENGTH,
        `Full name must be at least ${MIN_INQUIRY_NAME_LENGTH} characters`,
      )
      .refine(
        (value) => value.length <= MAX_INQUIRY_NAME_LENGTH,
        `Full name must be at most ${MAX_INQUIRY_NAME_LENGTH} characters`,
      ),
    email: normalizedEmailSchema,
    phone: e164PhoneSchema,
    countryCode: inquiryCountryCodeSchema.optional(),
    message: z
      .string()
      .transform((value) => value.replace(/\r\n?/g, "\n").trim())
      .refine(
        (value) => !UNSUPPORTED_MESSAGE_CONTROL_CHARS.test(value),
        "Message contains unsupported control characters",
      )
      .refine(
        (value) => [...value].length >= MIN_INQUIRY_MESSAGE_LENGTH,
        `Message must be at least ${MIN_INQUIRY_MESSAGE_LENGTH} characters`,
      )
      .refine(
        (value) => [...value].length <= MAX_INQUIRY_MESSAGE_LENGTH,
        `Message must be at most ${MAX_INQUIRY_MESSAGE_LENGTH} characters`,
      ),
    locale: z.enum(INQUIRY_LOCALES).optional(),
  })
  .strict();

export type CreateInquiryBody = z.infer<typeof createInquiryBodySchema>;
