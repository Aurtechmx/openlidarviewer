/**
 * olvSelection.ts: the counts a point-list CSV states about which part of its
 * source it holds, and the same facts read back when OLV reopens that CSV.
 *
 * Four counts, each with one meaning:
 * - `source_points`: the points the original source declared. Empty when the
 *   source declared no count; it is never estimated.
 * - `read_points`: the records read from the source (fewer than declared for
 *   a truncated file; the resident records for a streamed source).
 * - `sample_points`: the points held in memory that the export was taken
 *   from (a display sample, a voxel reduction or the full read).
 * - `kept_points`: the rows written to this file.
 * `point_kind` says whether a row is a source record (`source-records`) or a
 * voxel centroid averaged over several records (`voxel-centroids`); empty
 * when not known.
 *
 * Reopening an OLV CSV with these columns keeps them on the cloud's metadata
 * as {@link InheritedSelection}. The reopened file is then the current basis,
 * and later exports state the earlier selection next to it.
 *
 * Pure: no DOM, no I/O.
 */
import { truncationCountUnknown, truncationOf, type Truncation } from './truncation';

/** The CSV columns, in the order they are written; `selection` is last. */
export const SELECTION_COLUMNS = ['source_points', 'read_points', 'sample_points', 'kept_points', 'point_kind', 'selection'] as const;

/** Whether a row is a source record or a voxel centroid. */
export type PointKind = 'source-records' | 'voxel-centroids';

/** Selection facts read from a reopened OLV export (CSV, XYZ, ASC or LAS). Null counts were not stated. */
export interface InheritedSelection {
  readonly sourcePoints: number | null;
  readonly readPoints: number | null;
  readonly samplePoints: number | null;
  /** Rows the reopened file held when it was written. */
  readonly keptPoints: number | null;
  readonly pointKind: PointKind | null;
  /** The `selection` text, as written. */
  readonly selection: string;
  /**
   * The rows came from different selections (CSV rows appended from several
   * exports). The counts are then unknown: two selections may overlap or
   * describe the same survey, so their counts are never added.
   */
  readonly mixed?: boolean;
}

/** The `selection` text of rows that came from different selections. */
export const MIXED_SELECTION = 'mixed: rows came from different selections; source count unknown';

/** The cloud fields the counts are read from. */
export interface SelectionCountsCloud {
  readonly pointCount: number;
  readonly declaredPointCount?: number;
  readonly sourceDeclaredPointCount?: number;
  readonly decodedPointCount?: number;
  readonly pointReduction?: string;
  readonly loadStride?: number;
  readonly metadata?: { readonly truncation?: Truncation; readonly inheritedSelection?: InheritedSelection } | null;
  /**
   * Counts stated directly, for a basis that is not a loaded cloud: a
   * clip-box read of a streamed source holds only the records inside the box,
   * with the source's declared count beside them and no count of records read.
   */
  readonly statedCounts?: { readonly sourcePoints: number | null; readonly readPoints: number | null };
}

/** The counts of one export; null where not known. */
export interface SelectionCounts {
  readonly sourcePoints: number | null;
  readonly readPoints: number | null;
  readonly samplePoints: number | null;
  readonly keptPoints: number;
  readonly pointKind: PointKind | null;
}

const known = (v: number | undefined | null): number | null => (v !== undefined && v !== null && Number.isFinite(v) && v >= 0 ? v : null);

/** The earlier selection a reopened OLV CSV carried, or null. */
export function inheritedSelectionOf(c: SelectionCountsCloud): InheritedSelection | null {
  return c.metadata?.inheritedSelection ?? null;
}

/**
 * The counts for an export of `written` rows taken from `basis`. A basis with
 * an inherited selection reports the original source's counts from it.
 */
