/**
 * analysedBasis.ts — how many points an analysis was built from, of how many
 * the source declares, and under which coverage.
 *
 * A leaf: types and two pure functions, so the app shell can build the basis
 * from the scan facts without loading the terrain-export chunk. The provenance
 * builder stamps it into every artifact and prints one line from it.
 */

import type { Coverage, ScanFacts } from '../../process/ProcessPlan';
import { truncationOf, TRUNCATED_REASON, type Truncation } from '../../io/truncation';
import type { ImportedOutline } from '../../geo/utmRing';
import type { ReadinessGap } from '../quality/readinessEngine';
import type { TerrainUpAxisBasis } from '../gatherUpAxis';

/**
 * The drawn area an analysis read from the source, and everything fixed for
 * that run. Plain data: it is written into every export's provenance.
 */
export interface AnalysedArea {
  /** The polygon measurement's name. */
  readonly name: string;
  /** Its plan outline in source coordinates, in drawing order. */
  readonly polygon: ReadonlyArray<readonly [number, number]>;
  /** The boundary file the outline came from; absent for a drawn polygon and a clip box. */
  readonly imported?: ImportedOutline;
  /** Lowest and highest height read, source coordinates; absent when every height was read (a drawn polygon). */
  readonly heightRange?: readonly [number, number];
  /** Source points the polygon selects, Withheld ones included. */
  readonly pointsInside: number;
  /** Of those, the points handed to the terrain estimator. */
  readonly pointsUsed: number;
  readonly withheldExcluded: number;
  /** Points read in the margin round the polygon, for the ground filter and fill only. */
  readonly marginPoints: number;
  readonly marginCells: number;
  /** The margin's width, source units. */
  readonly marginDistance: number;
  /** The one COPC file read. `digest` fingerprints its head and root hierarchy page. */
  readonly source: { readonly name: string; readonly digest: string | null; readonly pointCount: number };
  /** The polygon's `[minX, minY, maxX, maxY]` in source coordinates. */
  readonly bounds: readonly [number, number, number, number];
  /** The polygon reaches past the file's own bounds; no other survey is read there. */
  readonly pastSource: boolean;
  /** Classes the estimator drops before ground filtering. */
  readonly excludedClasses: readonly number[];
  /** Points within this distance of an edge are selected, source units. */
  readonly edgeTolerance: number;
  /** Grid origin in source coordinates, and cell size in source units. */
  readonly gridOrigin: readonly [number, number];
  readonly cellSize: number;
  readonly nodesRequired: number;
  readonly nodesRead: number;
  /** False when a needed page, entry or node could not be read; `problems` says which. */
  readonly complete: boolean;
  readonly problems: readonly string[];
}

export interface AnalysedBasis {
  /** Points the analysis was drawn from (the resident set for a display sample). */
  readonly analysedPointCount: number;
  /** Points the source declares, or null when the source states no total. */
  readonly declaredPointCount: number | null;
  /** The coverage the capability model saw for the same scan. */
  readonly coverage: Coverage;
  /** Decimation stride of a sampled read when the counts resolve one; else null. */
  readonly loadStride: number | null;
  /**
   * The format probe verdict the source was opened at
   * (`PointCloud.metadata.interpretationLevel`); null when the file opened on
   * its signature without a probe. Absent when the producing path did not
   * record it.
   */
  readonly interpretationLevel?: string | null;
  /**
   * Points resident (loaded) when the analysis ran, recorded when the analysed
   * set is a strided subsample of them: a streaming scan's resident set, or a
   * display sample that the analysis reduced further. Absent otherwise.
   */
  readonly residentPointCount?: number;
  /**
   * Points read from a truncated file (the records its body holds), summed
   * over the scans read. Recorded for a 'partial' coverage when known, so a
   * run on every point read is told apart from one on a sample of them.
   */
  readonly readPointCount?: number;
  /**
   * Points left out of the analysed set because they are flagged Withheld.
   * Absent when none were. They are accounted for, not missing.
   */
  readonly withheldExcludedCount?: number;
  /** Present when the analysed points were read from the source inside a drawn area. */
  readonly area?: AnalysedArea;
  /** Present when a clip box limited the analysis to the loaded points it keeps. */
  readonly clip?: AnalysedClip;
  /**
   * Scans the run read together, when more than one; `declaredPointCount` is
   * then their combined total. Absent for a one-scan run.
   */
  readonly scanCount?: number;
  /**
   * The up axis the gathered points were stored in and what settled it. 'y'
   * means they were rotated to Z-up for the analysis. Absent when the
   * producing path recorded no frame.
   */
  readonly upAxis?: { readonly up: 'z' | 'y'; readonly basis: TerrainUpAxisBasis };
}

