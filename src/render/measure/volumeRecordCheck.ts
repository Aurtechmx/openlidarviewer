/**
 * volumeRecordCheck.ts
 *
 * The one check a stored Volume record must pass before its cut, fill and net
 * are shown, exported or saved again as figures. A session file is outside
 * the app's control: it can carry a negative fill, a net that is not fill
 * minus cut, a share outside 0..1, footprint shares that do not partition the
 * footprint, no observed support, more interpolation than the live rule
 * allows, a saved area that is not its ring's, or a footprint that crosses
 * itself. None of those can be a measured result, so such a record keeps the
 * measurement and its reference height but has its figures withheld with the
 * reason. The saved numbers are kept under `withheldFigures` for recovery
 * only. A record that stands is put on the tier the live calculation would
 * have given it (`withLiveSupportTier`).
 *
 * Session import runs it once per restored record; the exporters run it again
 * on the footprint they export, so a record drawn live over a ring that is no
 * simple plan polygon is withheld the same way.
 */

import type { Vec3 } from '../navMath';
import { areaRingVerdict, type AreaRingReason, type AreaRingVerdict } from './areaValidity';
import type { MeasureUnitFrame, VolumeRecord, WithheldVolumeFigures } from './types';
import {
  capConfidenceByCoverage, type CoverageShares,
  EXTENT_MEASURED_MIN, EXTENT_PREVIEW_MIN, EXTENT_PREVIEW_REASON, EXTENT_REFUSED_REASON,
  INTERPOLATED_LOW_CONFIDENCE, INTERPOLATED_WITHHOLD, NO_USABLE_COVERAGE_REASON,
  interpolatedPreviewReason, interpolationVerdict, limitSharePercent, sharePercent,
} from './volumeSupportRules';

/** Relative tolerance for `net` against `fill - cut`, scaled by the largest of the three. */
export const VOLUME_NET_RELATIVE_TOLERANCE = 1e-6;
/**
 * How far observed + interpolated + excluded may sit from 1. The live grid
 * partitions the footprint into those three, so the sum is 1 up to clipping
 * round-off; half a percentage point leaves room for that and no more.
 */
export const VOLUME_SHARE_SUM_TOLERANCE = 0.005;
/** Relative tolerance for a saved footprint area against the area of its ring. */
export const VOLUME_AREA_RELATIVE_TOLERANCE = 1e-3;

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Why a fill/cut/net triple cannot be a cut-fill result, or undefined when it can. */
function tripleProblem(fill: number, cut: number, net: number, what: string): string | undefined {
  if (cut < 0) return `${what} cut is below zero`;
  if (fill < 0) return `${what} fill is below zero`;
  const scale = Math.max(Math.abs(fill), Math.abs(cut), Math.abs(net));
  if (Math.abs(net - (fill - cut)) > VOLUME_NET_RELATIVE_TOLERANCE * scale + 1e-12) {
    return `${what} net is not fill minus cut`;
  }
  return undefined;
}

const SHARES = [
  ['coverageFraction', 'covered share'],
  ['interpolatedFraction', 'interpolated share'],
  ['excludedFraction', 'excluded share'],
] as const;

/**
 * Why a saved record's measurement fields cannot stand, or undefined when
 * they can: the reference height must be a number, and the footprint area,
 * point count and point density numbers of zero or more. Session import only;
 * a record built by the app always has them.
 */
export function volumeFieldsProblem(v: Readonly<Record<string, unknown>> | VolumeRecord): string | undefined {
  const r = v as Readonly<Record<string, unknown>>;
  if (!finite(r.referenceZ)) return 'saved reference height is not a number';
  if (!finite(r.footprintArea) || r.footprintArea < 0) return 'saved footprint area is not a number of zero or more';
  if (!finite(r.pointsInPolygon) || r.pointsInPolygon < 0) return 'saved point count is not a number of zero or more';
  const density = r.densityNative ?? r.density;
  if (density !== undefined && (!finite(density) || density < 0)) return 'saved point density is not a number of zero or more';
  return undefined;
}

