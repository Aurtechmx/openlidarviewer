/**
 * delimitedText.ts: splitting one line of a delimited text file into fields.
 *
 * Shared by the XYZ point loader and the checkpoint CSV reader so both read
 * quotes, separators and empty fields the same way, and by the CSV writers
 * that put text from a file into a cell.
 */

/** Split a line on single commas (or semicolons), keeping empty fields and honouring double quotes. */
export function splitCsv(line: string, sep: ',' | ';' = ','): string[] {
  if (!line.includes('"')) return line.split(sep).map((f) => f.trim());
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === sep) {
      out.push(field.trim());
      field = '';
    } else {
      field += ch;
    }
  }
  out.push(field.trim());
  return out;
}

/** Split a whitespace-delimited line into its values. */
export function splitWhitespace(line: string): string[] {
  return line.split(/\s+/).filter((t) => t.length > 0);
}

/** Split a line on single tabs, keeping empty fields. Trailing empty fields are dropped. */
export function splitTabs(line: string): string[] {
  const out = line.split('\t').map((f) => f.trim());
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

/**
 * True when a line is a semicolon-separated record or header: two or more
 * semicolons, no comma, and a first field that is one value or a name. A
 * whitespace record whose last column holds semicolons (`1 2 3 a;b;c`) is not.
 */
export function semicolonSeparated(line: string): boolean {
  if (line.includes(',') || line.startsWith(';')) return false;
  const parts = line.split(';');
  if (parts.length < 3) return false;
  const first = parts[0]!.trim();
  return !/\s/.test(first) || !/^[-+.\d]/.test(first);
}

/** A column name without the quotes around it. */
export function unquote(raw: string): string {
  const s = raw.trim();
  const q = /^(["'])(.*)\1$/.exec(s);
  return q ? q[2]!.trim() : s;
}

/**
 * A TEXT cell for a written CSV file: quoted per RFC 4180, with a spreadsheet
 * formula neutralised. A cell beginning `= + - @`, a tab or a CR is run as a
 * formula by Excel and Sheets, so it gets a literal `'` prefix and is quoted.
 * Numbers are written without this function, so `-1.5` stays a plain number.
 */
export function csvTextCell(v: string): string {
  const neutralise = /^[=+\-@\t\r]/.test(v);
  const cell = neutralise ? `'${v}` : v;
  return neutralise || /[",\n\r]/.test(cell) ? `"${cell.replaceAll(/"/g, '""')}"` : cell;
}
