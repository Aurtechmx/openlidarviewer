/**
 * saveFinding.ts: what a session note holds when it is saved from an inspected
 * group or from a candidate of the step search.
 *
 * Pure: no DOM.
 */
import { basisOf, basisWarnings, parametersSha256, type MethodVersion } from '../../process/runRecord';
import type { ClosedSchema } from '../../process/closedSchema';
import { methodRef } from '../../science/methodRegistry';
import type { AnalysedBasis } from '../export/analysedBasis';
import type { AttentionScale } from '../export/attentionInputs';
import { ATTENTION_PARAMS, TERRAIN_ATTENTION_METHOD_ID } from '../export/demAttention';
import { SENSITIVITY_ENSEMBLE, TERRAIN_SENSITIVITY_METHOD_ID } from '../export/demSensitivity';
import type { InspectionGroup } from './attentionGroups';
import { FINDING_REASON, type TerrainFinding, type TerrainFindingPayload } from './findingRecord';
import type { Inspection } from './inspectTerrain';
import { cellAt } from './section';
import { verticalUnitSymbol } from '../../units/units';
import type { IsolatedCell } from '../ground/isolatedCells';
import type { StepRun, StepThresholds } from './stepPreview';

export const INSPECTION_METHOD: MethodVersion = methodRef('olv.terrain.evidence.attention-groups');
/** Apart from the attention method; the attention reason codes are not used in the step search. */
export const STEP_PREVIEW_METHOD: MethodVersion = methodRef('olv.terrain.step-preview');

const method: ClosedSchema = { type: 'record', fields: { id: { type: 'text' }, version: { type: 'number', integer: true, min: 1 } } };
const positive: ClosedSchema = { type: 'number', above: 0 };
const PARAMETERS: ClosedSchema = {
  type: 'record',
  fields: {
    attention: method,
    sensitivity: { type: 'nullable', of: { type: 'record', fields: { method, members: { type: 'number', integer: true, min: 1 } } } },
    connectivity: { type: 'number', integer: true, min: 4, max: 4 },
    longInterpolationCells: positive,
    lowSupportConfidence: positive,
    verticalReferenceM: positive,
    levelCuts: { type: 'list', length: 3, of: positive },
    residualStride: { type: 'number', integer: true, min: 1 },
    cellMetresX: positive,
    cellMetresY: positive,
    verticalUnitToMetres: { type: 'nullable', of: positive },
    frameResolved: { type: 'flag' },
  },
};

/** The structured part of a saved group. `basis` is null when the analysis did not record what it read. */
export function terrainFindingOf(inspection: Inspection, group: InspectionGroup, scale: AttentionScale, basis: AnalysedBasis | null): TerrainFinding {
  const unit = zUnitOf(scale);
  return {
    payload: {
      gridId: inspection.gridId,
      componentKey: group.key,
      focusCell: cellAt(group.focus, inspection.cols),
      bounds: group.bounds,
      reasonCode: group.reason,
      levelCounts: group.levelCounts,
      measured: group.measured,
      interpolated: group.interpolated,
      maxResidual: unit === null ? null : group.maxResidual,
      zUnit: unit,
      sensitivityIncluded: inspection.sensitivityIncluded,
    },
    basis: basis ? basisOf(basis) : null,
    method: INSPECTION_METHOD,
    parametersSha256: parametersSha256(PARAMETERS, {
      attention: methodRef(TERRAIN_ATTENTION_METHOD_ID),
      sensitivity: inspection.sensitivityIncluded ? { method: methodRef(TERRAIN_SENSITIVITY_METHOD_ID), members: SENSITIVITY_ENSEMBLE.length } : null,
      connectivity: 4,
      longInterpolationCells: ATTENTION_PARAMS.longInterpolationCells,
      lowSupportConfidence: ATTENTION_PARAMS.lowSupportConfidence,
      verticalReferenceM: ATTENTION_PARAMS.verticalReferenceM,
      levelCuts: [...ATTENTION_PARAMS.levelCuts],
      residualStride: inspection.counts.stride,
      cellMetresX: scale.cellMetresX,
      cellMetresY: scale.cellMetresY,
      verticalUnitToMetres: scale.verticalUnitToMetres,
      frameResolved: scale.frameResolved,
    }),
    scans: basis?.scanCount ?? 1,
    warnings: basis ? basisWarnings(basis) : [],
  };
}

