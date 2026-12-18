/**
 * The Export tab and the Dataset Story describe the active scan. A terrain run
 * that read a truncated scan beside a complete active scan, or in its place
 * with the active scan hidden, does not make the active scan a truncated file:
 * its scope and point-export item stay its own, and the run's truncated basis
 * is stated as the run's, naming the truncated scan. A truncated active scan
 * keeps the truncated wording, alone or beside a complete scan, before and
 * after a run.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { buildExportHealth, buildScanStory, storyCoverageFields, type ScanStoryInputs } from '../src/intelligence/scanStory';
import { exportHealthHeader, renderExportHealthPanel } from '../src/ui/scanStoryViews';
import { TRUNCATED_REASON } from '../src/io/truncation';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';
import type { LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { installAnalysePanelDom, type FakeEl } from './helpers/analysePanelDom';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const complete = { name: 'north.las', metadata: {} };
const truncated = { name: 'south.las', metadata: { truncation: { read: 120_000, declared: 200_000 } } };

const POINT_ITEM = 'Truncated file: only the points read are written. Open the complete file for the whole dataset.';
const LIMITER = 'Truncated file: figures describe the points read, not the whole file';
const STEP = 'Open the complete file, then run Analyse on it for a whole-dataset result.';
const RUN_NOTE = 'The latest terrain run read a truncated file, south.las: only the points read from it are available, so a whole-dataset result is not claimed.';
const RUN_STEP = 'Open the complete south.las, then run Analyse again for a whole-dataset result.';

/** The active scan as the host states it before any run. */
const scan = (bucket: 'full' | 'sampled' | 'display-sample', active: object): ScanStoryInputs =>
  ({ ...storyCoverageFields(bucket, active, null), crsKnown: true, datumKnown: true });

/** A run held at Preview by a truncated basis, as the Analyse panel passes it; `scans` when it read several. */
const ranOn = (inputs: ScanStoryInputs, names: readonly string[], scans?: number): ScanStoryInputs => ({
  ...inputs, surfaceTier: 'Good', terrainExportReadiness: 'Preview',
  terrainBasisNote: TRUNCATED_REASON, terrainBasisHold: 'truncated', terrainBasisTruncatedScans: names,
  ...(scans ? { dataAreaM2: 50_000, dataAreaScanCount: scans } : {}),
});

/** The Export tab's review block as it renders: its item lines and the rows it shows. */
function exportTab(i: ScanStoryInputs): { items: string[]; rows: Record<string, string> } {
  const node = renderExportHealthPanel(buildExportHealth(i)) as unknown as FakeEl;
  return {
    items: node.findByClass('olv-health-blockers').flatMap((ul) => ul.children.map((li) => li.textContent)),
    rows: Object.fromEntries(node.findByClass('olv-health-row').map((r) => [
      r.findByClass('olv-health-k')[0]!.textContent, r.findByClass('olv-health-v')[0]!.textContent,
    ])),
  };
}

const scopeOf = (i: ScanStoryInputs) => buildExportHealth(i).rows.find((r) => r.label === 'Scan scope')?.value;

describe('a complete active scan beside a truncated scan', () => {
  it('keeps its own scope before a run', () => {
    const tab = exportTab(scan('full', complete));
    expect(tab.rows['Scan scope']).toBe('Full cloud');
    expect(tab.items).toEqual([]);
    expect(buildScanStory(scan('full', complete)).primaryLimiter).not.toMatch(/truncated/i);
  });

  it.each([
    ['a run that read both scans', 2],
    ['a run that read only the truncated scan, with the active scan hidden', undefined],
  ])('after %s, the Export tab describes the active scan and names the truncated scan as the run basis', (_, scans) => {
    const after = ranOn(scan('full', complete), ['south.las'], scans);
    const tab = exportTab(after);
    expect(tab.rows['Scan scope']).toBe('Full cloud');
    expect(tab.items).toEqual([RUN_NOTE]);
    expect(tab.items).not.toContain(POINT_ITEM);
    expect(tab.rows['Terrain products']).toBe('Preview only');
    expect(exportHealthHeader(buildExportHealth(after)).text).toBe('Review before hand-off · 1 item');
    const story = buildScanStory(after);
    expect(story.primaryLimiter).toBe(RUN_NOTE);
    expect(story.nextStep).toBe(RUN_STEP);
  });

  it('names the run basis beside the active scan sample scope', () => {
    // The summary can still be a sample: the scope is then the active scan's sample, never a truncated file.
    const after = ranOn(scan('sampled', complete), ['south.las'], 2);
    expect(scopeOf(after)).toBe('Sampled');
    expect(exportTab(after).items).toEqual(['Sampled analysis: figures describe a sample of the points, not every point.', RUN_NOTE]);
    expect(buildScanStory(after).primaryLimiter).toBe('Sampled analysis: figures describe a sample of the points');
  });

  it('names every truncated scan the run read, and states the basis without a name once that scan is closed', () => {
    const two = buildScanStory(ranOn(scan('full', complete), ['south.las', 'east.las'], 3));
    expect(two.primaryLimiter).toBe('The latest terrain run read truncated files, south.las and east.las: only the points read from them are available, so a whole-dataset result is not claimed.');
    expect(two.nextStep).toBe('Open the complete south.las and east.las, then run Analyse again for a whole-dataset result.');
    const closed = buildScanStory(ranOn(scan('full', complete), []));
    expect(closed.primaryLimiter).toBe('The latest terrain run read a truncated file: only the points read from it are available, so a whole-dataset result is not claimed.');
    expect(closed.nextStep).toBe('Open the complete file, then run Analyse again for a whole-dataset result.');
  });
});

