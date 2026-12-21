/**
 * checkpointWiring.ts: compare a checkpoint file with the terrain on screen.
 *
 * Reads the Analyse panel's current result and its frame. Refuses when there
 * is no current terrain, when the terrain has no world position, when its
 * coordinate system is geographic, for a Y-up scan, or when the height unit
 * differs from the horizontal unit. Compare and Save both refuse once the
 * terrain on screen has changed.
 */
import { triggerDownload } from '../io/download';
import { spreadsheetCsvBlob } from '../io/spreadsheetCsv';
import { UNIT_FACTORS } from '../units/units';
import { checkpointResultsCsv, resultsCsvDecimals, sampleCheckpoints, summariseCheckpoints } from '../validation/checkpointTerrain';
import { openCheckpointDialog } from '../ui/checkpointDialog';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';

export interface CheckpointTerrainInput {
  readonly result: AnalyseContoursResult;
  readonly isGeographic: boolean;
  readonly worldOriginX: number | null;
  readonly worldOriginY: number | null;
  readonly worldOriginZ: number | null;
  readonly crsName: string | null;
  readonly resolvedUnitToMetres: number | null;
  /** Metres per Z unit, or null when the height unit is not known. */
  readonly verticalUnitToMetres?: number | null;
  readonly filename: string | null;
  readonly sceneUpAxis: 'z' | 'y' | null;
  readonly isStale: () => boolean;
}

export interface CheckpointShell {
  readonly input: () => Promise<CheckpointTerrainInput | null>;
  readonly toast: (message: string) => void;
}

/** The unit symbol for a metres-per-unit factor, or null when it is not one of the three linear units. */
export function unitSymbol(toMetres: number | null): string | null {
  if (toMetres === null) return null;
  if (Math.abs(toMetres - 1) < 1e-12) return 'm';
  if (Math.abs(toMetres - UNIT_FACTORS.M_PER_FT) < 1e-12) return 'ft';
  if (Math.abs(toMetres - UNIT_FACTORS.M_PER_US_FT) < 1e-12) return 'US ft';
  return null;
}

export async function openCheckpointCheck(shell: CheckpointShell): Promise<void> {
  const inp = await shell.input();
  if (!inp) { shell.toast('Run terrain analysis first. Checkpoints are compared with its current terrain.'); return; }
  if (inp.isGeographic) { shell.toast('Checkpoints are compared on terrain in a projected coordinate system.'); return; }
  if (inp.sceneUpAxis === 'y') { shell.toast('Checkpoints are compared on Z-up scans.'); return; }
  const { worldOriginX: ox, worldOriginY: oy, worldOriginZ: oz } = inp;
  if (ox === null || oy === null || oz === null) {
    shell.toast('The terrain has no world position, so surveyed coordinates cannot be placed on it.');
    return;
  }
  const unit = unitSymbol(inp.resolvedUnitToMetres);
  if (!unit) { shell.toast('The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.'); return; }
  const v = inp.verticalUnitToMetres ?? null;
  if (v !== null && Math.abs(v - inp.resolvedUnitToMetres!) > 1e-12) {
    shell.toast(`The terrain's height unit differs from its horizontal unit (${unitSymbol(v) ?? 'another unit'} against ${unit}). Checkpoints are compared when both are the same unit.`);
    return;
  }
  const dtm = inp.result.dtm;
  const stem = (inp.filename ?? 'terrain').replace(/\.[^.]+$/, '') || 'terrain';
  const requireCurrentTerrain = (): void => {
    if (inp.isStale()) throw new Error('The terrain on screen changed since this dialog opened. Close it, run terrain analysis again, and reopen it.');
  };
  openCheckpointDialog({
    crsLabel: dtm.crs ?? inp.crsName ?? 'the scan\'s coordinate system',
    unitLabel: unit,
    compare: (rows, tolerance, meaning) => {
      requireCurrentTerrain();
      const samples = sampleCheckpoints(dtm, { x: ox, y: oy, z: oz }, rows, tolerance);
      return { samples, summary: summariseCheckpoints(samples, tolerance, meaning), tolerance };
    },
    save: ({ samples, summary, tolerance }) => {
      requireCurrentTerrain();
      triggerDownload(spreadsheetCsvBlob(checkpointResultsCsv(samples, summary, resultsCsvDecimals(tolerance))), `${stem}-checkpoints.csv`);
    },
  });
}