/** The scans a run read together: how many, and the points they declare between them. */
export interface ReadScans {
  readonly count: number;
  /** Their combined total, or null when one of them states none. */
  readonly declaredPointCount: number | null;
  /**
   * The weakest coverage among them: a truncated file makes it 'partial', a
   * stream 'resident-only', and a layer holding fewer points than its file
   * declares 'sampled'.
   */
  readonly coverage: Coverage;
  /** Whether the active scan was among those read. */
  readonly activeRead: boolean;
  /**
   * When a truncated file is among them: the points their files hold, a
   * truncated file's records read, else its declared total, else the count
   * loaded. Absent otherwise, or when a stream is among them or a layer could
   * not be found.
   */
  readonly readPointCount?: number;
}

/** Coverages from strongest to weakest. */
const COVERAGE_RANK: Readonly<Record<Coverage, number>> = { full: 0, sampled: 1, 'resident-only': 2, partial: 3 };
const weaker = (a: Coverage, b: Coverage): Coverage => (COVERAGE_RANK[b] > COVERAGE_RANK[a] ? b : a);

/**
 * The scans a run read, from the loaded layers it gathered and whether a
 * stream joined them. Null for a run that read the active scan alone: the
 * active scan's own total then stands. A run that read one scan other than the
 * active one (the active scan hidden, another shown) gets that scan's own
 * total and coverage, with a count of 1. A layer's total is the count its file
 * declares, else the count loaded.
 */
export function readScansOf(
  layers: ReadonlyArray<{
    readonly pointCount: number;
    readonly declaredPointCount?: number;
    readonly metadata?: { readonly truncation?: Truncation } | null;
  } | null | undefined>,
  stream: { readonly declaredPointCount: number | null } | null,
  activeRead = true,
): ReadScans | null {
  const count = layers.length + (stream ? 1 : 0);
  if (count === 0 || (count < 2 && activeRead)) return null;
  // A layer that could not be found is not claimed as fully loaded. A
  // truncated file holds every record it has, so it is partial, not a sample.
  let coverage: Coverage = stream ? 'resident-only' : 'full';
  for (const l of layers) {
    if (l && truncationOf(l)) coverage = weaker(coverage, 'partial');
    else if (!l || (l.declaredPointCount != null && l.pointCount < l.declaredPointCount)) coverage = weaker(coverage, 'sampled');
  }
  let total: number | null = 0;
  for (const l of layers) {
    const stated = l ? fileTotalOf(l) : null;
    const n = stated === undefined ? l!.pointCount : stated;
    if (n == null || !Number.isFinite(n) || n <= 0) { total = null; break; }
    total += n;
  }
  if (total != null && stream) total = stream.declaredPointCount == null ? null : total + stream.declaredPointCount;
  let read: number | null = stream ? null : 0;
  for (const l of layers) {
    const n = l ? pointsInFileOf(l) : NaN;
    if (read == null || !Number.isFinite(n) || n <= 0) { read = null; break; }
    read += n;
  }
  return { count, declaredPointCount: total, coverage, activeRead, ...(coverage === 'partial' && read != null ? { readPointCount: read } : {}) };
}

/**
 * The total a run on a file is set against: the count it declares, or the
 * count it holds when its header declares fewer. Null when only the fewest
 * points it can hold are known, undefined when the file states no count.
 */
export function fileTotalOf(l: {
  readonly declaredPointCount?: number;
  readonly metadata?: { readonly truncation?: Truncation } | null;
}): number | null | undefined {
  const t = truncationOf(l);
  if (!t?.lowCount) return l.declaredPointCount;
  return t.atLeast ? null : t.declared;
}

/** Points a layer's file holds: a truncated file's records read, else its declared total, else the count loaded. */
export function pointsInFileOf(l: {
  readonly pointCount: number;
  readonly declaredPointCount?: number;
  readonly metadata?: { readonly truncation?: Truncation } | null;
}): number {
  return truncationOf(l)?.read ?? l.declaredPointCount ?? l.pointCount;
}

