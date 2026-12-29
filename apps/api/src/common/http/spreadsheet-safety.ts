/**
 * Neutralizes spreadsheet formula injection prefixes on untrusted string cells
 * before writing CSV or XLSX exports (matches access-export.builder.ts).
 */
export function sanitizeSpreadsheetText(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}