/**
 * Why a stored volume record's figures cannot stand, or undefined when they
 * can: cut and fill of zero or more, net equal to fill minus cut within a
 * relative tolerance, shares within 0..1, and the same for a cross-check.
 * Reads either a raw JSON object or a parsed record. Figures the record does
 * not carry are not checked; a figure it does carry must be usable.
 */
export function volumeFiguresProblem(v: Readonly<Record<string, unknown>> | VolumeRecord): string | undefined {
  const r = v as Readonly<Record<string, unknown>>;
  const present = (['fill', 'cut', 'net'] as const).filter((k) => r[k] !== undefined && r[k] !== null);
  if (present.length > 0) {
    if (present.length < 3 || !finite(r.fill) || !finite(r.cut) || !finite(r.net)) {
      return 'saved cut, fill and net are incomplete';
    }
    const p = tripleProblem(r.fill, r.cut, r.net, 'saved');
    if (p) return p;
  }
  for (const [key, label] of SHARES) {
    const s = r[key];
    if (typeof s === 'number' && !(Number.isFinite(s) && s >= 0 && s <= 1)) return `saved ${label} is outside 0 to 1`;
  }
  const cc = r.crossCheck;
  if (isObj(cc) && finite(cc.fill) && finite(cc.cut) && finite(cc.net)) {
    const p = tripleProblem(cc.fill, cc.cut, cc.net, 'saved cross-check');
    if (p) return p;
  }
  if (present.length > 0 && r.gridAuthority !== 'withheld') return volumeSupportProblem(r);
  return undefined;
}


/**
 * The method ids whose observed, interpolated and excluded shares partition
 * the footprint, and the version each starts at. A record of an earlier
 * version, or of another method, carries no partition: its shares are judged
 * one by one as saved and none is inferred.
 */
const PARTITION_SINCE: ReadonlyMap<string, number> = new Map([
  ['olv.volume.stockpile', 3],
  ['olv.volume.stockpile-area-grid', 4],
]);
/** The lasso grid's bare id: a record of it follows the lasso tiers even without a saved tier. */
const GRID_METHOD_ID = 'olv.volume.stockpile-area-grid';

/** Lasso grid reason when the saved shares cannot show the footprint fully covered. */
export const SHARES_INCOMPLETE_REASON = 'coverage shares incomplete';
/** Lasso grid reason when a grid record was saved without its tier. */
export const TIER_MISSING_REASON = 'saved coverage tier missing';

/** Snap an inferred share to 1e-9 so it compares as the saved share would. */
const snap = (x: number): number => Math.min(1, Math.max(0, Math.round(x * 1e9) / 1e9));

/** How a record's shares are read: whether they partition, and whether the lasso tiers apply. */
interface ShareRules {
  readonly partition: boolean;
  readonly lasso: boolean;
  /** The record names the lasso grid method of a version with a partition. */
  readonly gridMethod: boolean;
}

function shareRules(r: Readonly<Record<string, unknown>>): ShareRules {
  const method = typeof r.method === 'string' ? r.method : '';
  const at = method.lastIndexOf('@');
  const id = at > 0 ? method.slice(0, at) : '';
  const version = at > 0 ? Number(method.slice(at + 1)) : NaN;
  const since = PARTITION_SINCE.get(id);
  const partition = since !== undefined && Number.isInteger(version) && version >= since;
  const gridMethod = partition && id === GRID_METHOD_ID;
  return { partition, lasso: r.gridAuthority !== undefined || gridMethod, gridMethod };
}

/**
 * Whether a record's method partitions the footprint into observed,
 * interpolated and excluded shares (a cut-fill record from
 * v3 of `olv.volume.stockpile` on, or a lasso grid record of a version with a
 * partition).
 */
export function volumeMethodHasShares(method: unknown): boolean {
  return shareRules({ method }).partition;
}

