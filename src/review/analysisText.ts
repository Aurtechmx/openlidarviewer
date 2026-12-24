/**
 * analysisText.ts: the lines that state a structured record, for the author's
 * inclusion preview and for the review panel. Both show the same lines, so the
 * author reads what the recipient reads.
 *
 * Pure: no DOM.
 */
import type { Basis } from '../process/runRecord';
import type { AccuracyStats } from '../validation/checkpointAccuracy';
import type { CheckpointSummaryRecord } from '../validation/checkpointExport';
import { FINDING_REASON, type TerrainFindingPayload } from '../terrain/inspection/findingRecord';
import type { AnalysisKind, AnalysisRecord, ZoneHeights, ZoneSummaryPayload } from './analysisRecords';

export const ANALYSIS_KIND_LABEL: Readonly<Record<AnalysisKind, string>> = {
  'terrain-finding': 'Terrain record',
  'checkpoint-summary': 'Checkpoint summary',
  'zone-summary': 'Zone summary',
};

const n = (v: number): string => v.toLocaleString('en-US');
const f = (v: number | null): string => (v === null ? 'n/a' : v.toFixed(3));

const REASON_TEXT: Readonly<Record<string, string>> = {
  'unknown-usage': 'a line with an independent ID states a usage that cannot be read',
  leakage: 'an independent ID is also listed with another usage',
  'duplicate-id': 'an independent ID repeats',
  insufficient: 'there are fewer than 20 checkpoints',
  'no-valid-residuals': 'no checkpoint has a height',
  'no-checkpoints': 'there are no independent checkpoints on the terrain',
  'tolerance-not-set': 'no tolerance was given',
  'every-height-measured': 'every checkpoint with a height is on a measured cell',
  'invalid-reference-sigma': 'a reference uncertainty cannot be read',
};
const why = (reason: string | null): string => (reason === null ? 'no reason recorded' : (REASON_TEXT[reason] ?? reason));

function referenceText(s: AccuracyStats, u: string): string {
  const k = n(s.referenceUncertaintyCount);
  const stated = {
    'none-stated': 'No reference uncertainty stated.',
    established: `Reference uncertainty stated for all ${n(s.n)}, RMS ${f(s.referenceRmse)} ${u}.`,
    partial: `Reference uncertainty stated for ${k} of ${n(s.n)}, so no RMS of it is given.`,
    'not-established': `Reference uncertainty stated with a meaning that gives no standard deviation; ${k} of ${n(s.n)} state a usable one.`,
  }[s.referenceUncertaintyState];
  return s.combinedRmse === null ? stated : `${stated} RMSE combined with it: ${f(s.combinedRmse)} ${u} (${s.uncertaintyCombinationId}).`;
}

function statsText(s: AccuracyStats, u: string, ciZ: number): string {
  return `RMSE ${f(s.rmse)} ${u}, mean ${f(s.bias)} ${u}, median (nearest rank) ${f(s.medianResidual)} ${u}, NMAD ${f(s.nmad)} ${u}, `
    + `90th percentile of |difference| ${f(s.p90AbsResidual)} ${u}, 95th percentile of |difference| ${f(s.p95AbsResidual)} ${u}, largest |difference| ${f(s.maxAbsResidual)} ${u}. `
    + `Mean between ${f(s.biasCiLower)} and ${f(s.biasCiUpper)} ${u} (${ciZ} standard errors of ${f(s.standardError)} ${u} each way, taking the checkpoints as independent). ${referenceText(s, u)}`;
}

/** The counts and figures of a checkpoint summary. */
export function checkpointSummaryText(p: CheckpointSummaryRecord): string[] {
  const c = p.counts;
  const u = p.unit;
  const out = [
    `Checkpoints: ${n(c.total)}. Not read: ${n(c.rejected)}. Outside the terrain: ${n(c.outside)}. Not declared independent: ${n(c.otherInGrid)}.`,
    `Declared independent on the terrain: ${n(c.declaredInGrid)}. With a height: ${n(c.returnedDeclared)} (${n(c.measured)} on measured cells, ${n(c.interpolated)} on interpolated cells). No height: ${n(c.missingDeclared)}.`,
    c.withinTolerance !== null ? `Within ±${p.tolerance} ${u}: ${n(c.withinTolerance)} of ${n(c.declaredInGrid)}.` : `No share within the tolerance: ${why(p.toleranceStatus.reason)}.`,
  ];
  const a = p.accuracy;
  if (a === null) out.push(`No accuracy figure: ${why(p.accuracyStatus.reason)}.`);
  else {
    out.push(`Terrain minus survey over ${n(a.pooled.n)} checkpoints: ${statsText(a.pooled, u, a.ciZ)}`);
    const strata = (list: typeof a.strata, where: string): void => {
      if (list.length === 1 && list[0]!.stratum === 'unstratified') return;
      for (const s of list) out.push(`${s.stratum}${where} (${n(s.stats.n)}): ${s.status === 'reported' ? statsText(s.stats, u, a.ciZ) : 'fewer than 20 checkpoints, no figure.'}`);
    };
    strata(a.strata, '');
    const m = a.measuredOnly;
    out.push(m.pooled ? `Over the ${n(m.pooled.n)} checkpoints on measured cells only: ${statsText(m.pooled, u, a.ciZ)}` : `No separate figure over measured cells: ${why(m.reason)}.`);
    strata(m.strata, ', measured cells');
  }
  out.push(`Coordinate system: ${p.crs}. Unit: ${u}.`);
  return out;
}

