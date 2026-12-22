/**
 * stockpileResult.ts — the one canonical result of a lasso volume.
 *
 * The lasso record stores the area-weighted grid's figure, with the
 * point-sample cut and fill kept beside it as a labelled cross-check; a
 * withheld grid is saved as withheld, with no grid number. The measured
 * accuracy of both estimators is in ledger L05. {@link buildStockpileResult} builds that
 * record once, stamped with {@link STOCKPILE_RESULT_SCHEMA}; the toast line is
 * formatted from it ({@link stockpileResultHeadline}), and the saved
 * measurement, the session file, the CSV and GeoJSON, the findings report and
 * the evidence stamp all read the same object afterwards. Nothing downstream
 * recomputes it, and a record saved under an older method or schema is read
 * as saved.
 *
 * Lives in the lazy stockpile chunk (loaded through `loadStockpilePresenter`),
 * so none of it lands in the startup shell.
 */
import { formatVolumeNumber } from './format';
import type { VolumeRecord, VolumeWithheldCounts } from './types';
import { reducedSampleClause } from './types';
import { capConfidenceByCoverage } from './measureDerivations';
import { noiseExcludedClause } from '../../terrain/ground/classificationFilter';

/** Shape version of a lasso result built here. Bump when its fields change meaning. */
export const STOCKPILE_RESULT_SCHEMA = 1;

/**
 * What {@link withStockpileGrid} needs from the area-weighted grid.
 * Structurally compatible with `StockpileAreaGridView`, which the caller
 * passes.
 */
export interface StockpileGridFigure {
  /** id@version of the grid estimator. */
  readonly method: string;
  readonly authority: 'measured' | 'preview' | 'withheld';
  readonly reason: string;
  /** Native render/source linear units cubed — same contract as VolumeRecord. */
  readonly fillNative: number;
  readonly cutNative: number;
  readonly netNative: number;
  /** Measured, interpolated and excluded footprint shares of the grid, 0..1. */
  readonly supportFraction?: number;
  readonly interpolatedFraction?: number;
  readonly excludedFraction?: number;
  /** Spread of the lowest-ground base, native vertical units. */
  readonly baseUncertaintyNative?: number;
  /** Equal-area base minus the base, native vertical units, when density moves it materially. */
  readonly equalAreaBaseOffset?: number;
}

/**
 * The area-weighted grid becomes the canonical figure for a LASSO
 * `VolumeRecord`. `record` is the point-sample record `deriveVolumeRecord`
 * already built for the same lasso; `grid` is `null` when the grid could not
 * be evaluated at all (no band loaded, a degenerate footprint) — the
 * point-sample record then passes through exactly as it was, which is also
 * what the hand-drawn polygon Volume tool gets by never calling this at all
 * (only the lasso record switches).
 *
 * When a grid figure exists, its numbers become `fill`/`cut`/`net` and
 * `method`; the point-sample numbers this record already carried move to
 * `crossCheck` under their own tag rather than being dropped.
 * A withheld grid clears `fill`/`cut`/`net` outright and keeps no
 * cross-check either: the footprint the grid refused is the same footprint
 * the point sample covers, so no surface shows a number for it.
 */