/** What a record's shares allow: withheld with a reason, or standing with a confidence and tier cap. */
interface ShareDecision {
  readonly problem?: string;
  readonly lowConfidence: boolean;
  /** Set when a lasso figure saved as measured must be a preview, with the reason. */
  readonly previewReason?: string;
  /**
   * The coverage the confidence tier is capped by, as the live calculation
   * caps it: the saved or completed shares, or, when the rest of the
   * footprint is open, the most coverage any split of it allows.
   */
  readonly coverage?: CoverageShares;
}

/**
 * The live rules on the shares given; a share left undefined is not checked.
 * Used on a complete partition, on a partition with its third share
 * inferred, and on the shares of a record with no partition as saved.
 */
function sharesVerdict(o: number | undefined, i: number | undefined, e: number | undefined, lasso: boolean): ShareDecision {
  if ((o !== undefined && o <= 0) || (e !== undefined && e >= 1)) return { problem: NO_USABLE_COVERAGE_REASON, lowConfidence: true };
  if (i !== undefined) {
    const v = interpolationVerdict(i);
    if (v.verdict === 'withheld') return { problem: v.reason ?? 'too much of the footprint interpolated', lowConfidence: true };
  }
  if (lasso && e !== undefined && 1 - e < EXTENT_PREVIEW_MIN) return { problem: EXTENT_REFUSED_REASON, lowConfidence: true };
  const lowConfidence = i !== undefined && interpolationVerdict(i).verdict === 'low-confidence';
  let previewReason: string | undefined;
  if (lasso && e !== undefined && 1 - e < EXTENT_MEASURED_MIN) previewReason = EXTENT_PREVIEW_REASON;
  else if (lasso && lowConfidence) previewReason = interpolatedPreviewReason(i!);
  return { lowConfidence, ...(previewReason ? { previewReason } : {}) };
}

/**
 * The decision a record's shares support under the live calculation's rules.
 *
 * For a method whose shares partition the footprint, a missing share is not
 * read as absent evidence. With two shares saved the third is their remainder
 * and the record is judged as if it carried it. With one or none saved, the
 * record stands only if some split of the rest of the footprint meets every
 * limit (at most 50% interpolated and, on a lasso grid, at most 40% outside
 * the scan); a lasso figure then stands as a preview at most, since the saved
 * shares cannot show full coverage, and is low confidence when every such
 * split interpolates more than 25%. A record whose method has no partition is
 * judged on the shares it carries, one by one.
 */
function shareDecision(r: Readonly<Record<string, unknown>>): ShareDecision {
  const rules = shareRules(r);
  const cov = finite(r.coverageFraction) ? r.coverageFraction : undefined;
  const interp = finite(r.interpolatedFraction) ? r.interpolatedFraction : undefined;
  const excl = finite(r.excludedFraction) ? r.excludedFraction : undefined;
  const known = [cov, interp, excl].filter((x): x is number => x !== undefined);
  const judged = (o: number | undefined, i: number | undefined, e: number | undefined): ShareDecision =>
    ({ ...sharesVerdict(o, i, e, rules.lasso), coverage: { coverageFraction: o, excludedFraction: e } });
  if (!rules.partition || known.length === 3) return judged(cov, interp, excl);
  if (known.length === 2) {
    const rest = snap(1 - known[0] - known[1]);
    return judged(cov ?? rest, interp ?? rest, excl ?? rest);
  }
  // One share that leaves no more than the sum tolerance for the other two.
  // A saved observed share leaves nothing interpolated or excluded. A saved
  // interpolated or excluded share leaves the remainder observed, not zero:
  // 99.6% excluded with 0.4% observed is a figure the live tool can stand on.
  if (known.length === 1 && 1 - known[0] <= VOLUME_SHARE_SUM_TOLERANCE) {
    const observed = cov ?? snap(1 - known[0]);
    return judged(observed, interp ?? 0, excl ?? 0);
  }
  // The rest of the footprint is open: the coverage cap takes the best split.
  const coverage: CoverageShares = cov !== undefined || excl !== undefined
    ? { coverageFraction: cov, excludedFraction: excl }
    : interp !== undefined ? { coverageFraction: 1 - interp } : {};
  const given = { ...sharesVerdict(cov, interp, excl, rules.lasso), coverage };
  if (given.problem) return given;
  if (!rules.lasso) return given;
  // Lasso grid, one or no share saved. Only the observed share bounds the rest:
  // a saved interpolated share leaves the remainder observed, and a saved
  // excluded share leaves it observed too.
  const maxOutside = 1 - EXTENT_PREVIEW_MIN;
  let lowConfidence = given.lowConfidence;
  if (cov !== undefined) {
    const rest = 1 - cov;
    if (rest > INTERPOLATED_WITHHOLD + maxOutside + 1e-9) {
      return {
        problem: `saved coverage shares incomplete: ${limitSharePercent(cov, [[10, true]])} observed leaves ${limitSharePercent(rest, [[90, true]])} of the footprint unaccounted for, more than the 50% interpolated and 40% outside the scan a figure may have`,
        lowConfidence: true,
      };
    }
    if (Math.max(0, rest - maxOutside) > INTERPOLATED_LOW_CONFIDENCE + 1e-9) lowConfidence = true;
  }
  return { lowConfidence, previewReason: given.previewReason ?? SHARES_INCOMPLETE_REASON, coverage };
}