function findingText(p: TerrainFindingPayload): string[] {
  const [l1, l2, l3] = p.levelCounts;
  return [
    `Reason: ${FINDING_REASON[p.reasonCode]!}.`,
    `${n(p.measured + p.interpolated)} cells: ${n(l1)} at level 1, ${n(l2)} at level 2, ${n(l3)} at level 3. ${n(p.measured)} measured, ${n(p.interpolated)} interpolated.`,
    p.maxResidual === null ? 'No reconstruction residual recorded.' : `Largest reconstruction residual: ${f(p.maxResidual)} ${p.zUnit!}.`,
    `Grid columns ${p.bounds[0]} to ${p.bounds[2]}, rows ${p.bounds[1]} to ${p.bounds[3]} from the south. Selected cell: column ${p.focusCell[0]}, row ${p.focusCell[1]}. Lowest cell number of the group: ${p.componentKey}.`,
    p.sensitivityIncluded ? 'Model sensitivity was part of the level.' : 'Model sensitivity was not part of the level.',
  ];
}

function zoneText(p: ZoneSummaryPayload): string[] {
  const line = (what: string, h: ZoneHeights): string =>
    h.count === 0 ? `${what}: none.` : `${what} (${n(h.count)} cells): ${f(h.min)} to ${f(h.max)} ${p.units}, mean ${f(h.mean)} ${p.units}.`;
  return [
    `Zone ID: ${p.zoneId}.`,
    `Cells selected by their centre: ${n(p.selected)}. Measured: ${n(p.measured)}. Interpolated: ${n(p.interpolated)}. No height: ${n(p.missing)}.`,
    line('All heights', p.allValid),
    line('Measured heights', p.measuredOnly),
  ];
}

const COVERAGE: Readonly<Record<Basis['coverage'], string>> = {
  full: 'Full read of the source',
  sampled: 'A sample of the source',
  'resident-only': 'The loaded part of a streamed source',
  partial: 'A truncated file',
};

/** A read inside an area records its coverage as 'sampled', being part of the scan; the parts read say whether the area was read in full. */
function basisText(b: Basis): string {
  const declared = b.declared === null ? '' : ` of ${n(b.declared)}`;
  const points = `Points analysed: ${n(b.analysed)}${declared}.`;
  if (!b.area) return `${points} ${COVERAGE[b.coverage]}.`;
  const read = b.area.complete ? 'complete' : `${n(b.area.readNodes)} of ${n(b.area.requiredNodes)} parts read`;
  // Every point of the area can be used, so an area is not called a sample.
  const rest = b.coverage === 'full' || b.coverage === 'sampled' ? '' : ` ${COVERAGE[b.coverage]}.`;
  return `${points} Read inside a selected area, ${read}${b.area.pastSource ? ', reaching past the scan' : ''}.${rest}`;
}

/** What a record holds that its lines do not print. */
function alsoHolds(r: AnalysisRecord): string {
  const area = r.basis.area ? 'a SHA-256 of the area read, ' : '';
  if (r.kind === 'checkpoint-summary') return `It also holds these figures unrounded, the ID of the comparison, the ID of the terrain grid, ${area}and a SHA-256 of the settings and checkpoints.`;
  if (r.kind === 'terrain-finding') return `It also holds these figures unrounded, the ID of the terrain grid, ${area}and a SHA-256 of the settings.`;
  return `It also holds these figures unrounded, the ID of the terrain grid, a SHA-256 of the zone outline, a SHA-256 of the area receipt, ${area}and a SHA-256 of the settings.`;
}

function payloadLines(r: AnalysisRecord): string[] {
  if (r.kind === 'checkpoint-summary') return checkpointSummaryText(r.payload);
  return r.kind === 'terrain-finding' ? findingText(r.payload) : zoneText(r.payload);
}

/** Every line that states a record: its payload, then its basis, method, warnings and what it holds unprinted. */
export function analysisRecordLines(r: AnalysisRecord): string[] {
  return [...payloadLines(r), basisText(r.basis), `Method: ${r.method.id}, version ${r.method.version}.`, ...r.warnings, alsoHolds(r)];
}
