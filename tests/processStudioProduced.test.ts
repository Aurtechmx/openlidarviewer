/**
 * processStudioProduced.test.ts — the Process Studio "produced" state.
 *
 * After an analysis run the shell calls panel.setProduced(['dtm','contours']);
 * those products must then render a "produced" badge (above their eligibility),
 * and a scan close (update(null)) must clear it. ProcessStudioPanel is DOM-only,
 * so it builds under a minimal recording-DOM stub in the node environment.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { ScanFacts } from '../src/process/ProcessPlan';
import type { CrsInfo } from '../src/io/crs';

class FakeEl {
  className = '';
  title = '';
  hidden = false;
  readonly dataset: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  private _text = '';
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  set textContent(v: string) { this._text = v; }
  get textContent(): string { return this._text; }
  setAttribute(): void { /* aria-label — unused by assertions */ }
  append(...kids: FakeEl[]): void { this.children.push(...kids.filter(Boolean)); }
  replaceChildren(...kids: FakeEl[]): void { this.children.length = 0; this.children.push(...kids); }
  querySelector(sel: string): FakeEl | null {
    const cls = sel.replace(/^\./, '');
    const walk = (n: FakeEl): FakeEl | null => {
      for (const c of n.children) {
        if (c.className.split(' ').includes(cls)) return c;
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    };
    return walk(this);
  }
  /** All descendants whose class list includes `cls`. */
  collect(cls: string, out: FakeEl[] = []): FakeEl[] {
    for (const c of this.children) {
      if (c.className.split(' ').includes(cls)) out.push(c);
      c.collect(cls, out);
    }
    return out;
  }
}

const metreCrs = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1, verticalDatum: 'NAVD88' } as unknown as CrsInfo;
const facts: ScanFacts = {
  kind: 'static', coverage: 'full', crs: metreCrs, pointCount: 1_000_000,
  hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
  classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
} as ScanFacts;

let ProcessStudioPanel: typeof import('../src/ui/ProcessStudioPanel').ProcessStudioPanel;
let createProcessStudio: typeof import('../src/app/processStudioMount').createProcessStudio;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
  ({ ProcessStudioPanel } = await import('../src/ui/ProcessStudioPanel'));
  ({ createProcessStudio } = await import('../src/app/processStudioMount'));
});

/** The product row for a given label, if present. */
function productRow(panel: InstanceType<typeof ProcessStudioPanel>, label: string): FakeEl | undefined {
  const root = panel.element as unknown as FakeEl;
  return root.collect('olv-ps-product').find((li) => li.collect('olv-ps-name').some((s) => s.textContent === label));
}
function badgeText(row: FakeEl): string {
  return row.collect('olv-ps-badge')[0]?.textContent ?? '';
}

describe('Process Studio produced state', () => {
  it('marks DTM + contours produced after an analysis run, leaving others on eligibility', () => {
    const panel = new ProcessStudioPanel();
    panel.update(facts);
    // Before: DTM shows its eligibility badge, not "produced".
    expect(badgeText(productRow(panel, 'DTM')!)).toBe('ready');

    panel.setProduced(['dtm', 'contours']);
    const dtm = productRow(panel, 'DTM')!;
    const contours = productRow(panel, 'Contours')!;
    const dsm = productRow(panel, 'DSM')!;
    expect(badgeText(dtm)).toBe('produced');
    expect(dtm.className).toContain('olv-ps-produced');
    expect(badgeText(contours)).toBe('produced');
    // A product the run did NOT generate keeps its eligibility badge.
    expect(badgeText(dsm)).not.toBe('produced');
  });

  it('clears produced when the scan closes (update(null))', () => {
    const panel = new ProcessStudioPanel();
    panel.update(facts);
    panel.setProduced(['dtm']);
    expect(badgeText(productRow(panel, 'DTM')!)).toBe('produced');
    panel.update(null);   // scan closed
    panel.update(facts);  // same-shaped scan re-loaded
    // Produced did not leak across the close.
    expect(badgeText(productRow(panel, 'DTM')!)).toBe('ready');
  });
});

