/**
 * spreadsheetCsv.ts: the file form of a CSV meant for people and spreadsheets.
 *
 * Such a CSV is written as UTF-8 with a byte-order mark (EF BB BF), so a
 * spreadsheet reads µ, °, ñ and accented names as written. The mark is added
 * here, when the file is written: CSV builders return text without it, and a
 * UTF-8 reader (`Blob.text()`, a default `TextDecoder`) drops it again.
 *
 * Point lists and CSVs inside packages another tool parses are written
 * without the mark. This module imports nothing, so a small chunk can use it.
 */

/** The byte-order mark; UTF-8 encodes it as EF BB BF. */
export const UTF8_BOM = '﻿';

/** A `text/csv` file of `text`, preceded by the UTF-8 byte-order mark. */
export function spreadsheetCsvBlob(text: string): Blob {
  return new Blob([UTF8_BOM, text], { type: 'text/csv' });
}
