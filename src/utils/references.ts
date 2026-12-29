import crypto from "node:crypto";

export const MAX_REFERENCE_SEQUENCE = 9999;

const TRIP_REFERENCE_REGEX = /^MSR-(\d{8})-(\d{4})$/;
const RECEIPT_REFERENCE_REGEX = /^RCP-(\d{6})-(\d{4})$/;
const INQUIRY_REFERENCE_REGEX = /^INQ-(\d{8})-(\d{4})$/;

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

export function tripReferenceCounterScope(date: Date): string {
  return `trip:${formatUtcDateStamp(date)}`;
}

export function receiptReferenceCounterScope(date: Date): string {
  return `receipt:${formatUtcMonthStamp(date)}`;
}

export function inquiryReferenceCounterScope(date: Date): string {
  return `inquiry:${formatUtcDateStamp(date)}`;
}

export function formatTripReference(date: Date, sequence: number): string {
  if (
    !Number.isInteger(sequence) ||
    sequence < 1 ||
    sequence > MAX_REFERENCE_SEQUENCE
  ) {
    throw new RangeError(
      `Trip reference sequence must be an integer between 1 and ${MAX_REFERENCE_SEQUENCE}`,
    );
  }
  return `MSR-${formatUtcDateStamp(date)}-${sequence.toString().padStart(4, "0")}`;
}

export function formatReceiptReference(date: Date, sequence: number): string {
  if (
    !Number.isInteger(sequence) ||
    sequence < 1 ||
    sequence > MAX_REFERENCE_SEQUENCE
  ) {
    throw new RangeError(
      `Receipt reference sequence must be an integer between 1 and ${MAX_REFERENCE_SEQUENCE}`,
    );
  }
  return `RCP-${formatUtcMonthStamp(date)}-${sequence.toString().padStart(4, "0")}`;
}

export function formatInquiryReference(date: Date, sequence: number): string {
  if (
    !Number.isInteger(sequence) ||
    sequence < 1 ||
    sequence > MAX_REFERENCE_SEQUENCE
  ) {
    throw new RangeError(
      `Inquiry reference sequence must be an integer between 1 and ${MAX_REFERENCE_SEQUENCE}`,
    );
  }
  return `INQ-${formatUtcDateStamp(date)}-${sequence.toString().padStart(4, "0")}`;
}

export interface ParsedReferenceSequence {
  scope: string;
  value: number;
}

export function parseTripReferenceSequence(
  reference: string,
): ParsedReferenceSequence | null {
  const match = TRIP_REFERENCE_REGEX.exec(reference);
  if (!match) {
    return null;
  }
  const dateStamp = match[1];
  const sequenceText = match[2];
  if (!dateStamp || !sequenceText) {
    return null;
  }
  return {
    scope: `trip:${dateStamp}`,
    value: Number.parseInt(sequenceText, 10),
  };
}

export function parseReceiptReferenceSequence(
  receiptReference: string,
): ParsedReferenceSequence | null {
  const match = RECEIPT_REFERENCE_REGEX.exec(receiptReference);
  if (!match) {
    return null;
  }
  const monthStamp = match[1];
  const sequenceText = match[2];
  if (!monthStamp || !sequenceText) {
    return null;
  }
  return {
    scope: `receipt:${monthStamp}`,
    value: Number.parseInt(sequenceText, 10),
  };
}

export function parseInquiryReferenceSequence(
  reference: string,
): ParsedReferenceSequence | null {
  const match = INQUIRY_REFERENCE_REGEX.exec(reference);
  if (!match) {
    return null;
  }
  const dateStamp = match[1];
  const sequenceText = match[2];
  if (!dateStamp || !sequenceText) {
    return null;
  }
  return {
    scope: `inquiry:${dateStamp}`,
    value: Number.parseInt(sequenceText, 10),
  };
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
