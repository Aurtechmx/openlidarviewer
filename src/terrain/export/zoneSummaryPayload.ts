/**
 * zoneSummaryPayload.ts: a zone summary as a review package's `zone-summary`
 * record, version 1, holds it: a closed set of plain fields that name the
 * outline, the grid and the area receipt by digest.
 *
 * Pure: no DOM, no I/O.
 */
import type { Coverage } from '../../process/ProcessPlan';
import { canonicalJson } from '../../canonicalHash';
import { ZONE_RULE, ZONE_SUMMARY_METHOD, type ZoneSummary } from '../ground/zoneSummary';
import type { AnalysedBasis } from './analysedBasis';
import { sha256Hex } from './sha256';

export interface ZoneSummaryPayload extends ZoneSummary {
  readonly zoneId: string;
  readonly geometrySha256: string;
  readonly gridId: string;
  readonly rule: typeof ZONE_RULE;
  readonly coverage: Coverage;
  /** Whether every point of the area was read. */
  readonly complete: boolean;
  /** Whether the outline reaches past the scan. */
  readonly pastSource: boolean;
  readonly units: string;
  readonly methodVersion: number;
  readonly receiptSha256: string;
}

const sha = (value: unknown): string => sha256Hex(new TextEncoder().encode(canonicalJson(value)));

/** SHA-256 of an outline on the scan's grid with the edge tolerance its points and cells were tested at. */
export function zoneGeometrySha256(ring: ReadonlyArray<readonly [number, number]>, edgeTolerance: number): string {
  return sha({ ring, edgeTolerance });
}

export interface ZonePayloadInput {
  readonly summary: ZoneSummary;
  /** The basis of the terrain result; it must be of an area. */
  readonly basis: Pick<AnalysedBasis, 'coverage' | 'area'>;
  /** The grid's `gridIdentity`. */
  readonly gridId: string;
  readonly units: string;
  /** SHA-256 of the area receipt's bytes. */
  readonly receiptSha256: string;
}

export function zoneSummaryPayload({ summary, basis, gridId, units, receiptSha256 }: ZonePayloadInput): ZoneSummaryPayload {
  const { area } = basis;
  if (!area) throw new Error('A zone summary needs terrain read from an area.');
  const geometrySha256 = zoneGeometrySha256(area.polygon, area.edgeTolerance);
  return {
    zoneId: `zone-${geometrySha256.slice(0, 16)}`,
    geometrySha256,
    gridId,
    rule: ZONE_RULE,
    selected: summary.selected,
    measured: summary.measured,
    interpolated: summary.interpolated,
    missing: summary.missing,
    validFraction: summary.validFraction,
    allValid: summary.allValid,
    measuredOnly: summary.measuredOnly,
    coverage: basis.coverage,
    complete: area.complete,
    pastSource: area.pastSource,
    units,
    methodVersion: ZONE_SUMMARY_METHOD.version,
    receiptSha256,
  };
}
