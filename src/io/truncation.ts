/**
 * truncation.ts: a source file whose body holds fewer point records than its
 * header declares.
 *
 * The loader keeps what is there and records the shortfall on the cloud's
 * metadata. Every surface that reports coverage reads it through here, so the
 * cloud is called partial with one wording everywhere.
 *
 * Pure: no DOM, no I/O.
 */

/**
 * Records present in the file, and the count the header declares.
 *
 * For PTX both counts leave out the no-return and unreadable grid records
 * already read: those hold no point, so `read` is the points read and
 * `declared` is the points the read grids plus the unread cells could hold.
 */
export interface Truncation {
  readonly read: number;
  readonly declared: number;
  /**
   * The file ends inside a block header, or a line where a header should
   * start could not be read, before the block's size was known. `declared`
   * then leaves that block out, so the file is partial even when the counts
   * are equal. Also set when a short block is followed by lines that start
   * like a header and are not one, so the rest of the file was not read.
   */
  readonly headerCut?: boolean;
  /** The file is whole and its header declares too few points: `read` is what it declares, `declared` what the file holds. */
  readonly lowCount?: boolean;
  /** `declared` is the fewest points the file can hold. */
  readonly atLeast?: boolean;
}

/** The truncation a cloud carries, or null for a complete read. */
export function truncationOf(
  cloud: { readonly metadata?: { readonly truncation?: Truncation } | null } | null | undefined,
): Truncation | null {
  const t = cloud?.metadata?.truncation;
  return t && (t.read < t.declared || t.headerCut === true) ? t : null;
}

/** A header cut before its block's size was known leaves no declared total to quote. */
export function truncationCountUnknown(t: Truncation): boolean {
  return t.headerCut === true && t.read >= t.declared;
}

/** "1 points read before an incomplete block header", for a truncation with no declared total. */
export function headerCutText(t: Truncation): string {
  return `${t.read.toLocaleString('en-US')} points read before an incomplete block header`;
}

/** Why a whole-dataset result is not claimed on a truncated file. */
export const TRUNCATED_REASON = 'The file is truncated, so only the points read are available and a whole-dataset result is not claimed.';

/** "Truncated: 4 of 2,601 points read". */
export function truncationText(t: Truncation): string {
  if (truncationCountUnknown(t)) return `Truncated: ${headerCutText(t)}`;
  return `Truncated: ${t.read.toLocaleString('en-US')} of ${t.atLeast ? 'at least ' : ''}${t.declared.toLocaleString('en-US')} points read`;
}

/**
 * One note for several sources: the truncation text of each truncated one,
 * joined. Undefined when none is truncated.
 */
export function combinedTruncationNote(
  truncations: Iterable<Truncation | null | undefined>,
): string | undefined {
  const parts: string[] = [];
  for (const t of truncations) if (t && truncationOf({ metadata: { truncation: t } })) parts.push(truncationText(t));
  return parts.length > 0 ? parts.join('; ') : undefined;
}

/** The truncation text for a cloud, or undefined for a complete read. */
export function truncationNote(
  cloud: Parameters<typeof truncationOf>[0],
): string | undefined {
  const t = truncationOf(cloud);
  return t ? truncationText(t) : undefined;
}

/**
 * The point-basis line for a truncated file: "truncated file (n of N declared
 * points read)", or, when the read points were also sampled for display
 * (`held` below the points read), both counts.
 */
export function truncatedBasisLine(t: Truncation, held: number, sampled: boolean): string {
  const n = (v: number): string => v.toLocaleString('en-US');
  if (truncationCountUnknown(t)) return `Point basis: truncated file (${headerCutText(t)})`;
  const total = `${t.atLeast ? 'at least ' : ''}${n(t.declared)}${t.lowCount ? '' : ' declared'}`;
  if (sampled && held < t.read) {
    return `Point basis: truncated file, display sample (${n(held)} held of ${n(t.read)} read of ${total} points)`;
  }
  return `Point basis: truncated file (${n(t.read)} of ${total} points read)`;
}
