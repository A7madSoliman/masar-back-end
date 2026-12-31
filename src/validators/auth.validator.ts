import { z } from "zod";
import {
  isValidPersonName,
  normalizePersonName,
  PERSON_NAME_CHARACTER_MESSAGE,
  PERSON_NAME_MAX_LENGTH,
  PERSON_NAME_MIN_LENGTH,
} from "../utils/person-name.js";

export const normalizedEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Email address is too long")
  .pipe(z.email("Please enter a valid email address"));

const normalizedPersonNameSchema = z
  .string()
  .trim()
  .transform(normalizePersonName);

export const fullNameSchema = normalizedPersonNameSchema.pipe(
  z
    .string()
    .min(PERSON_NAME_MIN_LENGTH, "Full name must be at least 3 characters")
    .max(PERSON_NAME_MAX_LENGTH, "Full name must be at most 80 characters")
    .refine(isValidPersonName, PERSON_NAME_CHARACTER_MESSAGE),
);

export const phoneSchema = z
  .string()
  .trim()
  .min(8, "Please enter a valid phone number")
  .max(32, "Phone number is too long")
  .refine(
    (value) =>
      /^\+?[0-9 ()-]+$/.test(value) &&
      /^\d{8,15}$/.test(value.replace(/\D/g, "")),
    "Please enter a valid phone number",
  );

export const MAX_BCRYPT_PASSWORD_BYTES = 72;

export function isWithinBcryptByteLimit(value: string): boolean {
  return Buffer.byteLength(value, "utf8") <= MAX_BCRYPT_PASSWORD_BYTES;
}

export const strongPasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password is too long")
  .refine(isWithinBcryptByteLimit, "Password is too long")
  .refine(
    (value) =>
      value.trim().length >= 8 && /[A-Za-z]/.test(value) && /\d/.test(value),
    "Password must be at least 8 characters and include letters and numbers",
  );

export const otpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Verification code must be 6 digits");

export const signupBodySchema = z.object({
  fullName: fullNameSchema,
  email: normalizedEmailSchema,
  phone: phoneSchema.optional(),
  password: strongPasswordSchema,
});

export const loginBodySchema = z.object({
  email: normalizedEmailSchema,
  password: z
    .string()
    .min(1, "Password is required")
    .max(72, "Password is too long")
    .refine(isWithinBcryptByteLimit, "Password is too long"),
  rememberMe: z.boolean().optional(),
});

export const verifyEmailBodySchema = z.object({
  code: otpCodeSchema,
});

export const forgotPasswordBodySchema = z.object({
  email: normalizedEmailSchema,
});

export const resetPasswordBodySchema = z.object({
  email: normalizedEmailSchema,
  code: otpCodeSchema,
  newPassword: strongPasswordSchema,
});

export const googleAuthBodySchema = z.object({
  idToken: z.string().trim().min(1, "Google ID token is required"),
});

export type SignupBody = z.infer<typeof signupBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
export type VerifyEmailBody = z.infer<typeof verifyEmailBodySchema>;
export type ForgotPasswordBody = z.infer<typeof forgotPasswordBodySchema>;
export type ResetPasswordBody = z.infer<typeof resetPasswordBodySchema>;
export type GoogleAuthBody = z.infer<typeof googleAuthBodySchema>;