export function withStockpileGrid(
  record: VolumeRecord,
  grid: StockpileGridFigure | null,
): VolumeRecord {
  if (!grid) return record;
  const { fill, cut, net, method } = record;
  // Total function: a record with no point-sample figure or no estimator tag
  // (never true on the live path, which always supplies both) has nothing to
  // move into `crossCheck`, so it is returned unenriched rather than guessed at.
  if (fill === undefined || cut === undefined || net === undefined || method === undefined) {
    return record;
  }
  const enriched: VolumeRecord = {
    ...record,
    method: grid.method,
    gridAuthority: grid.authority,
    gridAuthorityReason: grid.reason,
    ...(grid.authority === 'withheld' ? {} : { crossCheck: { fill, cut, net, method } }),
  };
  // The shares the canonical figure stands on are the grid's own.
  if (grid.supportFraction !== undefined) enriched.coverageFraction = grid.supportFraction;
  if (grid.interpolatedFraction !== undefined) enriched.interpolatedFraction = grid.interpolatedFraction;
  if (grid.excludedFraction !== undefined) enriched.excludedFraction = grid.excludedFraction;
  if (grid.baseUncertaintyNative !== undefined && Number.isFinite(grid.baseUncertaintyNative)) enriched.baseUncertainty = grid.baseUncertaintyNative;
  // The confidence tier answers to the shares the record now reports: the
  // same coverage caps the point-sample record had, re-applied to the grid's.
  enriched.confidence = capConfidenceByCoverage(enriched.confidence, enriched);
  if (grid.interpolatedFraction !== undefined && grid.interpolatedFraction > 0.25) enriched.confidence = 'low';
  if (grid.authority === 'withheld') {
    delete enriched.fill;
    delete enriched.cut;
    delete enriched.net;
  } else {
    enriched.fill = grid.fillNative;
    enriched.cut = grid.cutNative;
    enriched.net = grid.netNative;
    if (grid.equalAreaBaseOffset !== undefined) enriched.equalAreaBaseOffset = grid.equalAreaBaseOffset;
  }
  return enriched;
}

/**
 * Build the canonical lasso result: the point-sample record switched to the
 * grid (or left as it is when the grid could not be evaluated), with the
 * input counts and the schema version attached.
 */
export function buildStockpileResult(
  pointSample: VolumeRecord,
  grid: StockpileGridFigure | null,
  withheld: VolumeWithheldCounts | undefined,
): VolumeRecord {
  const record: VolumeRecord = { ...withStockpileGrid(pointSample, grid), resultSchema: STOCKPILE_RESULT_SCHEMA };
  if (withheld) record.withheld = { ...withheld };
  return record;
}

const m3 = (n: number, vol: number): string => `${formatVolumeNumber(n * vol)} m³`;

/**
 * The toast's volume clause, read from the result. `vol` is the native→m³
 * factor (linear² · vertical). A grid figure leads, the point-sample net
 * follows as the cross-check; a withheld grid prints no grid number at all.
 */
export function stockpileResultHeadline(r: VolumeRecord, vol: number): string {
  const cc = r.gridAuthority === 'withheld' ? undefined : r.crossCheck;
  let head: string;
  if (r.fill !== undefined && r.cut !== undefined && r.net !== undefined) {
    head = `Volume · fill ${m3(r.fill, vol)} · cut ${m3(r.cut, vol)} · net ${m3(r.net, vol)}`;
    if (r.gridAuthority) {
      head += r.gridAuthority === 'preview'
        ? ` (area-weighted grid, PREVIEW: ${r.gridAuthorityReason})`
        : ' (area-weighted grid)';
    }
  } else {
    head = `Volume withheld (${r.gridAuthorityReason || 'insufficient observations'})`;
  }
  if (cc) head += ` · cut-fill cross-check fill ${m3(cc.fill, vol)} · cut ${m3(cc.cut, vol)} · net ${m3(cc.net, vol)}`;
  return head + withheldClause(r.withheld);
}

/**
 * ` · N Withheld points excluded`, ` · Withheld flags unavailable`, or `''`,
 * followed by ` · N noise points (classes 7, 18) excluded` when any were.
 */
export function withheldClause(w: VolumeWithheldCounts | undefined): string {
  if (!w) return '';
  const noise = noiseExcludedClause(w.noiseExcluded);
  const tail = noise ? ` · ${noise}` : '';
  if (w.exclusionUnavailable) return ` · ${reducedSampleClause(w)}${tail}`;
  if (w.excluded === 'unknown') return ' · Withheld flags unavailable' + tail;
  return (w.excluded > 0 ? ` · ${w.excluded.toLocaleString('en-US')} Withheld points excluded` : '') + tail;
}