export function selectionCounts(basis: SelectionCountsCloud, written: number): SelectionCounts {
  const kind: PointKind = basis.pointReduction === 'voxel-centroids' ? 'voxel-centroids' : 'source-records';
  const h = inheritedSelectionOf(basis);
  if (h) {
    return {
      sourcePoints: h.sourcePoints,
      readPoints: h.readPoints,
      samplePoints: h.samplePoints,
      keptPoints: written,
      // Centroids stay centroids; records reduced now become centroids.
      pointKind: h.pointKind === 'voxel-centroids' || kind === 'voxel-centroids' ? 'voxel-centroids' : h.pointKind,
    };
  }
  if (basis.statedCounts) {
    const { sourcePoints, readPoints } = basis.statedCounts;
    return { sourcePoints: known(sourcePoints), readPoints: known(readPoints), samplePoints: basis.pointCount, keptPoints: written, pointKind: kind };
  }
  const t = truncationOf(basis);
  const declared = known(basis.sourceDeclaredPointCount) ?? known(basis.declaredPointCount)
    ?? (t && !truncationCountUnknown(t) ? t.declared : null);
  const read = t ? t.read : known(basis.decodedPointCount) ?? basis.pointCount;
  return { sourcePoints: declared, readPoints: read, samplePoints: basis.pointCount, keptPoints: written, pointKind: kind };
}

/** The CSV values for {@link SELECTION_COLUMNS} before `selection`; an unknown count is an empty field. */
export function selectionCountFields(c: SelectionCounts): string[] {
  const f = (v: number | null): string => (v === null ? '' : String(v));
  return [f(c.sourcePoints), f(c.readPoints), f(c.samplePoints), String(c.keptPoints), c.pointKind ?? ''];
}

/**
 * Disclosure line for a cloud that holds fewer points than its file declared.
 *
 * The dropped-channel rule exists because a silent drop looks identical to
 * "the source never had it". Dropped POINTS are the same failure one level up:
 * a display-sample cap or a load stride leaves the viewer holding a fraction
 * of the file, and the export then looks exactly like a complete export of a
 * smaller scan. Nothing in the file contradicts that reading, so the reader
 * has no way to discover it.
 *
 * Only a declared count can establish the full size, so a cloud that declares
 * nothing stays silent rather than guessing. A cloud holding at least what it
 * declared is not a subset: a merge or a densify legitimately lands there, and
 * calling it one would be its own false statement.
 */
export function subsetLine(cloud: SelectionCountsCloud): string | null {
  // Streaming resident snapshot: the source's declared total rides its own
  // field (the snapshot itself is internally consistent; see
  // residentSnapshot.ts), and the cause is streaming, not a load stride.
  const src = cloud.sourceDeclaredPointCount;
  if (src !== undefined && Number.isFinite(src) && cloud.pointCount < src) {
    return (
      `SUBSET: ${cloud.pointCount.toLocaleString('en-US')} of ` +
      `${src.toLocaleString('en-US')} points the source declared - streamed ` +
      `resident set at display resolution, not the whole scan`
    );
  }
  const declared = cloud.declaredPointCount;
  if (declared === undefined || !Number.isFinite(declared)) return null;
  const held = cloud.pointCount;
  if (held >= declared) return null;
  const pct = (held / declared) * 100;
  // Two significant-ish digits: "12.3 %" for a typical cap, "0.4 %" for a
  // heavy stride, never "0.0 %" for something that did write points.
  let share: string;
  if (pct >= 10) {
    share = pct.toFixed(0);
  } else if (pct >= 1) {
    share = pct.toFixed(1);
  } else {
    share = pct.toFixed(2);
  }
  const stride = cloud.loadStride;
  const strided = stride !== undefined && stride > 1;
  // A voxel-reduced cloud holds centroids, not records: its positions and
  // colour/intensity are averages over each voxel's members.
  const voxel = cloud.pointReduction === 'voxel-centroids'
    ? 'voxel-reduced: each point is a voxel centroid, its position, colour and ' +
      'intensity averaged over the voxel\'s records, not source records'
    : null;
  let cause = '';
  if (strided && voxel) cause = ` (load stride ${stride}, then ${voxel})`;
  else if (strided) cause = ` (load stride ${stride} - one record kept per ${stride})`;
  else if (voxel) cause = ` (${voxel})`;
  return (
    `SUBSET: ${held.toLocaleString('en-US')} of ${declared.toLocaleString('en-US')} ` +
    `points the source declared (${share} %)${cause} - this file is a sample of the ` +
    `scan, not the whole scan`
  );
}