const n = (v: number): string => v.toLocaleString('en-US');
const capital = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

export const reasonLabel = (code: number): string => capital(FINDING_REASON[code] ?? `reason ${code}`);

export function groupTitle(g: InspectionGroup): string {
  return `${reasonLabel(g.reason)}, ${n(g.cells)} terrain ${g.cells === 1 ? 'cell' : 'cells'}`;
}

const zUnitOf = ({ verticalUnit, verticalUnitToMetres }: AttentionScale): TerrainFindingPayload['zUnit'] =>
  verticalUnit === 'unknown' || verticalUnitToMetres === null ? null : verticalUnitSymbol(verticalUnitToMetres);

function largestResidual(maxResidual: number | null, zUnit: TerrainFindingPayload['zUnit']): string {
  if (zUnit === null) return 'No residual given: the height unit is not known.';
  return maxResidual === null ? 'No cell has a residual.' : `Largest residual ${maxResidual.toFixed(3)} ${zUnit}.`;
}

/** Largest residual of a group with its unit, or that there is none. */
export const residualText = (g: InspectionGroup, scale: AttentionScale): string => largestResidual(g.maxResidual, zUnitOf(scale));

/** The figures of a saved group in one paragraph. */
export function findingText(p: Pick<TerrainFindingPayload, 'levelCounts' | 'measured' | 'interpolated' | 'maxResidual' | 'zUnit' | 'bounds'>): string {
  const [l1, l2, l3] = p.levelCounts;
  const [c0, r0, c1, r1] = p.bounds;
  const belowThree = l2 > 0 ? 2 : 1;
  return `Highest level ${l3 > 0 ? 3 : belowThree}. Level 1: ${n(l1)}, level 2: ${n(l2)}, level 3: ${n(l3)}. `
    + `${n(p.measured)} measured and ${n(p.interpolated)} interpolated. ${largestResidual(p.maxResidual, p.zUnit)} Columns ${c0} to ${c1}, rows ${r0} to ${r1} from the south.`;
}

/** The figures of a group in one paragraph. */
export const groupText = (g: InspectionGroup, scale: AttentionScale): string => findingText({ ...g, zUnit: zUnitOf(scale) });

const signed = (m: number): string => `${m > 0 ? '+' : ''}${m.toFixed(3)} m`;

export function stepTitle(run: StepRun): string {
  return `Height step, ${n(run.edges)} cell ${run.edges === 1 ? 'edge' : 'edges'}`;
}

export function stepText(run: StepRun): string {
  const change = run.minChangeM === run.maxChangeM ? signed(run.minChangeM) : `${signed(run.minChangeM)} to ${signed(run.maxChangeM)}`;
  return run.axis === 'east'
    ? `Between columns ${run.at} and ${run.at + 1}, rows ${run.from} to ${run.to} from the south. Change from west to east: ${change}.`
    : `Between rows ${run.at} and ${run.at + 1} from the south, columns ${run.from} to ${run.to}. Change from south to north: ${change}.`;
}

export const isolatedTitle = (c: IsolatedCell): string => (c.offsetM > 0 ? 'Single high cell' : 'Single low cell');

export function isolatedText(c: IsolatedCell, cols: number): string {
  const [col, row] = cellAt(c.cell, cols);
  return `Column ${col}, row ${row} from the south. ${signed(c.offsetM)} against the median of its eight neighbours.`;
}

/** Closes every note saved from the step search. */
export function stepMethodText(t: StepThresholds): string {
  return `Step search ${STEP_PREVIEW_METHOD.id}, version ${STEP_PREVIEW_METHOD.version}: height floor ${t.floorM} m, ratio ${t.ratio}. A terrace, a wall or a kerb gives the same candidate. No height was changed.`;
}
