const UNIT_TO_MS: Record<string, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * Parses explicit duration strings like "30s", "15m", "12h", or "7d" into milliseconds.
 * Requiring an explicit unit ensures jsonwebtoken and Express cookie maxAge agree identically.
 */
export function parseDurationToMs(duration: string): number | undefined {
  const trimmed = duration.trim();
  const match = /^(\d+)([smhd])$/i.exec(trimmed);
  if (!match) {
    return undefined;
  }

  const amountText = match[1];
  const unitText = match[2];
  if (!amountText || !unitText) {
    return undefined;
  }

  const amount = Number(amountText);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return undefined;
  }

  const multiplier = UNIT_TO_MS[unitText.toLowerCase()];
  if (!multiplier) {
    return undefined;
  }

  const totalMs = amount * multiplier;
  return Number.isSafeInteger(totalMs) && totalMs > 0 ? totalMs : undefined;
}
