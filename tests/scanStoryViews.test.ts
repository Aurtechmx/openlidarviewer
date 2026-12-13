/**
 * scanStoryViews.test.ts
 *
 * Structure coverage for the Dataset Story card + Export Health summary
 * renderers, via the project's recording DOM stub (same style as
 * analysePanelReportButton.test.ts). Pixels are e2e's job; here we pin that the
 * synthesised facts actually reach the rendered tree.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { buildScanStory, buildExportHealth, type ScanStoryInputs } from '../src/intelligence/scanStory';

beforeAll(installRecordingDom);

// Import AFTER the stub is installed (el() touches document at call time only).
const { renderDatasetStoryCard, renderExportHealthPanel, exportHealthHeader, calmHealthRows } = await import('../src/ui/scanStoryViews');

const GOOD: ScanStoryInputs = {
  captureLabel: 'Aerial / airborne ALS',
  pointCount: 15_700_000,
  areaM2: 1_000_000,
  surfaceTier: 'Good',
  products: [
    { label: 'Profiles', status: 'Ready' },
    { label: 'DTM/DEM export', status: 'Preview' },
  ],
  density: 'dense',
  groundVisibility: 'good',
  coverageMode: 'full',
  crsKnown: true,
  datumKnown: true,
  classification: 'source',
};

describe('renderDatasetStoryCard', () => {
  it('surfaces the headline, assessment, limiter, best-for and next step', () => {
    const node = renderDatasetStoryCard(buildScanStory(GOOD)) as unknown as RecordingEl;
    const text = node.textContent;
    expect(text).toContain('Aerial / airborne ALS');
    expect(text).toContain('Good');
    expect(text).toContain('Primary limiter');
    expect(text).toContain('Profiles');
    expect(text).toContain('→'); // next-step marker
    expect(node.allClasses()).toContain('is-good');
  });

  it('omits the caution / not-recommended rows when nothing is held back', () => {
    const allReady = buildScanStory({
      ...GOOD,
      products: [
        { label: 'Profiles', status: 'Ready' },
        { label: 'DTM/DEM export', status: 'Ready' },
      ],
    });
    const node = renderDatasetStoryCard(allReady) as unknown as RecordingEl;
    expect(node.textContent).not.toContain('Use with caution');
    expect(node.textContent).not.toContain('Not recommended');
  });

  it('shows the caution + not-recommended rows when products are held back', () => {
    const story = buildScanStory({
      ...GOOD,
      surfaceTier: 'Limited',
      products: [
        { label: 'Profiles', status: 'Ready' },
        { label: 'DTM/DEM export', status: 'Preview' },
        { label: 'Contours', status: 'Blocked' },
      ],
    });
    const text = (renderDatasetStoryCard(story) as unknown as RecordingEl).textContent;
    expect(text).toContain('Use with caution');
    expect(text).toContain('DTM/DEM export');
    expect(text).toContain('Not recommended');
    expect(text).toContain('Contours');
  });
});

describe('renderExportHealthPanel', () => {
  it('renders the verdict, every row, and no blocker list when ready', () => {
    const node = renderExportHealthPanel(buildExportHealth(GOOD)) as unknown as RecordingEl;
    const text = node.textContent;
    expect(text).toContain('Ready to export');
    expect(text).toContain('Scan scope');
    expect(text).toContain('Classification');
    expect(node.textContent).not.toContain('Review before hand-off');
    expect(node.allClasses()).toContain('is-ready');
  });

  it('renders blockers + a caution verdict for a derived, ungeoreferenced preview', () => {
    const health = buildExportHealth({
      ...GOOD,
      coverageMode: 'resident-only',
      classification: 'derived',
      classConfidence: 0.42,
      crsKnown: false,
    });
    const node = renderExportHealthPanel(health) as unknown as RecordingEl;
    const text = node.textContent;
    expect(text).toContain('Review before hand-off · 3 items');
    expect(text).not.toContain('Export with caution');
    expect(text).toContain('heuristic');
    expect(text).toContain('Ground support 0.42 (heuristic, not accuracy)');
    expect(node.allClasses()).toContain('is-caution');
  });
});

describe('export readiness tone', () => {
  const sample = { ...GOOD, coverageMode: 'display-sample' as const };

  it('a limit reads as calm review, amber, never red', () => {
    const h = buildExportHealth({ ...sample, crsKnown: false, datumKnown: false });
    expect(exportHealthHeader(h)).toEqual({ text: 'Review before hand-off · 3 items', tone: 'review' });
    expect(h.items.every((i) => !i.wrong)).toBe(true);
    const node = renderExportHealthPanel(h) as unknown as RecordingEl;
    expect(node.allClasses()).toContain('is-tone-review');
    expect(node.allClasses()).not.toContain('is-wrong');
  });

  it('a display sample names Convert at full resolution as its fix', () => {
    const h = buildExportHealth(sample);
    expect(h.blockers).toEqual(['Display sample: tick Convert at full resolution to write every point.']);
    expect(exportHealthHeader(h).text).toBe('Review before hand-off · 1 item');
    expect(h.items[0].remedy).toBe('full-resolution');
    const withFix = renderExportHealthPanel(h, { fullResolution: () => undefined }) as unknown as RecordingEl;
    expect(withFix.textContent).toContain('Use full resolution');
    const without = renderExportHealthPanel(h) as unknown as RecordingEl;
    expect(without.textContent).not.toContain('Use full resolution');
  });

  it('only a streaming source says streamed', () => {
    expect(buildExportHealth({ ...GOOD, coverageMode: 'resident-only' }).blockers[0]).toMatch(/Streamed-in/);
    expect(buildExportHealth(sample).blockers[0]).not.toMatch(/stream/i);
    expect(buildExportHealth({ ...GOOD, coverageMode: 'sampled' }).blockers[0]).not.toMatch(/stream/i);
  });

  it('a failed gate is the one red item', () => {
    const h = buildExportHealth({ ...GOOD, surfaceTier: 'Blocked', crsKnown: false });
    expect(exportHealthHeader(h).tone).toBe('wrong');
    expect(h.items.filter((i) => i.wrong).map((i) => i.text)).toEqual([
      'Surface quality gate failed: terrain products cannot be exported.',
    ]);
  });

  it('a clean scan is simply ready', () => {
    expect(exportHealthHeader(buildExportHealth(GOOD))).toEqual({ text: 'Ready to export', tone: 'ready' });
  });
});

describe('which rows of the check may fold', () => {
  const walk = (n: RecordingEl): RecordingEl[] => [n, ...n.children.flatMap(walk)];
  const has = (n: RecordingEl, name: string): boolean => n.className.split(' ').includes(name);
  const rowsOf = (n: RecordingEl): RecordingEl[] => walk(n).filter((e) => has(e, 'olv-health-row'));
  const block = (n: RecordingEl): RecordingEl => walk(n).find((e) => has(e, 'olv-health-rows'))!;
  const calm = (n: RecordingEl): string[] => rowsOf(n).filter((r) => has(r, 'is-calm')).map((r) => r.children[1].textContent);
  const loud = (n: RecordingEl): string[] => rowsOf(n).filter((r) => !has(r, 'is-calm')).map((r) => r.children[1].textContent);
  const render = (i: ScanStoryInputs, actions?: { scope?: string }): RecordingEl =>
    renderExportHealthPanel(buildExportHealth(i), actions) as unknown as RecordingEl;

  it('marks every row calm when nothing limits the export', () => {
    const node = render(GOOD);
    expect(loud(node)).toEqual([]);
    expect(calm(node)).toHaveLength(rowsOf(node).length);
    expect(has(block(node), 'is-all-calm')).toBe(true);
    expect(calmHealthRows(node as unknown as HTMLElement)).toEqual(rowsOf(node));
  });

  it('keeps Preview only terrain products in view', () => {
    const node = render({ ...GOOD, terrainExportReadiness: 'Preview' });
    expect(node.textContent).toContain('Preview only');
    expect(loud(node)).toEqual(['Terrain products']);
    expect(has(block(node), 'is-all-calm')).toBe(false);
    expect(calmHealthRows(node as unknown as HTMLElement)).toHaveLength(rowsOf(node).length - 1);
  });

  it('keeps cleared classes in view', () => {
    const node = render({ ...GOOD, classification: 'cleared' });
    expect(node.textContent).toContain('Cleared in viewer');
    expect(loud(node)).toEqual(['Classification']);
  });

  it('keeps the scope in view while a clip limits it, though its state is good', () => {
    const node = render(GOOD, { scope: 'Clipped: 10 of 20 points' });
    const scope = rowsOf(node).find((r) => r.children[1].textContent === 'Scan scope')!;
    expect(scope.className).toContain('is-good');
    expect(scope.textContent).toContain('Clipped: 10 of 20 points');
    expect(loud(node)).toEqual(['Scan scope']);
    expect(has(block(node), 'is-all-calm')).toBe(false);
  });

  it('keeps every caution and blocked row in view and folds only good and info rows', () => {
    const node = render({ ...GOOD, coverageMode: 'sampled', crsKnown: false, datumKnown: undefined, surfaceTier: 'Blocked' });
    // The scope item above states the sampled scope, and the no-CRS item the
    // missing coordinate system, so those rows are left out.
    expect(loud(node)).toEqual(['Terrain products']);
    expect(calm(node)).toContain('Vertical datum');
    for (const r of rowsOf(node)) {
      const quiet = has(r, 'is-good') || has(r, 'is-info');
      expect(has(r, 'is-calm')).toBe(quiet);
    }
  });

  it('states a missing coordinate system and datum once: the items, without the Unknown rows', () => {
    const node = render({ ...GOOD, crsKnown: false, datumKnown: false });
    expect(node.textContent).toContain('No coordinate system: the file keeps its coordinates but cannot be georeferenced.');
    expect(node.textContent).toContain('Vertical datum unknown: heights are not tied to a datum.');
    const labels = rowsOf(node).map((r) => r.children[1].textContent);
    expect(labels).not.toContain('Coordinate system');
    expect(labels).not.toContain('Vertical datum');
  });

  it('states a streamed-in scope once: the item, without the scope and preview-only rows', () => {
    const node = render({ ...GOOD, coverageMode: 'resident-only' });
    expect(node.textContent).toContain('Streamed-in part only: let the full cloud stream in before hand-off.');
    const labels = rowsOf(node).map((r) => r.children[1].textContent);
    expect(labels).not.toContain('Scan scope');
    expect(labels).not.toContain('Terrain products');
    // A clip is a fact the item does not state, so the scope row stays for it.
    const clipped = render({ ...GOOD, coverageMode: 'resident-only' }, { scope: 'Clip: 10 of 20 points' });
    expect(rowsOf(clipped).map((r) => r.children[1].textContent)).toContain('Scan scope');
  });

  it('knows no calm rows for a block it did not build', () => {
    expect(calmHealthRows({} as HTMLElement)).toEqual([]);
  });
});

describe('renderDatasetStoryCard: the terrain verdict cause', () => {
  it('states the gate cause beside the Preview pill, apart from the scan limiter', () => {
    const cause = 'Preview only: mean confidence is low.';
    const story = buildScanStory({ ...GOOD, surfaceTier: 'Preview', density: 'sparse', terrainVerdictNote: cause });
    expect(story.verdictCause).toBe(cause);
    expect(story.primaryLimiter).toBe('Low point density');
    const text = (renderDatasetStoryCard(story) as unknown as RecordingEl).textContent;
    expect(text).toMatch(/Terrain verdict\s*Preview only: mean confidence is low\./);
  });

  it('states no cause on a Good surface', () => {
    expect(buildScanStory(GOOD).verdictCause).toBeUndefined();
  });
});
