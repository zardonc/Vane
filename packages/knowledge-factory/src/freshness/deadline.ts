/** ADR-0002: date-only means UTC midnight; timestamps require an explicit RFC3339 offset. */
export function deadline(value: unknown): { expires: number | null; invalid: boolean } {
  if (value === undefined || value === null || value === '') return { expires: null, invalid: false };
  if (typeof value !== 'string') return { expires: null, invalid: true };
  const match = /^(\d{4}-\d{2}-\d{2})(?:[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|[+-]\d{2}:\d{2}))?$/.exec(value);
  if (!match) return { expires: null, invalid: true };
  const midnight = Date.parse(`${match[1]}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== match[1]
    || (match[2] !== undefined && (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59))) {
    return { expires: null, invalid: true };
  }
  const expires = Date.parse(match[2] === undefined ? `${match[1]}T00:00:00Z` : value);
  return Number.isFinite(expires) ? { expires, invalid: false } : { expires: null, invalid: true };
}