/**
 * Why a record that carries cut, fill and net has no support for them under
 * the live calculation's own rules, or undefined when it has:
 *
 * - the observed, interpolated and excluded shares are fractions of the
 *   footprint that partition it, so all three together must add up to 1 and
 *   any two to no more than 1;
 * - no point in the footprint, no observed share, or the whole footprint
 *   excluded: no usable coverage, as `deriveVolumeRecord` withholds it;
 * - more than 50% interpolated: withheld, as `interpolationVerdict` says
 *   (exactly 50% stands);
 * - a lasso grid record (one with `gridAuthority`, or one whose method is the
 *   lasso grid) with less than 60% of its footprint inside the scanned
 *   extent: withheld, as `stockpileAuthority` refuses it.
 *
 * Missing shares are read by {@link shareDecision}. Shares outside 0..1 are
 * reported by {@link volumeFiguresProblem} before this runs.
 */
function volumeSupportProblem(r: Readonly<Record<string, unknown>>): string | undefined {
  const known = [r.coverageFraction, r.interpolatedFraction, r.excludedFraction].filter(finite);
  const sum = known.reduce((a, b) => a + b, 0);
  if (known.length === 3 && Math.abs(sum - 1) > VOLUME_SHARE_SUM_TOLERANCE) {
    return `saved observed, interpolated and excluded shares add up to ${sharePercent(sum)} of the footprint, not 100%`;
  }
  if (known.length === 2 && sum > 1 + VOLUME_SHARE_SUM_TOLERANCE) {
    return `saved footprint shares add up to ${sharePercent(sum)} of the footprint, more than 100%`;
  }
  if (finite(r.pointsInPolygon) && r.pointsInPolygon <= 0) return NO_USABLE_COVERAGE_REASON;
  return shareDecision(r).problem;
}

/**
 * `rec` under the live calculation's lower tiers: a figure that stands but
 * that the live calculation would have marked down is marked down the same
 * way. More than 25% interpolated makes it low confidence, and the observed
 * share caps the confidence as `capConfidenceByCoverage` caps a live record
 * (below 50% low, below 80% at most medium); a lasso grid
 * record saved as measured becomes a preview when less than 90% of its
 * footprint lies inside the scanned extent ('footprint gaps'), failing that
 * when more than 25% is interpolated, and failing that when its saved shares
 * cannot show full coverage. A record of the lasso grid method saved with no
 * tier gets the preview tier. Missing shares are read as
 * {@link shareDecision} reads them. Only ever lowers; a record with no
 * figures, or one already at or below these tiers, is returned as it is.
 */
