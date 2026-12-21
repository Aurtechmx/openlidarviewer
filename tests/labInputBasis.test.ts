/**
 * The Analyse panel hands Flow Pulse and Terrain Access the data basis the
 * terrain run states: a subsample of a fully loaded scan (the SL west run,
 * 247,843 of 991,369 points) is 'sampled', so the lab packages name it, carry
 * the sampled-terrain limitation, and Flow Pulse states the Preview verdict.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildLabPreview } from '../src/ui/fieldSimulation/terrainAccessLab';
import { buildFlowPulseExport, flowPulseGeorefOf, runLabFlowPulse } from '../src/ui/fieldSimulation/flowPulseLab';
import { buildFlowPulsePackage } from '../src/export/flowPulsePackage';
import { extractEntry } from './helpers/zipReader';
import type { TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
import { installAnalysePanelDom } from './helpers/analysePanelDom';
import { announceTerrainSurfaces, labSurfaceStanding } from '../src/app/results/resultSignals';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });

function plane(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) pts.push({ x, y, z: 0.1 * x });
  return pts;
}
const PROFILE = (): TerrainAccessProfile => ({
  name: 'test', maxLongitudinalGrade: 10, maxCrossSlope: 10, maxStepHeight: 10, maxRuggedness: null,
  vehicleWidth: 0, vehicleLength: null, minimumTerrainConfidence: 0, unknownPolicy: 'block', obstacleHeightThreshold: null,
});
const SAMPLE_LIMITATION = 'The terrain behind this run was built from a sample of the source';
const AREA_LIMITATION = 'Only the drawn area was analysed, so results describe the ground inside it, not the whole scan.';

async function panelWith(basis: AnalysedBasis, frame: Record<string, unknown> = {}) {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const panel = new AnalysePanel({ getActiveScanId: () => 'a', getMapContext: () => ({ resolvedUnitToMetres: 1, ...frame }) as never });
  const result = analyseContours(plane(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' });
  expect(result.dtm.coverageMode).toBe('full');
  panel.update({ ...result, horizontalScaleResolved: true, verticalScaleResolved: true, dtm: { ...result.dtm, verticalUnitToMetres: 1 } }); // a projected metre frame
  (panel as unknown as { _contourFrame: unknown })._contourFrame = { analysedBasis: basis };
  return panel;
}

describe('lab inputs on a sampled terrain run', () => {
  const subsample: AnalysedBasis = { analysedPointCount: 247_843, declaredPointCount: 991_369, coverage: 'full', loadStride: null };

  it('Terrain Access reads a sampled basis and carries the sample limitation', async () => {
    const ta = (await panelWith(subsample)).terrainAccessInput()!;
    expect(ta.sourceInterpretation.dataBasis).toBe('sampled');
    expect(ta.inputCoverage).toBe('sampled');
    const preview = buildLabPreview(ta as never, PROFILE());
    expect(preview.ok ? 'ok' : (preview as { reason: string }).reason).toBe('ok');
    if (!preview.ok) return;
    expect(preview.basis.coverage).toBe('sampled');
    expect(preview.basis.complete).toBe(false);
    expect(preview.limitations.some((l) => l.startsWith(SAMPLE_LIMITATION))).toBe(true);
  });

  it('Flow Pulse reads a sampled basis, the sample limitation and the Preview verdict', async () => {
    const fp = (await panelWith(subsample)).flowPulseInput()!;
    expect(fp.sourceInterpretation.dataBasis).toBe('sampled');
    const run = runLabFlowPulse(fp as never);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.basis.coverage).toBe('sampled');
    expect(run.limitations.some((l) => l.startsWith(SAMPLE_LIMITATION))).toBe(true);
    expect(flowPulseGeorefOf(fp as never, null).terrainCaveat?.verdict).toBe('Preview');
  });

  it('keeps a full basis on a full read', async () => {
    const full: AnalysedBasis = { analysedPointCount: 991_369, declaredPointCount: 991_369, coverage: 'full', loadStride: null };
    const panel = await panelWith(full);
    expect(panel.terrainAccessInput()!.sourceInterpretation.dataBasis).toBe('full');
    expect(panel.terrainAccessInput()!.inputCoverage).toBeUndefined();
    expect(panel.flowPulseInput()!.sourceInterpretation.dataBasis).toBe('full');
  });

  it('Terrain Access reads the surface the workspace announces, so its run stays current', async () => {
    // The workspace names the held surface by identity (analysePanel.currentResult().dtm).
    // A lab that read a copy of the grid would see every run as gone and refuse to route.
    const panel = await panelWith(subsample);
    const held = panel.currentResult()!.dtm;
    announceTerrainSurfaces(() => ({ held, current: held }));
    try {
      const ta = panel.terrainAccessInput()!;
      expect(ta.dtm).toBe(held);
      expect(labSurfaceStanding(ta.dtm)).toBe('current');
    } finally {
      announceTerrainSurfaces(() => ({ held: null, current: null }));
    }
  });
});

describe('lab inputs on a scan whose unit contradicts its EPSG code', () => {
  const full: AnalysedBasis = { analysedPointCount: 441, declaredPointCount: 441, coverage: 'full', loadStride: null };
  const frame = (linearUnit: string) => ({ linearUnit, resolvedCrsLabel: 'EPSG:2229', wkt: null, worldOrigin: { x: 6500000, y: 1900000, z: 0 } });

  it.each([['unknown', false], ['us-survey-foot', true]] as const)('unit %s: both labs are given it, and the flow package writes a .prj: %s', async (unit, written) => {
    const panel = await panelWith(full, frame(unit));
    expect((panel.terrainAccessInput() as { linearUnit?: string }).linearUnit).toBe(unit);
    const fp = panel.flowPulseInput()!;
    const run = runLabFlowPulse(fp as never);
    expect(run.ok).toBe(true);
    const out = buildFlowPulseExport(run, false, null, null, 'site', 'a', buildFlowPulsePackage, flowPulseGeorefOf(fp as never, null));
    if (!out.ok) throw new Error(out.reason);
    expect(extractEntry(out.bytes, 'site.prj') !== null).toBe(written);
  });
});

describe('lab inputs on a drawn-area terrain run', () => {
  // Analyse this area reads every point inside the polygon: not a sample, but only that area.
  const area = { analysedPointCount: 52_000, declaredPointCount: 52_000, coverage: 'full', loadStride: null, area: { complete: true } } as unknown as AnalysedBasis;

  it('does not state the area as a sample', async () => {
    const ta = (await panelWith(area)).terrainAccessInput()!;
    expect(ta.sourceInterpretation.dataBasis).toBe('area');
    expect(ta.inputCoverage).toBeUndefined();
  });

  it('Terrain Access records an area basis and the drawn-area limitation', async () => {
    const ta = (await panelWith(area)).terrainAccessInput()!;
    const preview = buildLabPreview(ta as never, PROFILE());
    expect(preview.ok ? 'ok' : (preview as { reason: string }).reason).toBe('ok');
    if (!preview.ok) return;
    expect(preview.basis.coverage).toBe('area');
    expect(preview.basis.complete).toBe(false);
    expect(preview.limitations).toContain(AREA_LIMITATION);
    expect(preview.limitations.some((l) => l.startsWith(SAMPLE_LIMITATION))).toBe(false);
  });

  it('Flow Pulse records an area basis, the drawn-area limitation and the Preview verdict', async () => {
    const fp = (await panelWith(area)).flowPulseInput()!;
    expect(fp.sourceInterpretation.dataBasis).toBe('area');
    const run = runLabFlowPulse(fp as never);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.basis.coverage).toBe('area');
    expect(run.basis.complete).toBe(false);
    expect(run.limitations).toContain(AREA_LIMITATION);
    expect(run.limitations.some((l) => l.startsWith(SAMPLE_LIMITATION))).toBe(false);
    expect(flowPulseGeorefOf(fp as never, null).terrainCaveat?.verdict).toBe('Preview');
  });
});