describe('Process Studio produced state after a switch to another scan', () => {
  it('reads the products as not made while the run belongs to another scan, and as made back on its own scan', () => {
    let foreign = false;
    let open = true;
    const studio = createProcessStudio({
      getSignals: () => (open ? { kind: 'static', pointCount: 1_000_000, crs: metreCrs, classification: 'full', classificationProvenance: 'producer', groundClassified: true } : null),
      runIsForOtherScan: () => foreign,
    });
    studio.refresh();
    studio.markProduced(['dtm', 'contours']);
    expect(badgeText(productRow(studio.panel, 'DTM')!)).toBe('produced');
    // Another scan made active: the run made nothing for it.
    foreign = true;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'DTM')!)).not.toBe('produced');
    expect(badgeText(productRow(studio.panel, 'Contours')!)).not.toBe('produced');
    expect([...studio.state().produced]).toEqual([]);
    // The run's own scan made active again: its products read as made.
    foreign = false;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'DTM')!)).toBe('produced');
    expect([...studio.state().produced].sort()).toEqual(['contours', 'dtm']);
    // A scan close still drops them for good.
    open = false;
    studio.refresh();
    open = true;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'DTM')!)).not.toBe('produced');
  });
});

describe('Process Studio produced state while the run is out of date', () => {
  it('reads the products as not made while the run is stale, and as made again once it is current', () => {
    let stale = false;
    let reason: string | null = null;
    const studio = createProcessStudio({
      getSignals: () => ({ kind: 'static', pointCount: 1_000_000, crs: metreCrs, classification: 'full', classificationProvenance: 'producer', groundClassified: true }),
      runIsForOtherScan: () => false,
      runIsStale: () => stale,
      runNoContourReason: () => reason,
    });
    studio.refresh();
    studio.markProduced(['dtm', 'contours']);
    expect(badgeText(productRow(studio.panel, 'DTM')!)).toBe('produced');
    // The clip box moved: the exports wait for a new run.
    stale = true;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'DTM')!)).not.toBe('produced');
    expect(badgeText(productRow(studio.panel, 'Contours')!)).not.toBe('produced');
    // The state keeps them: the Analyse home caps its rows by the stale run's verdict.
    expect([...studio.state().produced].sort()).toEqual(['contours', 'dtm']);
    // The clip box put back: the run's products read as made again.
    stale = false;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'DTM')!)).toBe('produced');
    expect([...studio.state().produced].sort()).toEqual(['contours', 'dtm']);
    // A stale run's no-lines reason does not stand either.
    reason = 'No lines.';
    studio.markProduced(['dtm']);
    expect(badgeText(productRow(studio.panel, 'Contours')!)).toBe('blocked');
    stale = true;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'Contours')!)).not.toBe('blocked');
  });
});

