const safeStrings = new Set(['jsonrpc', 'direction', 'method', 'type', 'status', 'sessionUpdate', 'stopReason', 'error']);
const safeValues = /^(2\.0|sent|received|[A-Za-z][A-Za-z0-9_/-]{0,80})$/;

/** All free text is removed; IDs are stable aliases to retain correlation. */
export function sanitize(value: unknown, aliases = new Map<string, string>(), key = ''): unknown {
  if (/^(env|headers|credentials|authorization|password|apiKey|accessToken|refreshToken|secret)$/i.test(key)) return '[redacted]';
  if (typeof value === 'string') {
    if (value === '[redacted]') return value;
    if (safeStrings.has(key) && safeValues.test(value)) return value;
    if (/(^id$|Id$|_id$)/.test(key)) {
      if (!aliases.has(value)) aliases.set(value, `id-${aliases.size + 1}`);
      return aliases.get(value);
    }
    return '[redacted]';
  }
  if (Array.isArray(value)) return value.map((item: unknown) => sanitize(item, aliases, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [
      /^[A-Za-z_][A-Za-z0-9_+.-]{0,100}$/.test(name) ? name : '[redacted-key]', sanitize(item, aliases, name),
    ]));
  }
  return value;
}