/** The names of the truncated files among the scans a run read. A scan closed since the run is not found, so it is not named. */
export function truncatedScanNames(
  layers: ReadonlyArray<{ readonly name: string; readonly metadata?: { readonly truncation?: Truncation } | null } | null | undefined>,
): string[] {
  return layers.flatMap((l) => (l && truncationOf(l) ? [l.name] : []));
}

/** A clip box's share of the loaded points, as a run under it recorded. */
export interface AnalysedClip {
  /** Loaded points the box kept, before the analysis took its sample of them. */
  readonly kept: number;
  /** Loaded points the box was applied to. */
  readonly total: number;
  readonly mode: 'keep-inside' | 'keep-outside';
}

/** "limited to the clip box: k of n loaded points kept, inside the box". */
export function clipBasisText(c: AnalysedClip): string {
  return `limited to the clip box: ${fmt(c.kept)} of ${fmt(c.total)} loaded points kept, ${c.mode === 'keep-inside' ? 'inside' : 'outside'} the box`;
}

/**
 * The basis for a scan: the coverage the capability model states, the points
 * the analysis read, and the total the SOURCE declares.
 *
 * `declaredPointCount` is passed separately because `ScanFacts.pointCount` is
 * the count the viewer holds, not the file's record count. On a display sample
 * those differ by the whole point of this line: reading the total off the facts
 * reported "2,899,049 of 2,899,049" for a 47,170,656-point tile, which states
 * nothing. Null when the source declares no total, which stays unstated.
 */
export function analysedBasisOf(
  facts: Pick<ScanFacts, 'coverage' | 'pointCount'>,
  analysedPointCount: number,
  declaredPointCount?: number | null,
  interpretationLevel?: string | null,
  residentPointCount?: number,
  withheldExcludedCount?: number,
  clip?: AnalysedClip,
  scans?: ReadScans | null,
  readPointCount?: number | null,
): AnalysedBasis {
  // A run over several scans is set against their combined total, never the
  // active scan's alone; a run over one other scan against that scan's.
  const stated = scans ? scans.declaredPointCount : declaredPointCount === undefined ? facts.pointCount : declaredPointCount;
  const declared = stated != null && Number.isFinite(stated) && stated > 0 ? stated : null;
  // Scans read with the active one are stated at the weakest coverage among
  // them and the active scan. Scans read in place of the active one (it was
  // hidden) are stated at their own: the active scan was not read.
  const coverage = !scans ? facts.coverage : scans.activeRead ? weaker(facts.coverage, scans.coverage) : scans.coverage;
  const many = scans != null && scans.count > 1;
  let loadStride: number | null = null;
  // Withheld points left out are accounted for, not missing: a read of every
  // loaded point but the Withheld ones is not a subsample.
  const accounted = analysedPointCount + (withheldExcludedCount ?? 0);
  // A display sample the analysis reduced further: the analysed count is a
  // subsample of the loaded points, so it is not a stride of the file.
  const reducedFurther = coverage === 'sampled' && (residentPointCount ?? 0) > accounted;
  // A truncated file's points read: the scans' own count when several were
  // read, else the one the caller states for the scan read.
  const read = scans ? scans.readPointCount : readPointCount;
  const truncated = coverage === 'partial';
  // The stride is taken from the loaded count: Withheld points are dropped
  // after the stride step, so analysed plus Withheld is what was loaded.
  // Scans loaded at different strides share no one stride, so none is stated.
  if (!many && !reducedFurther && coverage === 'sampled' && declared != null && analysedPointCount > 0 && declared > accounted) {
    const ratio = declared / accounted;
    const whole = Math.round(ratio);
    // A decimated read keeps every stride-th point, so the ratio is a whole
    // number up to the rounding of the last partial stride; anything else is
    // not a stride and is not reported as one.
    if (whole >= 2 && Math.abs(ratio - whole) * accounted <= 1) loadStride = whole;
  }
  return {
    analysedPointCount, declaredPointCount: declared, coverage, loadStride,
    ...(interpretationLevel !== undefined ? { interpretationLevel } : {}),
    ...((coverage === 'resident-only' || reducedFurther || truncated) && (residentPointCount ?? 0) > accounted ? { residentPointCount } : {}),
    ...(truncated && read != null && Number.isFinite(read) && read > 0 ? { readPointCount: read } : {}),
    ...((withheldExcludedCount ?? 0) > 0 ? { withheldExcludedCount } : {}),
    ...(clip ? { clip: { kept: clip.kept, total: clip.total, mode: clip.mode } } : {}),
    ...(scans && many ? { scanCount: scans.count } : {}),
  };
}