export function withLiveSupportTier(rec: VolumeRecord): VolumeRecord {
  if (rec.gridAuthority === 'withheld' || rec.fill === undefined || rec.cut === undefined || rec.net === undefined) return rec;
  const r = rec as unknown as Readonly<Record<string, unknown>>;
  const d = shareDecision(r);
  let out = rec;
  if (d.lowConfidence && out.confidence !== 'low') out = { ...out, confidence: 'low' };
  const capped = d.coverage ? capConfidenceByCoverage(out.confidence, d.coverage) : out.confidence;
  if (capped !== out.confidence) out = { ...out, confidence: capped };
  if (out.gridAuthority === 'measured' && d.previewReason) {
    out = { ...out, gridAuthority: 'preview', gridAuthorityReason: d.previewReason };
  } else if (out.gridAuthority === undefined && shareRules(r).gridMethod) {
    out = { ...out, gridAuthority: 'preview', gridAuthorityReason: d.previewReason ?? TIER_MISSING_REASON };
  }
  return out;
}

/** Plan area of a ring along `up` (unit), in the ring's own units squared. */
function planRingArea(points: readonly Vec3[], up: Vec3): number {
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    x += a[1] * b[2] - a[2] * b[1];
    y += a[2] * b[0] - a[0] * b[2];
    z += a[0] * b[1] - a[1] * b[0];
  }
  return Math.abs(x * up[0] + y * up[1] + z * up[2]) / 2;
}

/**
 * Why a record's saved footprint area cannot be the area of the ring it is
 * stored with, or undefined when it can (or there is nothing to compare).
 * Both are in the same native units squared on the plane normal to `up`, so
 * a stale or migrated cache is caught without any unit conversion. Only a
 * record that carries figures is judged; the figures were integrated over
 * the saved area, so they need recomputing over the ring.
 */
export function volumeFootprintAreaProblem(rec: VolumeRecord, points: readonly Vec3[], up: Vec3): string | undefined {
  if (rec.gridAuthority === 'withheld' || rec.fill === undefined || rec.cut === undefined || rec.net === undefined) return undefined;
  if (!volumeFootprintPlanVerdict(points, up).ok) return undefined;
  const ring = planRingArea(points, up);
  const saved = rec.footprintArea;
  if (!Number.isFinite(ring) || !Number.isFinite(saved)) return 'saved footprint area cannot be checked against its ring, so the volume needs recomputing';
  if (Math.abs(saved - ring) <= VOLUME_AREA_RELATIVE_TOLERANCE * Math.max(saved, ring) + 1e-12) return undefined;
  const n = (a: number): string => Number(a.toPrecision(6)).toString();
  return `saved footprint area ${n(saved)} does not match the ring area ${n(ring)} (native units squared), so the volume needs recomputing`;
}


const FOOTPRINT_PHRASE: Record<AreaRingReason, string> = {
  'self-intersecting': 'crosses itself',
  'zero-area': 'collapses to a line',
  'degenerate-bbox': 'has zero width or depth',
  'non-finite-vertex': 'has an invalid vertex',
  'too-few-vertices': 'has fewer than 3 vertices',
  'non-planar': 'is not a plan ring',
};

/** The withheld reason for a footprint verdict that refused an area. */
export function footprintVolumeReason(v: Extract<AreaRingVerdict, { ok: false }>): string {
  return `footprint ${FOOTPRINT_PHRASE[v.reason]}, so it has no area to integrate over`;
}

/**
 * A Volume footprint's ring verdict in plan: each vertex is projected onto the
 * plane normal to `up`, then given the Area ring verdict. The footprint is a
 * map area, so vertex heights take no part. A vertex whose stored components
 * are not all numbers is non-finite.
 */
export function volumeFootprintPlanVerdict(points: readonly Vec3[], up: Vec3): AreaRingVerdict {
  const plan = points.map((p): Vec3 => {
    if (!p.every((c) => typeof c === 'number')) return [NaN, NaN, NaN];
    const along = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
    return [p[0] - along * up[0], p[1] - along * up[1], p[2] - along * up[2]];
  });
  return areaRingVerdict(plan);
}