const EARLIER = 'Earlier export: ';

/** The inherited `selection` text as the first part of a later CSV's text. */
export function inheritedSelectionText(h: InheritedSelection): string {
  return h.selection.startsWith(EARLIER) ? h.selection : `${EARLIER}${h.selection}`;
}

/**
 * The provenance line for a cloud reopened from an OLV export (CSV, XYZ, ASC
 * or LAS) that held part of its source: the original counts, whether the points are voxel centroids,
 * and the earlier selection text.
 */
export function inheritedSelectionLine(h: InheritedSelection): string {
  const n = (v: number): string => v.toLocaleString('en-US');
  const counts = [
    h.sourcePoints !== null ? `source declared ${n(h.sourcePoints)} points` : 'source count not recorded',
    ...(h.readPoints !== null ? [`${n(h.readPoints)} read`] : []),
    ...(h.samplePoints !== null ? [`${n(h.samplePoints)} held`] : []),
    ...(h.keptPoints !== null ? [`${n(h.keptPoints)} written`] : []),
  ].join(', ');
  const kind = h.pointKind === 'voxel-centroids'
    ? ' The points are voxel centroids, each averaged over source records, not source records.'
    : h.pointKind === 'source-records' ? ' The points are source records.' : '';
  const text = h.selection.startsWith(EARLIER) ? h.selection.slice(EARLIER.length) : h.selection;
  if (h.mixed) return `Earlier selection (from the OpenLiDARViewer export this file was made from): the rows came from different selections, so the source count is unknown.${kind}`;
  return `Earlier selection (from the OpenLiDARViewer export this file was made from): ${counts}.${kind} ${text}`;
}