const fmt = (n: number): string => n.toLocaleString('en-US');

/** Why "Analyse this area" is off for a streamed scan that is not COPC. */
export const AREA_COPC_ONLY = 'Reading an area from the source is available for COPC only. EPT is not supported: its reads have not passed the checks COPC reads have.';

/** The name an analysis of the clip box goes by in its messages and its basis. */
export const CLIP_AREA_NAME = 'the clip box';

/** Why an area read is incomplete, or null when it is complete. */
export function areaIncompleteText(a: AnalysedArea): string | null {
  if (a.complete) return null;
  const more = a.problems.length > 1 ? `, and ${fmt(a.problems.length - 1)} more` : '';
  return `Incomplete area read: ${fmt(a.nodesRead)} of ${fmt(a.nodesRequired)} nodes read (${a.problems[0]}${more}). Points may be missing from ${a.name}.`;
}

/** The basis of an area read, in one sentence. */
export function areaBasisLine(a: AnalysedArea): string {
  const withheld = a.withheldExcluded > 0 ? `, ${fmt(a.withheldExcluded)} Withheld left out` : '';
  const classes = a.excludedClasses.length > 0 ? `; classes ${a.excludedClasses.join(', ')} excluded before ground filtering` : '';
  const state = areaIncompleteText(a);
  const past = a.pastSource ? `. ${a.name} reaches past this scan; only this COPC file was read` : '';
  const heights = a.heightRange ? ` between heights ${a.heightRange.map((h) => h.toLocaleString('en-US', { maximumFractionDigits: 3 })).join(' and ')}` : '';
  return `Read from the source inside ${a.name}${heights}: ${fmt(a.pointsInside)} points, ${fmt(a.pointsUsed)} used${withheld}; `
    + `points on the ${a.heightRange ? 'box' : 'polygon'} edge included${classes}; ${fmt(a.marginPoints)} points in a ${fmt(a.marginCells)}-cell margin used for ground filtering and gap filling, not reported; whole-dataset support not claimed${past}${state ? `. ${state}` : ''}`;
}

/** The basis with the gather's up axis and what settled it; unchanged when either is unknown. */
export function withUpAxis(b: AnalysedBasis, up: 'z' | 'y' | undefined, basis: TerrainUpAxisBasis | undefined): AnalysedBasis {
  return up && basis ? { ...b, upAxis: { up, basis } } : b;
}

/**
 * The up axis as every artifact prints it, e.g. "Z (from metadata: format
 * specification)" or "Y, rotated to Z for analysis (detected from point
 * layout)"; null when the basis recorded no frame.
 */
export function upAxisLine(b: AnalysedBasis | null | undefined): string | null {
  const u = b?.upAxis;
  if (!u) return null;
  const from = u.basis === 'detected' ? 'detected from point layout'
    : u.basis === 'chosen' ? 'chosen by the user'
    : u.basis === 'explicit' ? 'rule for the format; the points do not show it'
    : u.basis === 'crs' ? 'from metadata: coordinate system'
    : u.up === 'y' ? 'from metadata: glTF specification'
    : 'from metadata: format specification';
  return u.up === 'y' ? `Y, rotated to Z for analysis (${from})` : `Z (${from})`;
}

/** The one sentence every artifact prints for the basis; 'unknown' when none was recorded. */
export function analysedBasisLine(b: AnalysedBasis | null | undefined): string {
  if (!b) return 'unknown';
  if (b.area) return areaBasisLine(b.area);
  const of = b.declaredPointCount != null ? ` of ${fmt(b.declaredPointCount)}` : '';
  const clip = b.clip ? `; ${clipBasisText(b.clip)}` : '';
  const many = (b.scanCount ?? 1) > 1;
  const from = many ? ` from ${fmt(b.scanCount!)} scans` : '';
  if (b.coverage === 'full') {
    const how = isSampledBasis(b)
      ? `(analysis subsample of the fully loaded scan${many ? 's' : ''})${clip}; whole-dataset support not claimed`
      : '(full read)';
    return `${fmt(b.analysedPointCount)}${of} points${from} ${how}`;
  }
  const set = 'resident streaming set';
  const r = b.residentPointCount;
  const how = b.coverage === 'partial' ? 'truncated file' : b.coverage === 'resident-only'
    ? (r ? `analysed subsample of the ${set}, ${fmt(r)} resident` : set)
    : r ? `analysed subsample of the display sample, ${fmt(r)} loaded`
    : `display sample${b.loadStride != null ? `, stride ${b.loadStride}` : ''}`;
  return `${fmt(b.analysedPointCount)}${of} points${from} (${how})${clip}; whole-dataset support not claimed`;
}

