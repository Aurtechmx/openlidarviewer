/**
 * Where an inspection starts: the button of the terrain page and the command
 * give the same reason while it cannot run.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { contributeAnalysisActions } from '../src/app/actions/analysisActions';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { inspectionInputProblem } from '../src/terrain/inspection/eligibility';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { installAnalysePanelDom, type FakeEl } from './helpers/analysePanelDom';
import { flaggedTerrain } from './helpers/inspectedTerrain';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });

const hill = (): TerrainPoint[] => Array.from({ length: 31 * 31 }, (_, k) => {
  const x = k % 31;
  const y = Math.floor(k / 31);
  return { x, y, z: 6 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 200) };
});

describe('the inputs of an inspection', () => {
  it('are complete in a finished analysis, and the first missing one is named', () => {
    const { dtm } = flaggedTerrain();
    expect(inspectionInputProblem(dtm)).toBeNull();
    expect(inspectionInputProblem({ ...dtm, confidence: undefined as never })).toBe('This terrain result has no confidence for each cell. Run terrain analysis again.');
    expect(inspectionInputProblem({ ...dtm, coverage: dtm.coverage.slice(1), interpDistanceCells: undefined as never })).toBe('This terrain result has no coverage for each cell. Run terrain analysis again.');
  });
});

describe('the button and the command', () => {
  it('are off with one reason until there is a current result', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    let scan = 'scan-a';
    const onInspectTerrain = vi.fn();
    const panel = new AnalysePanel({ getActiveScanId: () => scan, getExportBasename: () => scan, getMapContext: () => ({ worldOrigin: { x: 1, y: 2, z: 3 }, linearUnit: 'metre' as const }), onInspectTerrain });
    const root = panel.element as unknown as FakeEl;
    const button = () => root.findByClass('olv-inspection-launch')[0]! as FakeEl & { disabled: boolean };
    const command = contributeAnalysisActions({ hasScan: () => true, inspectTerrain: onInspectTerrain, inspectTerrainRefusal: () => panel.inspectionRefusal() } as never).find((a) => a.id === 'analyse.inspectTerrain')!;
    expect(command.unavailable).toBe('Run a terrain analysis first.');

    panel.update(analyseContours(hill(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' }));
    expect(command.unavailable).toBeUndefined();
    expect(button().disabled).toBe(false);
    button().fire('click');
    expect(onInspectTerrain).toHaveBeenCalledOnce();

    scan = 'scan-b';
    button().fire('click');
    expect(onInspectTerrain).toHaveBeenCalledOnce();
    expect(button().disabled).toBe(true);
    expect(command.unavailable).toContain('computed on a different scan');
    expect(root.findByClass('olv-inspection-launch-note')[0]!.textContent).toBe(command.unavailable);
  });

  it('say there is no scan before anything else', () => {
    const action = (deps: object) => contributeAnalysisActions(deps as never).find((a) => a.id === 'analyse.inspectTerrain')!;
    expect(action({ hasScan: () => false, inspectTerrain: () => {}, inspectTerrainRefusal: () => 'x' }).unavailable).toBe('Open a scan first.');
    expect(action({ hasScan: () => true }).unavailable).toBe('Not available in this build.');
  });
});