describe('Process Studio Contours row after a run that drew no lines', () => {
  const relief = 'The relief (0.3 m) is too small for the finest contour interval offered (0.5 m), so no contours are drawn.';
  const reasonOf = (row: FakeEl): string => row.collect('olv-ps-reason')[0]?.textContent ?? '';

  it('reads Blocked with the run reason and no remedy, where the scan alone reads Ready', () => {
    const panel = new ProcessStudioPanel();
    panel.update(facts);
    expect(badgeText(productRow(panel, 'Contours')!)).toBe('ready');
    panel.setProduced(['dtm'], relief);
    const row = productRow(panel, 'Contours')!;
    expect(badgeText(row)).toBe('blocked');
    expect(row.className).toContain('olv-ps-blocked');
    expect(reasonOf(row)).toBe(relief);
    expect(row.collect('olv-ps-remedies')).toEqual([]);
    expect(badgeText(productRow(panel, 'DTM')!)).toBe('produced');
  });

  it('gives the shared sentence when the run gives no reason, and drops it on a scan close', async () => {
    const { NO_LINES_DRAWN } = await import('../src/process/productVerdict');
    const panel = new ProcessStudioPanel();
    panel.update(facts);
    panel.setProduced(['dtm']);
    expect(reasonOf(productRow(panel, 'Contours')!)).toBe(NO_LINES_DRAWN);
    panel.update(null);
    panel.update(facts);
    expect(badgeText(productRow(panel, 'Contours')!)).toBe('ready');
  });

  it('agrees with the Analyse home Contours link, and follows the run across a scan switch', async () => {
    const { contoursStatus } = await import('../src/process/analysisStatus');
    let foreign = false;
    let reason: string | null = relief;
    const studio = createProcessStudio({
      getSignals: () => ({ kind: 'static', pointCount: 1_000_000, crs: metreCrs, classification: 'full', classificationProvenance: 'producer', groundClassified: true }),
      runIsForOtherScan: () => foreign,
      runNoContourReason: () => (foreign ? null : reason),
    });
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'Contours')!)).not.toBe('blocked');
    studio.markProduced(['dtm']);
    const row = productRow(studio.panel, 'Contours')!;
    const s = studio.state();
    const home = contoursStatus({ ...s, hasRange: false, hasFeatures: false, noContourReason: reason });
    expect(home).toEqual({ status: 'blocked', reason: relief, remedy: null });
    expect(badgeText(row)).toBe(home.status);
    expect(reasonOf(row)).toBe(home.reason);
    // Another scan made active: the run's verdict does not follow.
    foreign = true;
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'Contours')!)).not.toBe('blocked');
    foreign = false;
    studio.refresh();
    expect(reasonOf(productRow(studio.panel, 'Contours')!)).toBe(relief);
    // A later run that draws lines: Contours read produced.
    reason = null;
    studio.markProduced(['dtm', 'contours']);
    expect(badgeText(productRow(studio.panel, 'Contours')!)).toBe('produced');
  });
});

describe('Process Studio Contours row through the live shell', () => {
  const relief = 'The relief (0.3 m) is too small for the finest contour interval offered (0.5 m), so no contours are drawn.';

  it('passes the run reason from the shell to the Contours row', async () => {
    const { PointCloud } = await import('../src/model/PointCloud');
    const { spatialContextFrom } = await import('../src/geo/SpatialContext');
    const { createProcessStudioFromShell } = await import('../src/app/processStudioMount');
    type Shell = import('../src/app/processStudioMount').ProcessStudioShell;
    type Viewer = import('../src/app/processStudioMount').StudioViewer;
    const codes = [2, 2, 2, 6, 1, 2];
    const cloud = new PointCloud({
      positions: new Float32Array(codes.length * 3).map((_, i) => i), origin: [0, 0, 0], sourceFormat: 'las', name: 'a',
      classification: Uint8Array.from(codes),
    });
    const viewer: Viewer = {
      streamingCloud: null,
      clouds: () => ['a'],
      getCloud: (id) => (id === 'a' ? { name: 'a.las', pointCount: cloud.pointCount, metadata: { crs: metreCrs } } : undefined),
      measure: { datumResolved: true, setKind: () => {} },
      setMeasureMode: () => {},
    };
    const shell: Shell = {
      getViewer: () => viewer,
      getActiveCloud: () => cloud,
      getActiveLayerId: () => 'a',
      crsService: { current: () => metreCrs, context: () => spatialContextFrom(metreCrs) },
      classLegend: { presentCodes: () => [...new Set(codes)].sort((x, y) => x - y), classificationIsDerived: () => false },
      resolveLayerCrs: (_n, detected) => detected ?? null,
      soloLayer: () => {},
      classifyScan: () => {},
      focusCrs: () => {},
      focusLayers: () => {},
      addDataset: () => {},
      runIsForOtherScan: () => false,
      runNoContourReason: () => relief,
    };
    const studio = createProcessStudioFromShell(shell);
    studio.refresh();
    expect(badgeText(productRow(studio.panel, 'Contours')!)).not.toBe('blocked');
    studio.markProduced(['dtm']);
    const row = productRow(studio.panel, 'Contours')!;
    expect(badgeText(row)).toBe('blocked');
    expect(row.collect('olv-ps-reason')[0]?.textContent).toBe(relief);
  });
});