/**
 * Whether the analysed points are a sample of the source: a coverage other
 * than a full read, or points missing for a reason other than Withheld
 * exclusion (analysed plus Withheld-excluded is fewer than the source
 * declares). A null basis states nothing and is not treated as a sample.
 */
export function isSampledBasis(b: AnalysedBasis | null | undefined): boolean {
  if (!b) return false;
  if (b.area || b.clip || b.coverage !== 'full') return true;
  return b.declaredPointCount != null
    && b.analysedPointCount + (b.withheldExcludedCount ?? 0) < b.declaredPointCount;
}

/**
 * The one decision on whether a USGS density reference floor may be printed:
 * the strongest floor cleared, or null when the figure is on a sample (the
 * grid reports a sampled extent, or the analysed basis is not a full read) only.
 * The panel, the fitness badge, the sheet and the provenance all print this.
 */
export function densityReferenceFloorFor(
  floors: readonly string[] | null | undefined,
  basis: AnalysedBasis | null | undefined,
  coverageMode?: string | null,
): string | null {
  // An unknown basis (null or absent: scan facts were missing when the analysis
  // ran) is NOT treated as a sample. Many export paths build provenance without
  // a basis, and withholding there would drop the floor from full-read exports.
  // The unknown case keeps the earlier behaviour and relies on `coverageMode`.
  if (coverageMode === 'sampled' || isSampledBasis(basis)) return null;
  return floors?.[0] ?? null;
}

/** Shown in place of the density reference when the figure is on a sample. */
export const DENSITY_REF_SAMPLE_NOTE = 'not stated on a sample';

/** A sentence about a drawn area, worded for `imported` areas as a boundary: their outline came from a file and nobody drew it. */
export const areaWords = (text: string, imported: boolean): string => (imported ? text.replaceAll('drawn area', 'boundary area').replaceAll('Drawn area', 'Boundary area') : text);
const wordsFor = (text: string, basis: AnalysedBasis): string => areaWords(text, basis.area?.imported !== undefined);

/** Shown in place of the density reference when the run read only a drawn area: every point there, not a sample. */
export const DENSITY_REF_AREA_NOTE = 'not stated for a drawn area';

/** The accuracy block's note when the run read only a drawn area. */
export const ACCURACY_AREA_NOTE = 'Figures are from the drawn area only';

/** The accuracy block's note when the figures are on a sample of the points. */
export const ACCURACY_SAMPLE_NOTE = 'Figures are from a sample of the points';

/** Density reference and accuracy note when the run analysed every point read of a truncated file. */
export const DENSITY_REF_TRUNCATED_NOTE = 'not stated on a truncated file';
export const ACCURACY_TRUNCATED_NOTE = 'Figures are from the points read of a truncated file';

/** The same when the run analysed a sample of the points read of a truncated file. */
export const DENSITY_REF_TRUNCATED_SAMPLE_NOTE = 'not stated on a sample of a truncated file';
export const ACCURACY_TRUNCATED_SAMPLE_NOTE = 'Figures are from a sample of the points read of a truncated file';

/** Every text the density reference row prints in place of a floor. */
export const DENSITY_REF_NOTES: readonly string[] = [DENSITY_REF_SAMPLE_NOTE, DENSITY_REF_AREA_NOTE, areaWords(DENSITY_REF_AREA_NOTE, true), DENSITY_REF_TRUNCATED_NOTE, DENSITY_REF_TRUNCATED_SAMPLE_NOTE];

/** Why the density reference is withheld, as the provenance accuracy block records it. */
export interface DensityRefBasisFlags {
  readonly accuracyOnSample?: boolean;
  readonly accuracyOnArea?: boolean;
  /** With `accuracyOnArea`: the area's outline came from a boundary file. */
  readonly accuracyOnBoundary?: boolean;
  readonly accuracyOnTruncated?: boolean;
}