describe('a truncated active scan', () => {
  it('alone reads Truncated file before and after a run', () => {
    for (const i of [scan('sampled', truncated), ranOn(scan('sampled', truncated), ['south.las'])]) {
      expect(scopeOf(i)).toBe('Truncated file');
      expect(exportTab(i).items).toEqual([POINT_ITEM]);
      const story = buildScanStory(i);
      expect(story.primaryLimiter).toBe(LIMITER);
      expect(story.nextStep).toBe(STEP);
    }
  });

  // Either load order: the summary is the truncated scan's (a sample) or the complete scan's (full).
  it.each(['sampled', 'full'] as const)('beside a complete scan, with a %s summary, reads the truncated wording after a run that read both', (bucket) => {
    const i = ranOn(scan(bucket, truncated), ['south.las'], 2);
    expect(scopeOf(i)).toBe('Truncated file');
    expect(exportTab(i).items).toEqual([POINT_ITEM]);
    expect(buildScanStory(i).primaryLimiter).toBe(LIMITER);
  });

  it('reduced for display keeps Truncated file, display sample after a run', () => {
    const i = ranOn(scan('display-sample', truncated), ['south.las']);
    const health = buildExportHealth(i);
    expect(scopeOf(i)).toBe('Truncated file, display sample');
    expect(health.items).toEqual([{
      text: 'Truncated file, display sample: tick Convert at full resolution to write every point read.',
      wrong: false, remedy: 'full-resolution',
    }]);
    expect(buildScanStory(i).primaryLimiter).toBe('Truncated file, display sample: figures describe a sample of the points read');
  });
});

describe('the truncated scans a run read, from the Analyse panel', () => {
  /** A run on the complete scan that read both; the truncated one holds the Ready surface at Preview. */
  async function ranOnBoth(open: ReadonlyMap<string, object>) {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({
      getActiveScanId: () => 'n', getExportBasename: () => 'north', getFeatureCloud: (id) => (open.get(id) ?? null) as never,
    });
    const pts: number[] = [];
    for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) pts.push(x, y, 100 + (8 * x) / 119 + Math.sin(y / 9));
    const lot = contoursFromCore(computeTerrainCore(new Float32Array(pts), { classification: new Uint8Array(pts.length / 3).fill(2),
      cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
    }));
    const basis: AnalysedBasis = { analysedPointCount: pts.length / 3, declaredPointCount: 380_000, coverage: 'partial', loadStride: null, scanCount: 2 };
    panel.update(lot, { targetId: 'n', crsRevision: 0, clipKey: '', sourceEpochs: { n: 0, s: 0 } });
    panel.setContourFrame({ streaming: false, crsProjected: true, verticalUnitsKnown: true, precision: null, analysedBasis: basis } as LaunchFrameContext);
    return panel.storyFacts()!;
  }

  it('names the truncated scan, and the story states it as the run basis', async () => {
    const facts = await ranOnBoth(new Map([['n', complete], ['s', truncated]]));
    expect(facts.exportReadiness).toBe('Preview');
    expect(facts.basisHold).toBe('truncated');
    expect(facts.basisTruncatedScans).toEqual(['south.las']);
    const i: ScanStoryInputs = {
      ...scan('full', complete), surfaceTier: facts.surfaceTier, terrainExportReadiness: facts.exportReadiness,
      terrainBasisNote: facts.basisNote, terrainBasisHold: facts.basisHold, terrainBasisTruncatedScans: facts.basisTruncatedScans,
    };
    expect(scopeOf(i)).toBe('Full cloud');
    expect(exportTab(i).items).toEqual([RUN_NOTE]);
    expect(buildScanStory(i).primaryLimiter).toBe(RUN_NOTE);
  });

  it('names no scan once the truncated scan is closed', async () => {
    const facts = await ranOnBoth(new Map([['n', complete]]));
    expect(facts.basisHold).toBe('truncated');
    expect(facts.basisTruncatedScans).toEqual([]);
  });

  it('are passed to the story inputs', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const gather = readFileSync(new URL('../src/app/scanSummaryFacts.ts', import.meta.url), 'utf8');
    expect(main).toMatch(/facts: \(\) => analysePanel\?\.storyFacts\(\) \?\? null,/);
    expect(gather).toMatch(/terrainBasisHold: facts\?\.basisHold, terrainBasisTruncatedScans: facts\?\.basisTruncatedScans,/);
  });
});
