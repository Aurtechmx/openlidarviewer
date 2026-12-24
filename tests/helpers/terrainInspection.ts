/** Runs the inspection job as the worker runs it, on a copy that crossed a thread. */
import type { AnalyseContoursResult } from '../../src/terrain/contour/analyseContours';
import { attentionScaleOf, type AttentionFrameOptions } from '../../src/terrain/export/attentionInputs';
import { terrainSensitivityBands, type SensitivityMemberGrid } from '../../src/terrain/export/demSensitivity';
import { attentionRequest, runInspectionJob, type Inspection, type InspectionSource } from '../../src/terrain/inspection/inspectTerrain';

export function sourceOf(
  result: AnalyseContoursResult,
  frame: AttentionFrameOptions,
  sensitivityGrids: readonly SensitivityMemberGrid[] | null = null,
): InspectionSource {
  const { dtm } = result;
  const o = frame.worldOrigin;
  return {
    dtm,
    scale: attentionScaleOf(result, frame),
    sensitivityRange: sensitivityGrids ? terrainSensitivityBands(sensitivityGrids).range : null,
    worldOrigin: { x: o?.x ?? 0, y: o?.y ?? 0, z: 0 },
    frame: { crs: o ? dtm.crs : null, horizontalUnitToMetres: 1, verticalUnitToMetres: dtm.verticalUnitToMetres ?? null },
  };
}

export function inspectionOf(...args: Parameters<typeof sourceOf>): Inspection {
  const reply = runInspectionJob(structuredClone(attentionRequest(sourceOf(...args), 'job')));
  if (!reply.ok || reply.kind !== 'attention') throw new Error('no inspection');
  return reply.value;
}