/** The flags for a run's basis: a drawn area, a truncated file (read in full or sampled), or a sample. */
export function densityRefBasisFlags(basis: AnalysedBasis | null | undefined, coverageMode?: string | null): DensityRefBasisFlags {
  if (basis?.area) return { accuracyOnArea: true, ...(basis.area.imported ? { accuracyOnBoundary: true } : {}) };
  if (isTruncatedBasis(basis)) {
    return analysedEveryPointRead(basis) && coverageMode !== 'sampled'
      ? { accuracyOnTruncated: true } : { accuracyOnTruncated: true, accuracyOnSample: true };
  }
  return coverageMode === 'sampled' || isSampledBasis(basis) ? { accuracyOnSample: true } : {};
}

/** The density reference row's text in place of a floor, or null when no reason is recorded. */
export function densityRefNoteFor(f: DensityRefBasisFlags | null | undefined): string | null {
  if (f?.accuracyOnArea) return areaWords(DENSITY_REF_AREA_NOTE, f.accuracyOnBoundary === true);
  if (f?.accuracyOnTruncated) return f.accuracyOnSample ? DENSITY_REF_TRUNCATED_SAMPLE_NOTE : DENSITY_REF_TRUNCATED_NOTE;
  return f?.accuracyOnSample ? DENSITY_REF_SAMPLE_NOTE : null;
}

/** The accuracy block's basis note, or null on a full read. */
export function accuracyNoteFor(f: DensityRefBasisFlags | null | undefined): string | null {
  if (f?.accuracyOnArea) return areaWords(ACCURACY_AREA_NOTE, f.accuracyOnBoundary === true);
  if (f?.accuracyOnTruncated) return f.accuracyOnSample ? ACCURACY_TRUNCATED_SAMPLE_NOTE : ACCURACY_TRUNCATED_NOTE;
  return f?.accuracyOnSample ? ACCURACY_SAMPLE_NOTE : null;
}

/** Status shown when the terrain surface was rebuilt from a Withheld-aware re-decode of the source. */
export const WITHHELD_RECOVERY_STATUS =
  'Points flagged Withheld were excluded from this surface. The display was reduced to fit the point budget, '
  + 'so the surface was rebuilt by re-decoding the source file at that budget and taking every Nth point. '
  + 'It is still a sample of the points, not every point.';

/**
 * Why a run on a streamed scan is held back from Ready when it analysed the
 * whole resident set. That set changes with the view, even when every record
 * was read, so the reason does not call it a sample.
 */
export const RESIDENT_SET_REASON =
  'The analysed points are the resident streaming set, which changes with the view, so whole-dataset support is not claimed.';

/**
 * Whether a run analysed every resident point of a streamed scan. A strided
 * subsample of the resident set (residentPointCount recorded), a clip box's
 * share of it or a drawn area is a sample and keeps the sample wording.
 */
export function isWholeResidentSet(basis: AnalysedBasis | null | undefined): boolean {
  return basis?.coverage === 'resident-only' && basis.residentPointCount == null && !basis.clip && !basis.area;
}

/**
 * Export readiness as a reader should see it. CRS, datum and surface can all pass
 * on a sample, but that is not a whole-dataset deliverable, so Ready is not stated.
 * A streamed scan's whole resident set is named as such, not as a sample.
 */
export function readinessOnBasis<T extends string>(
  tier: T,
  reason: string,
  basis: AnalysedBasis | null | undefined,
  coverageMode: string | undefined,
): { readonly tier: T | 'Preview'; readonly reason: string } {
  if (tier !== 'Ready' || (coverageMode !== 'sampled' && !isSampledBasis(basis))) return { tier, reason };
  if (basis?.area) return { tier: 'Preview', reason: wordsFor('Only the drawn area was analysed, so whole-dataset support is not claimed.', basis) };
  // A truncated file is not a sample: the records missing are not in the file.
  if (isTruncatedBasis(basis)) return { tier: 'Preview', reason: TRUNCATED_REASON };
  if (isWholeResidentSet(basis)) return { tier: 'Preview', reason: RESIDENT_SET_REASON };
  return { tier: 'Preview', reason: 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.' };
}

/** The run read a truncated file with no clip box or drawn area: the points read, not a sample of the file. */
export function isTruncatedBasis(basis: AnalysedBasis | null | undefined): boolean {
  return basis?.coverage === 'partial' && !basis.clip && !basis.area;
}

/**
 * The run read a truncated file and analysed every point read from it, Withheld
 * ones accounted for. False when it took a sample of them (the gather cap, a
 * display sample) or the count read is not known.
 */
export function analysedEveryPointRead(basis: AnalysedBasis | null | undefined): boolean {
  if (!basis || !isTruncatedBasis(basis) || basis.readPointCount == null) return false;
  return basis.analysedPointCount + (basis.withheldExcludedCount ?? 0) >= basis.readPointCount;
}

const TRUNCATED_CLAIM = 'Only the points read from the truncated file were analysed.';
const TRUNCATED_SAMPLE_CLAIM = 'Only a sample of the points read from the truncated file was analysed.';

/** What part of the scan a basis read when it holds a run at Preview: the step that lifts it depends on it. */
export type BasisHold = 'area' | 'clip' | 'truncated' | 'sample';

/** The {@link BasisHold} of a basis, or undefined when none is known. */
export function basisHoldOf(basis: AnalysedBasis | null | undefined): BasisHold | undefined {
  if (!basis) return undefined;
  if (basis.area) return 'area';
  if (basis.clip) return 'clip';
  return basis.coverage === 'partial' ? 'truncated' : 'sample';
}

/** A reason fragment as a sentence: capital first letter, closing full stop. */
function asSentence(s: string): string {
  const t = s.trim();
  if (!t) return '';
  const cap = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cap) ? cap : `${cap}.`;
}

