/**
 * Minimal robust CSV parse/serialize (Phase 8 import/export) — handles
 * quoted fields, escaped "" quotes, commas/newlines inside quotes, CRLF
 * and a leading BOM. No external dependency.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      endField();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (src[i + 1] === '\n') i += 1;
      endRow();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      endRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) endRow();
  // Drop fully-empty trailing/blank rows.
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // CSV formula injection (Phase 15): spreadsheet apps execute cells
  // starting with = + - @ (or tab/CR before them). Neutralize string
  // cells only — real numbers (incl. negatives) stay numeric.
  if (typeof value === 'string' && /^[\t\r ]*[=+\-@]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) lines.push(row.map(csvEscape).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** Taka decimal string for a poisha amount ("480.00"). */
export const takaOf = (poisha: number | null | undefined): string =>
  poisha === null || poisha === undefined ? '' : (poisha / 100).toFixed(2);