describe('Quality checks on a streamed classified scan', () => {
  /** The reason text of the Quality check with this label. */
  function checkReason(panel: InstanceType<typeof ProcessStudioPanel>, label: string): string {
    const root = panel.element as unknown as FakeEl;
    const row = root.collect('olv-ps-check').find((li) => li.collect('olv-ps-name').some((s) => s.textContent === label));
    return row?.collect('olv-ps-reason')[0]?.textContent ?? '';
  }

  it('does not say no classification is present before the class codes stream in', async () => {
    const { STREAM_CLASSES_PENDING } = await import('../src/qa/qaChecks');
    const studio = createProcessStudio({
      getSignals: () => ({ kind: 'streaming', pointCount: 10_653_336, crs: metreCrs, classification: 'none', classificationProvenance: 'none', groundClassified: false }),
    });
    studio.refresh();
    expect(checkReason(studio.panel, 'Classification')).toBe(STREAM_CLASSES_PENDING);
    expect(checkReason(studio.panel, 'Terrain readiness')).toBe(STREAM_CLASSES_PENDING);
    expect(checkReason(studio.panel, 'Classification')).not.toMatch(/No classification is present/);
  });

  it('reads the class codes again when a run lands, so the checks match the streamed classes', () => {
    let codes: number[] = [];
    const studio = createProcessStudio({
      getSignals: () => ({
        kind: 'streaming', pointCount: 10_653_336, crs: metreCrs,
        classification: codes.length ? 'partial' : 'none', classificationProvenance: codes.length ? 'producer' : 'none',
        groundClassified: codes.includes(2),
      }),
    });
    studio.refresh();
    // The nodes stream in with their classes; then the terrain run lands.
    codes = [0, 2, 5, 6, 9];
    studio.markProduced(['dtm', 'contours']);
    expect(checkReason(studio.panel, 'Classification')).not.toMatch(/No classification|cannot be made/);
    expect(checkReason(studio.panel, 'Terrain readiness')).toMatch(/^Producer class 2 ground is present/);
    expect(studio.state().facts?.classification).toBe('partial');
  });

  it('repaints the checks when new class codes stream in, before any run', async () => {
    const { STREAM_CLASSES_PENDING } = await import('../src/qa/qaChecks');
    let codes: number[] = [];
    let reads = 0;
    const studio = createProcessStudio({
      getSignals: () => {
        reads++;
        return {
          kind: 'streaming', pointCount: 10_653_336, crs: metreCrs,
          classification: codes.length ? 'partial' : 'none', classificationProvenance: codes.length ? 'producer' : 'none',
          groundClassified: codes.includes(2),
        };
      },
    });
    studio.refresh();
    expect(checkReason(studio.panel, 'Classification')).toBe(STREAM_CLASSES_PENDING);
    codes = [2, 6];
    studio.refreshOnClassCodes([6, 2]);
    expect(checkReason(studio.panel, 'Classification')).not.toBe(STREAM_CLASSES_PENDING);
    expect(checkReason(studio.panel, 'Terrain readiness')).toMatch(/^Producer class 2 ground is present/);
    // The same codes again (in any order) do not repaint; a new code does.
    const before = reads;
    studio.refreshOnClassCodes([2, 6]);
    expect(reads).toBe(before);
    studio.refreshOnClassCodes([2, 6, 9]);
    expect(reads).toBeGreaterThan(before);
    // Any other repaint (a scan change) clears the memory, so the next arrival repaints.
    studio.refresh();
    const afterRefresh = reads;
    studio.refreshOnClassCodes([2, 6, 9]);
    expect(reads).toBeGreaterThan(afterRefresh);
  });

  it('the streamed-class hook in main.ts refreshes the studio', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const main = readFileSync(resolve(__dirname, '../src/main.ts'), 'utf8').replace(/\/\/[^\n]*/g, ' ');
    const at = main.indexOf('viewer.onStreamingNodeClasses = ');
    expect(at).toBeGreaterThan(-1);
    const hook = main.slice(at, main.indexOf('};', at));
    expect(hook).toMatch(/processStudio\.refreshOnClassCodes\(classLegendPanel\.presentCodes\(\)\)/);
  });
});