/**
 * Why a run's exports are previews, as short sentences for the line under
 * Contour Studio's Claim. `rawTier` is the readiness before the analysed basis
 * was applied and `shown` the readiness after it (`assessmentOnBasis`). When
 * the basis alone holds a Ready run back, its reason names the sample or the
 * drawn area. Otherwise the scope is named, then the readiness reason
 * (georeferencing, surface quality), so neither fact is lost.
 */
export function previewReasons(
  rawTier: string,
  shown: { readonly exportReadiness: string; readonly exportReason: string },
  coverageMode: string,
  basis: AnalysedBasis | null | undefined,
): string[] {
  const resident = coverageMode === 'resident-only' || basis?.coverage === 'resident-only';
  if (rawTier === 'Ready' && shown.exportReadiness !== 'Ready') {
    // The basis alone holds the run back. A streaming set is the loaded points, not a sample.
    return [resident ? 'Only the loaded points were analysed, so whole-dataset support is not claimed.' : asSentence(shown.exportReason)].filter(Boolean);
  }
  const out: string[] = [];
  if (resident) out.push('Only the loaded points were analysed.');
  else if (basis?.area && isSampledBasis(basis)) out.push(wordsFor('Only the drawn area was analysed.', basis));
  // A truncated file is not a sample of the file; the run may still have analysed a sample of the points read.
  else if (isTruncatedBasis(basis)) out.push(analysedEveryPointRead(basis) ? TRUNCATED_CLAIM : TRUNCATED_SAMPLE_CLAIM);
  else if (coverageMode === 'sampled' || isSampledBasis(basis)) out.push('Only a sample of the scan was analysed.');
  else if (coverageMode !== 'full') out.push(`Only part of the scan was analysed (${coverageMode}).`);
  if (shown.exportReadiness !== 'Ready' && shown.exportReason) out.push(asSentence(shown.exportReason));
  return out;
}

/** The step that lifts each preview reason, phrased as an action. */
export const READY_STEPS = {
  loaded: 'let the scan finish loading and run the analysis again',
  area: 'analyse the whole scan, not a drawn area',
  clip: 'analyse the whole scan, not a clip box',
  truncated: 'open the complete file',
  sample: 'analyse every point of the scan, not a sample',
  part: 'analyse the whole scan',
  crs: 'set the CRS',
  datum: 'add a vertical datum',
  surface: 'build the surface from more measured ground until the terrain check grades it Good',
  step: 'open a source whose coordinates are stored in steps of 10 mm or finer',
} as const;

/** The readiness gaps a reason names, for a caller that has only the reason text. */
function gapsInReason(why: string): ReadinessGap[] {
  const gaps: ReadinessGap[] = [];
  if (/\bCRS unknown\b|\bnot georeferenced\b/i.test(why)) gaps.push('crs');
  if (/vertical datum unknown/i.test(why)) gaps.push('datum');
  if (/surface quality is below export grade/i.test(why)) gaps.push('surface');
  return gaps;
}

/**
 * What would make a preview run's exports Ready, as one sentence for the line
 * under Contour Studio's Claim, from the same inputs as {@link previewReasons}.
 * Empty when the exports are Ready or the surface is blocked.
 */
