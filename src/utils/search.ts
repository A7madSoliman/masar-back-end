export function hasSearchableToken(value: string): boolean {
  return /\p{L}|\p{N}/u.test(value);
}
