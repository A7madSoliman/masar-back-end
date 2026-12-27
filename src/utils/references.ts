import crypto from "node:crypto";

export function formatUtcDateStamp(date: Date): string {
  const year = date.getUTCFullYear().toString().padStart(4, "0");
  const month = (date.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = date.getUTCDate().toString().padStart(2, "0");
  return `${year}${month}${day}`;
}

export function formatUtcMonthStamp(date: Date): string {
  const year = date.getUTCFullYear().toString().padStart(4, "0");
  const month = (date.getUTCMonth() + 1).toString().padStart(2, "0");
  return `${year}${month}`;
}

export function generateTripReference(date: Date): string {
  const suffix = crypto.randomInt(1, 10_000).toString().padStart(4, "0");
  return `MSR-${formatUtcDateStamp(date)}-${suffix}`;
}

export function generateReceiptReference(date: Date): string {
  const suffix = crypto.randomInt(1, 10_000).toString().padStart(4, "0");
  return `RCP-${formatUtcMonthStamp(date)}-${suffix}`;
}

export function createGuestHoldToken(
  holdId: string,
  contactEmail: string,
  secret: string,
): string {
  const normalizedEmail = contactEmail.trim().toLowerCase();
  return crypto
    .createHmac("sha256", secret)
    .update(`guest-hold:${holdId}:${normalizedEmail}`)
    .digest("hex");
}

export function verifyGuestHoldToken(
  token: string,
  holdId: string,
  contactEmail: string,
  secret: string,
): boolean {
  const trimmedToken = token.trim();
  if (trimmedToken.length === 0) {
    return false;
  }

  const expectedHex = createGuestHoldToken(holdId, contactEmail, secret);
  const actualBuffer = Buffer.from(trimmedToken, "utf8");
  const expectedBuffer = Buffer.from(expectedHex, "utf8");

  if (actualBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}