/** A whole count read from a CSV field, or null for an empty or unreadable one. */
function countField(v: string | undefined): number | null {
  if (v === undefined) return null;
  const s = v.trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

/**
 * The selection an OLV CSV states in its first row, or null when the header
 * does not carry OLV's `kept_points` and `selection` columns or the text is
 * empty. A CSV written before the counts were split (no `sample_points`)
 * stated the held count as `source_points`; it is read as the held count, and
 * the source count stays unknown.
 */
export function readInheritedSelection(names: readonly string[], fields: readonly string[]): InheritedSelection | null {
  const at = (name: string): number => names.findIndex((x) => x.trim().toLowerCase() === name);
  const sel = at('selection');
  const kept = at('kept_points');
  if (sel < 0 || kept < 0) return null;
  const selection = (fields[sel] ?? '').trim();
  if (selection === '') return null;
  const get = (name: string): number | null => { const i = at(name); return i < 0 ? null : countField(fields[i]); };
  const split = at('sample_points') >= 0;
  const kindText = at('point_kind') >= 0 ? (fields[at('point_kind')] ?? '').trim().toLowerCase() : '';
  const pointKind: PointKind | null = kindText === 'voxel-centroids' || kindText === 'source-records'
    ? kindText
    // OLV's own wording in an earlier CSV.
    : !split && /each point is a voxel centroid/.test(selection) ? 'voxel-centroids' : null;
  if (isMixedText(selection)) return mixedSelection(pointKind, selection);
  return {
    sourcePoints: split ? get('source_points') : null,
    readPoints: get('read_points'),
    samplePoints: split ? get('sample_points') : get('source_points'),
    keptPoints: get('kept_points'),
    pointKind,
    selection,
  };
}

const isMixedText = (selection: string): boolean =>
  (selection.startsWith(EARLIER) ? selection.slice(EARLIER.length) : selection).startsWith(MIXED_SELECTION);

/** The history of rows that came from different selections: every count unknown. */
export function mixedSelection(pointKind: PointKind | null, selection = MIXED_SELECTION): InheritedSelection {
  return { sourcePoints: null, readPoints: null, samplePoints: null, keptPoints: null, pointKind, selection, mixed: true };
}

/** Distinct row histories kept for their point kind; past this many the kind is unknown. */
const DISTINCT_KEPT = 64;

/** Distinct `source_row_id` values kept to count repeats; past this many the count is unknown. */
const ROW_IDS_KEPT = 4_000_000;

/**
 * The shared history of a file that holds more rows than its export wrote, as
 * when one export is joined to itself (`cat a.xyz a.xyz`). The history stays
 * the shared one: the rows did not come from different selections. Its text
 * gains a note, so a later export's kept count above its sample count is
 * explained, and the load gets a warning. `repeats` counts the rows that
 * repeat a `source_row_id`, when the file has that column. Null when the rows
 * do not exceed the kept count, or the history is mixed or states no kept count.
 */
export function repeatedRows(h: InheritedSelection, rows: number, repeats: number | null): { readonly selection: InheritedSelection; readonly warning: string } | null {
  if (h.mixed || h.keptPoints === null || rows <= h.keptPoints) return null;
  const kept = h.keptPoints;
  const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
  const fact = (n: (v: number) => string): string =>
    repeats === null ? 'parts may repeat'
      : repeats > 0 ? `${n(repeats)} ${plural(repeats, 'row repeats', 'rows repeat')} a source_row_id`
        : 'no source_row_id repeats';
  const en = (v: number): string => v.toLocaleString('en-US');
  const note = `reopened file held ${rows} rows, more than the ${kept} its export wrote, so ${fact(String)}`;
  return {
    selection: { ...h, selection: `${h.selection}; ${note}` },
    warning: `The file holds ${en(rows)} rows, more than the ${en(kept)} its earlier export wrote; ${fact(en)}. The earlier selection is kept, and the next export states the extra rows.`,
  };
}

/** The selection stated by every data row of an OLV CSV (see {@link selectionRows}). */
export interface SelectionRows {
  /** Read one data row. */
  add(fields: readonly string[]): void;
  /**
   * The history all rows share, the mixed history when they differ, or null
   * when none states one. `repeats` counts the rows that repeat a
   * `source_row_id`; null when the file has no such column or holds too many ids.
   */
  result(): { readonly selection: InheritedSelection | null; readonly distinct: number; readonly repeats: number | null };
}

/**
 * A reader that checks the selection of every data row, so rows appended from
 * several OLV CSVs under one header are not all given the first row's
 * history. Null when the header has no `kept_points` and `selection` columns.
 * Rows that agree give that history; rows that differ (an empty selection
 * among stated ones included) give {@link mixedSelection}, whatever their order.
 */
export function selectionRows(names: readonly string[]): SelectionRows | null {
  const at = (name: string): number => names.findIndex((x) => x.trim().toLowerCase() === name);
  if (at('selection') < 0 || at('kept_points') < 0) return null;
  const cols = SELECTION_COLUMNS.map(at).filter((i) => i >= 0);
  const seen = new Map<string, InheritedSelection | null>();
  let distinct = 0;
  let last: string | null = null;
  const idAt = at('source_row_id');
  let ids: Set<string> | null = idAt >= 0 ? new Set() : null;
  let repeats = 0;
  return {
    add(fields) {
      if (ids) {
        const id = (fields[idAt] ?? '').trim();
        if (ids.has(id)) repeats++;
        else if (ids.size < ROW_IDS_KEPT) ids.add(id);
        else ids = null;
      }
      let key = '';
      for (const i of cols) key += `${(fields[i] ?? '').trim()}\u0001`;
      if (key === last) return;
      last = key;
      if (seen.has(key)) return;
      distinct++;
      if (seen.size < DISTINCT_KEPT) seen.set(key, readInheritedSelection(names, fields));
    },
    result() {
      const all = [...seen.values()];
      const rowRepeats = ids ? repeats : null;
      if (distinct <= 1) return { selection: all[0] ?? null, distinct, repeats: rowRepeats };
      const kinds = new Set(all.map((h) => h?.pointKind ?? null));
      const kind = distinct === all.length && kinds.size === 1 ? [...kinds][0]! : null;
      return { selection: mixedSelection(kind), distinct, repeats: rowRepeats };
    },
  };
}

/** The history an export of `written` rows from `basis` states with `text`; null when there is no text. */
export function exportSelection(basis: SelectionCountsCloud, written: number, text: string): InheritedSelection | null {
  if (text === '') return null;
  const c = selectionCounts(basis, written);
  return { ...c, selection: text, ...(inheritedSelectionOf(basis)?.mixed ? { mixed: true } : {}) };
}

/** The longest encoded selection text a structured record holds. */
const RECORD_TEXT_MAX = 8000;

/**
 * The structured record of a selection, as `key=value` fields: the counts that
 * are known, the point kind, `mixed=yes`, and the text percent-encoded so it
 * holds no `;` or `=`. Used in the LAS declaration (with a `sel-` prefix) and
 * in the XYZ line {@link XYZ_SELECTION_PREFIX}.
 */
export function selectionRecordFields(h: InheritedSelection, prefix = ''): string[] {
  const out: string[] = [];
  const count = (key: string, v: number | null): void => { if (v !== null && Number.isSafeInteger(v) && v >= 0) out.push(`${prefix}${key}=${v}`); };
  count('source', h.sourcePoints);
  count('read', h.readPoints);
  count('sample', h.samplePoints);
  count('kept', h.keptPoints);
  if (h.pointKind) out.push(`${prefix}kind=${h.pointKind}`);
  if (h.mixed) out.push(`${prefix}mixed=yes`);
  let text = h.selection;
  while (encodeURIComponent(text).length > RECORD_TEXT_MAX) text = `${text.slice(0, Math.floor(text.length * 0.8))}...`;
  out.push(`${prefix}text=${encodeURIComponent(text)}`);
  return out;
}

/** The selection a structured record states, or null when it has no text or the text cannot be read. */
export function selectionFromRecord(get: (key: string) => string | undefined): InheritedSelection | null {
  const raw = get('text');
  if (raw === undefined) return null;
  let selection: string;
  try { selection = decodeURIComponent(raw).trim(); } catch { return null; }
  if (selection === '') return null;
  const kindText = get('kind');
  const pointKind: PointKind | null = kindText === 'voxel-centroids' || kindText === 'source-records' ? kindText : null;
  if (get('mixed') === 'yes' || isMixedText(selection)) return mixedSelection(pointKind, selection);
  return {
    sourcePoints: countField(get('source')),
    readPoints: countField(get('read')),
    samplePoints: countField(get('sample')),
    keptPoints: countField(get('kept')),
    pointKind,
    selection,
  };
}

/** The XYZ comment line that carries the structured selection record. */
export const XYZ_SELECTION_PREFIX = 'OpenLiDARViewer selection v1:';

/** The XYZ comment text (no `#`) for a selection. */
export function xyzSelectionLine(h: InheritedSelection): string {
  return `${XYZ_SELECTION_PREFIX} ${selectionRecordFields(h).join('; ')}`;
}

/** The `key=value` fields of a `;`-separated record; the first of a repeated key wins. */
export function recordFields(body: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const part of body.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const key = part.slice(0, at).trim();
    if (!fields.has(key)) fields.set(key, part.slice(at + 1).trim());
  }
  return fields;
}

/** The selection an XYZ comment line states, or null when the line is not one. */
export function readXyzSelectionLine(comment: string): InheritedSelection | null {
  const t = comment.replace(/^#+\s*/, '');
  if (!t.startsWith(XYZ_SELECTION_PREFIX)) return null;
  const f = recordFields(t.slice(XYZ_SELECTION_PREFIX.length));
  return selectionFromRecord((k) => f.get(k));
}