/**
 * The finite saved figures of a raw or parsed record, for `withheldFigures`.
 * `withArea` also keeps a `footprintArea`: set when reading back a
 * `withheldFigures` object, which holds one only when the saved area itself
 * was refused; a live record's own area stays on the record.
 */
export function savedVolumeFigures(v: Readonly<Record<string, unknown>> | VolumeRecord, withArea = false): WithheldVolumeFigures {
  const r = v as Readonly<Record<string, unknown>>;
  const out: Record<string, unknown> = {};
  for (const k of ['fill', 'cut', 'net', 'coverageFraction', 'interpolatedFraction', 'excludedFraction'] as const) {
    if (finite(r[k])) out[k] = r[k];
  }
  if (r.gridAuthority === 'measured' || r.gridAuthority === 'preview' || r.gridAuthority === 'withheld') {
    out.gridAuthority = r.gridAuthority;
  }
  if (withArea && finite(r.footprintArea)) out.footprintArea = r.footprintArea;
  const cc = r.crossCheck;
  if (isObj(cc) && finite(cc.fill) && finite(cc.cut) && finite(cc.net) && typeof cc.method === 'string') {
    out.crossCheck = { fill: cc.fill, cut: cc.cut, net: cc.net, method: cc.method };
  }
  return out as WithheldVolumeFigures;
}

/**
 * `rec` with its cut, fill, net, cross-check, coverage shares and equal-area
 * base withheld under `reason`. The measurement's reference height, footprint
 * area, point counts and method stay. `saved` is what to keep for recovery; it defaults
 * to the record's own figures, and a record already holding saved figures
 * keeps those.
 */
export function withheldVolumeRecord(rec: VolumeRecord, reason: string, saved?: WithheldVolumeFigures): VolumeRecord {
  if (rec.gridAuthority === 'withheld' && rec.gridAuthorityReason === reason) return rec;
  const {
    fill: _f, cut: _c, net: _n, crossCheck: _cc,
    coverageFraction: _cv, interpolatedFraction: _i, excludedFraction: _e,
    gridAuthority: _g, gridAuthorityReason: _gr, withheldFigures: prior, equalAreaBaseOffset: _eq,
    ...rest
  } = rec;
  const kept = prior ?? saved ?? savedVolumeFigures(rec);
  return {
    ...rest,
    confidence: 'low',
    gridAuthority: 'withheld',
    gridAuthorityReason: reason,
    ...(Object.keys(kept).length > 0 ? { withheldFigures: kept } : {}),
  };
}

/**
 * A Volume measurement's record as every surface shows it: checked against
 * its own footprint along `up` ({@link checkedVolumeRecord}). Undefined when
 * `m` is no Volume or carries no record.
 */
export function shownVolumeRecord(
  m: { readonly kind: string; readonly points: readonly Vec3[]; readonly volume?: VolumeRecord },
  up: Vec3,
): VolumeRecord | undefined {
  return m.kind === 'volume' && m.volume ? checkedVolumeRecord(m.volume, m.points, up) : undefined;
}

/**
 * `rec` checked against its footprint `points` along `up`: unchanged when its
 * figures are consistent and the footprint is a simple plan ring, otherwise
 * withheld with the reason.
 */
export function checkedVolumeRecord(
  rec: VolumeRecord,
  points: readonly Vec3[],
  up: Vec3,
  options: { readonly checkArea?: boolean } = {},
): VolumeRecord {
  const ring = volumeFootprintPlanVerdict(points, up);
  return ring.ok ? checkedVolumeFigures(rec, points, up, options) : withheldVolumeRecord(rec, footprintVolumeReason(ring));
}

/**
 * `rec` checked over a footprint ring already found to be a simple plan
 * ring: withheld when its figures or their support cannot stand
 * ({@link volumeFiguresProblem}) or, with `checkArea`, when its saved area
 * is not the ring's ({@link volumeFootprintAreaProblem}); otherwise put on
 * the live calculation's tier ({@link withLiveSupportTier}). A stale area is
 * replaced by the ring's own, the saved one kept under
 * `withheldFigures.footprintArea`.
 *
 * The area is checked where a record enters from outside, on session
 * restore. A record the app computes takes its area from the same ring, and
 * a restored one has been checked already, so the display and export paths
 * leave it out.
 */
