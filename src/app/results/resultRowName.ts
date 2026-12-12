/**
 * resultRowName.ts
 *
 * The name a Results shelf row shows. A stored title often ends with the file
 * it was made on ("Terrain surface, north"). With one scan open that part
 * says nothing the reader does not know, so the row leaves it out; with two or
 * more scans it stays, because it tells the rows apart.
 *
 * Display only: the stored title, the buttons' accessible names, the
 * announcements and every export keep the whole title. Pure.
 */

/** `title` without a trailing ", <file>" when `scanNames` holds exactly that one scan. */
export function shelfRowName(title: string, scanNames: readonly string[]): string {
  if (scanNames.length !== 1) return title;
  const cut = title.lastIndexOf(', ');
  if (cut <= 0) return title;
  const tail = title.slice(cut + 2);
  const scan = scanNames[0]!;
  // A title carries the file name with or without its extension.
  return tail !== '' && (scan === tail || scan.startsWith(`${tail}.`)) ? title.slice(0, cut) : title;
}