export function readyStep(
  rawTier: string,
  shown: { readonly exportReadiness: string; readonly exportReason: string; readonly exportGaps?: readonly ReadinessGap[] },
  coverageMode: string,
  basis: AnalysedBasis | null | undefined,
): string {
  if (shown.exportReadiness === 'Ready' || shown.exportReadiness === 'Blocked') return '';
  const steps: string[] = [];
  const resident = coverageMode === 'resident-only' || basis?.coverage === 'resident-only';
  const hold = isSampledBasis(basis) || isTruncatedBasis(basis) ? basisHoldOf(basis) : undefined;
  if (resident) steps.push(READY_STEPS.loaded);
  else if (hold) steps.push(areaWords(READY_STEPS[hold], basis?.area?.imported !== undefined));
  else if (coverageMode === 'sampled') steps.push(READY_STEPS.sample);
  else if (coverageMode !== 'full') steps.push(READY_STEPS.part);
  if (rawTier !== 'Ready') {
    for (const gap of shown.exportGaps ?? gapsInReason(shown.exportReason)) steps.push(READY_STEPS[gap]);
  }
  if (steps.length === 0) return '';
  const list = steps.length === 1 ? steps[0] : `${steps.slice(0, -1).join(', ')} and ${steps[steps.length - 1]}`;
  return `To mark them Ready, ${list}.`;
}

/**
 * An assessment with its export readiness stated on the analysed basis, for
 * every view graded from it. When the basis is what holds a Ready scan back, the
 * lines derived from Ready say so as well: Best for stops naming the deliverables
 * and the workflow rows name the sample rather than a georeferencing gap.
 */
export function assessmentOnBasis<A extends {
  readonly exportReadiness: string;
  readonly exportReason: string;
  readonly bestFor?: string;
  readonly deliverableNote?: string;
}>(
  assessment: A,
  basis: AnalysedBasis | null | undefined,
  coverageMode: string | undefined,
): A {
  const shown = readinessOnBasis(assessment.exportReadiness, assessment.exportReason, basis, coverageMode);
  if (shown.tier === assessment.exportReadiness) return assessment;
  return {
    ...assessment,
    exportReadiness: shown.tier,
    exportReason: shown.reason,
    bestFor: 'measurement, inspection and terrain analysis',
    deliverableNote: basis?.area ? wordsFor('drawn area only, whole dataset not analysed', basis)
      : isWholeResidentSet(basis) ? 'resident streaming set, whole-dataset support not claimed'
      : isTruncatedBasis(basis) ? 'truncated file, whole dataset not analysed'
      : 'sample only, whole dataset not analysed',
  };
}

/** Which part of the source a run read, for the export record. A whole drawn area, or a boundary from a file, is every point of it, not a sample. */
export function dataBasisOf(b: AnalysedBasis | null | undefined): string | undefined {
  if (!b?.area?.complete) return b?.coverage;
  return b.area.imported ? 'boundary-area' : 'area';
}

/** What a run read beyond the active scan, for the grade and class-share rows. */
export interface RunPointBasis {
  /** Loaded points the run gathered from, every contributing scan together. */
  readonly loadedPointCount: number;
  /** Present when a clip box limited the run. */
  readonly clip: AnalysedClip | null;
  /** What the run's class shares are of, in plain words; null when not known. */
  readonly sharePhrase: string | null;
}

/**
 * The run's own point basis when it read more or other than the active scan
 * as loaded: other scans, or a clip box's share. Null when the run read the
 * active scan alone, unclipped, or was a drawn-area run; the active scan's own
 * figures then stand. `activePointCount` is the active scan's loaded count, or
 * null when it has none (a stream), which leaves an unclipped run as it was.
 */
export function runPointBasis(
  frame: { readonly gatheredPointCount?: number; readonly analysedBasis?: AnalysedBasis } | null | undefined,
  activePointCount: number | null,
): RunPointBasis | null {
  if (!frame || frame.analysedBasis?.area) return null;
  const clip = frame.analysedBasis?.clip ?? null;
  const loaded = clip?.total ?? frame.gatheredPointCount;
  if (loaded == null || !Number.isFinite(loaded)) return null;
  if (!clip && (activePointCount == null || loaded === activePointCount)) return null;
  const analysed = frame.analysedBasis?.analysedPointCount;
  return {
    loadedPointCount: loaded,
    clip,
    sharePhrase: analysed != null && analysed > 0 ? `the ${fmt(analysed)} points this run analysed` : null,
  };
}