export function checkedVolumeFigures(
  rec: VolumeRecord,
  points: readonly Vec3[],
  up: Vec3,
  options: { readonly checkArea?: boolean } = {},
): VolumeRecord {
  const figures = volumeFiguresProblem(rec);
  if (figures) return withheldVolumeRecord(rec, figures);
  const area = options.checkArea ? volumeFootprintAreaProblem(rec, points, up) : undefined;
  if (area) {
    const w = withheldVolumeRecord(rec, area);
    return { ...w, footprintArea: planRingArea(points, up), withheldFigures: { ...w.withheldFigures, footprintArea: rec.footprintArea } };
  }
  return withLiveSupportTier(rec);
}

/** Relative tolerance for a stored unit factor against the layer's. */
const VOLUME_UNIT_RELATIVE_TOLERANCE = 1e-9;

/** Metres per horizontal and per vertical unit of a layer. */
export interface VolumeUnitFactors {
  readonly horizontal: number;
  readonly vertical: number;
}

/**
 * The factors a volume on `frame` is read with, or null when there are none:
 * its picks span layers whose frames cannot be combined, or the layer's unit
 * is unknown and its factor of 1 only draws it.
 */
export function volumeUnitFactorsOf(frame: MeasureUnitFrame): VolumeUnitFactors | null {
  if (frame.crossFrameRefusal || frame.heightRefusal || !frame.crsKnown) return null;
  const vertical = frame.verticalUnitToMetres ?? frame.unitToMetres;
  if (!(frame.unitToMetres > 0) || !(vertical > 0)) return null;
  return { horizontal: frame.unitToMetres, vertical };
}

/** `rec` carrying `units` as the factors it was saved under. */
export function withVolumeUnits(rec: VolumeRecord, units: VolumeUnitFactors): VolumeRecord {
  return { ...rec, horizontalUnitToMetres: units.horizontal, verticalUnitToMetres: units.vertical };
}

const factorDiffers = (saved: number | undefined, live: number): boolean =>
  saved !== undefined && Math.abs(saved - live) > VOLUME_UNIT_RELATIVE_TOLERANCE * Math.max(Math.abs(saved), Math.abs(live));

const metres = (f: number): string => `${Number(f.toPrecision(7))} m`;

/**
 * `rec` restored onto a layer read with `live`: withheld with the reason when
 * a stored factor differs from the layer's, otherwise as saved. The stored
 * factors are dropped once compared, so no record is compared twice, and one
 * restored while the layer's unit is unknown is compared when it is known. A
 * record with no stored factor is unchanged.
 */
export function unitCheckedVolumeRecord(rec: VolumeRecord, live: VolumeUnitFactors): VolumeRecord {
  const { horizontalUnitToMetres: savedH, verticalUnitToMetres: savedV, ...compared } = rec;
  if (savedH === undefined && savedV === undefined) return rec;
  const h = factorDiffers(savedH, live.horizontal);
  const v = factorDiffers(savedV, live.vertical);
  if (!h && !v) return compared;
  let reason: string;
  if (h && v) {
    reason = `saved horizontal and vertical units (${metres(savedH!)} and ${metres(savedV!)} per unit) ` +
      `do not match this layer's (${metres(live.horizontal)} and ${metres(live.vertical)} per unit), so the volume needs recomputing`;
  } else {
    const which = h ? 'horizontal' : 'vertical';
    const saved = h ? savedH! : savedV!;
    const current = h ? live.horizontal : live.vertical;
    reason = `saved ${which} unit (${metres(saved)} per unit) does not match this layer's (${metres(current)} per unit), so the volume needs recomputing`;
  }
  return withheldVolumeRecord(compared, reason);
}
