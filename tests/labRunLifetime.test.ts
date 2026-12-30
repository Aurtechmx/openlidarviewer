/**
 * labRunLifetime.test.ts: one rule for how long a Flow Pulse run or Terrain
 * Access route lives. It lives while the terrain result it was built on can
 * be current again. A clip box change or another active scan only holds it:
 * Results lists it as Out of date and its 3D layers are hidden. A class edit
 * on a scan that result read, any coordinate system change, every scan
 * closing, and a new terrain result end it: it leaves Results and its 3D
 * layers are released. A class edit on a scan that result did not read
 * leaves it as it was.
 *
 * Each event goes through the path the app takes: the terrain runner's
 * cache clear for a class edit and for every scan closing, the frame-change
 * wiring for a coordinate system change, and the held terrain surfaces for
 * the rest.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  announceTerrainSurfaces,
  labRun,
  publishLabRun,
  resetResultSignalsForTest,
  restateLabRuns,
  type LabKind,
  type TerrainSurfaces,
} from '../src/app/results/resultSignals';
import { classEditEndsLabRuns, wireFrameChange, type HeldRunSources } from '../src/app/classLegendRefresh';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { registerFlightPathReplacer, registerImageLayerReplacer } from '../src/lazyChunks';
import { acquireFlowOverlay, disposePersistentFlowOverlay } from '../src/ui/fieldSimulation/flowPulseLab';
import { acquireTerrainAccessOverlay, disposePersistentTerrainAccessOverlay } from '../src/ui/fieldSimulation/terrainAccessLab';
import { buildFlowAccumulationBuffers, flowOverlayFrame } from '../src/render/flowOverlayGeometry';
import { runFlowPulse, FLOW_PULSE_DEFAULTS, type FlowRunIdentity } from '../src/simulation/flowPulse/flowPulseRunner';
import type { HorizontalScale } from '../src/simulation/flowPulse/dtmFlowGrid';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { fakeHost } from './helpers/sceneOverlayHost';

const projected: HorizontalScale = { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true };

function dtmOf(rows: readonly (readonly number[])[]): DtmGrid {
  const h = rows.length, w = rows[0]!.length, n = w * h;
  const z = new Float32Array(n);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) z[r * w + c] = rows[r]![c]!;
  return {
    z, coverage: new Uint8Array(n).fill(2), confidence: new Float32Array(n).fill(100),
    counts: new Uint32Array(n).fill(1), interpDistanceCells: new Float32Array(n),
    cols: w, rows: h, cellSizeM: 1, originH1: 0, originH2: 0,
    crs: 'EPSG:32610', horizontalEpsg: 32610, verticalDatum: null, verticalEpsg: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n,
    analyzedPointCount: n, withheldExcluded: true, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}

const identity: FlowRunIdentity = {
  layerId: 'a', filename: 'a.laz', sourceDigest: 'aaaa',
  analysisInputDigest: 'bbbb', build: 'test-build', id: 'run-1',
  generatedAt: '2026-01-01T00:00:00.000Z', processingManifestHead: null,
};

const KINDS: readonly LabKind[] = ['flow-pulse', 'terrain-access'];

/** The held terrain result the Analyse workspace would report. */
let now: TerrainSurfaces = { held: null, current: null };
function hold(held: object | null, current: boolean): void {
  now = { held, current: current ? held : null };
  restateLabRuns();
}

/** The runner the app builds; its cache clear is the class-edit and scan-close path. */
function runner() {
  return createTerrainAnalysisRunner({
    getViewer: () => null as never,
    getAnalysePanel: () => null as never,
    getActiveId: () => 'a',
    crsService: { current: () => null, context: () => null } as never,
  });
}

/** A run on scan a, with its drainage lines drawn in 3D and both lab runs listed. */
function analysed() {
  const host = fakeHost();
  const dtm = dtmOf([[4, 3, 2], [3, 2, 1], [2, 1, 0]]);
  announceTerrainSurfaces(() => now);
  hold(dtm, true);
  const outcome = runFlowPulse(dtm, projected, { ...FLOW_PULSE_DEFAULTS }, identity);
  if (!outcome.ok) throw new Error(`fixture run refused: ${outcome.code}`);
  acquireFlowOverlay(host, () => false, dtm)!
    .setAccumulation(buildFlowAccumulationBuffers(outcome.grid, outcome.routed, outcome.accumulation, flowOverlayFrame('z', 0, 0, 1)));
  acquireTerrainAccessOverlay(host, () => false, dtm);
  for (const kind of KINDS) publishLabRun(kind, { outcome: { ok: true }, layerId: 'a', filename: 'a.laz', surface: dtm });
  return { host, dtm };
}

const listed = (): LabKind[] => KINDS.filter((k) => labRun(k) !== null);
const drawn = (host: ReturnType<typeof fakeHost>): boolean => host.objects.some((o) => o.visible);

/** The held result of a run on scan a that read scans a and c. */
const panelOf = (run: HeldRunSources | null) => ({ resultRef: () => run });
const readAC: HeldRunSources = { scanId: 'a', sources: ['a', 'c'] };

/** A scripted CRS service: each fire broadcasts at the next revision. */
function crsService(revisions: number[]) {
  let fn: ((r: null) => void) | null = null;
  let i = 0;
  return {
    subscribe: (f: (r: null) => void) => { fn = f; },
    crsRevision: () => revisions[Math.min(i, revisions.length - 1)]!,
    fire: () => { i++; fn?.(null); },
  };
}

beforeEach(() => {
  disposePersistentFlowOverlay();
  disposePersistentTerrainAccessOverlay();
  resetResultSignalsForTest();
  now = { held: null, current: null };
});

describe('a change that only holds the terrain result keeps the lab runs', () => {
  it('a clip box change lists them as out of date with their 3D layers hidden, and the clip put back shows them again', () => {
    const { host, dtm } = analysed();
    hold(dtm, false);
    expect(listed()).toEqual(KINDS);
    expect(drawn(host)).toBe(false);
    hold(dtm, true);
    expect(listed()).toEqual(KINDS);
    expect(drawn(host)).toBe(true);
  });

  it('another scan made active holds them the same way until the analysed scan is active again', () => {
    const { host, dtm } = analysed();
    // The workspace reads a foreign result as held, not current.
    hold(dtm, false);
    expect(listed()).toEqual(KINDS);
    expect(host.objects.length).toBeGreaterThan(0);
    hold(dtm, true);
    expect(drawn(host)).toBe(true);
  });
});

describe('a class edit', () => {
  it('on a scan the held result did not read keeps the runs and their 3D layers', () => {
    const { host } = analysed();
    const r = runner();
    expect(classEditEndsLabRuns(panelOf(readAC), 'b')).toBe(false);
    r.abortAndClearCache({ keepResult: !classEditEndsLabRuns(panelOf(readAC), 'b'), editedScan: 'b' });
    expect(listed()).toEqual(KINDS);
    expect(drawn(host)).toBe(true);
  });

  for (const id of ['a', 'c']) {
    it(`on scan ${id}, which the held result read, ends the runs and releases their 3D layers`, () => {
      const { host } = analysed();
      const r = runner();
      expect(classEditEndsLabRuns(panelOf(readAC), id)).toBe(true);
      r.abortAndClearCache({ keepResult: !classEditEndsLabRuns(panelOf(readAC), id), editedScan: id });
      expect(listed()).toEqual([]);
      expect(host.objects).toHaveLength(0);
    });
  }

  it('is judged by the held result\'s own scan when the run did not record what it read', () => {
    const unknown: HeldRunSources = { scanId: 'a', sources: null };
    expect(classEditEndsLabRuns(panelOf(unknown), 'a')).toBe(true);
    expect(classEditEndsLabRuns(panelOf(unknown), 'b')).toBe(false);
    // No scan recorded, or no result held: nothing is kept.
    expect(classEditEndsLabRuns(panelOf({ scanId: null, sources: null }), 'b')).toBe(true);
    expect(classEditEndsLabRuns(panelOf(null), 'b')).toBe(true);
    expect(classEditEndsLabRuns(null, 'b')).toBe(true);
  });
});

describe('a coordinate system change', () => {
  it('ends the runs on a scan with only producer classes, where no terrain cache is cleared', () => {
    const { host } = analysed();
    const r = runner();
    const svc = crsService([1, 1, 2]);
    let cleared = 0;
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {},
      // No derived or filled classes: nothing to invalidate.
      invalidate: () => [], clearTerrainCache: () => { cleared += 1; }, noteStale: () => {},
      endLabRuns: () => r.endLabRuns(),
    });
    // The same frame resolved again (a second tile of one survey) is no change.
    svc.fire();
    expect(listed()).toEqual(KINDS);
    svc.fire();
    expect(cleared).toBe(0);
    expect(listed()).toEqual([]);
    expect(host.objects).toHaveLength(0);
  });

  it('places the image layers and the flight path again on a scan with only producer classes', () => {
    const r = runner();
    const svc = crsService([1, 1, 2]);
    const placed: string[] = [];
    registerImageLayerReplacer(() => placed.push('image'));
    registerFlightPathReplacer(() => placed.push('path'));
    try {
      wireFrameChange({
        crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {},
        invalidate: () => [], clearTerrainCache: () => {}, noteStale: () => {}, endLabRuns: () => r.endLabRuns(),
      });
      svc.fire();
      expect(placed).toEqual([]);
      svc.fire();
      expect(placed).toEqual(['image', 'path']);
    } finally {
      registerImageLayerReplacer(null);
      registerFlightPathReplacer(null);
    }
  });

  it('ends them while another scan is active too, since the held result cannot be current again', () => {
    const { host, dtm } = analysed();
    hold(dtm, false);
    const r = runner();
    const svc = crsService([1, 2]);
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {},
      invalidate: () => [], clearTerrainCache: () => {}, noteStale: () => {}, endLabRuns: () => r.endLabRuns(),
    });
    svc.fire();
    expect(listed()).toEqual([]);
    expect(host.objects).toHaveLength(0);
  });
});

describe('the result itself going', () => {
  it('every scan closing ends the runs', () => {
    const { host } = analysed();
    runner().abortAndClearCache();
    expect(listed()).toEqual([]);
    expect(host.objects).toHaveLength(0);
  });

  it('a new terrain result ends the runs', () => {
    const { host } = analysed();
    hold(dtmOf([[1, 1, 1], [1, 1, 1], [1, 1, 1]]), true);
    expect(listed()).toEqual([]);
    expect(host.objects).toHaveLength(0);
  });
});

describe('the shell wiring', () => {
  it('a class edit keeps the lab runs only when the held result did not read the edited scan, and a frame change ends them', async () => {
    const fs = await import('node:fs');
    const main = fs.readFileSync('src/main.ts', 'utf8');
    expect(main).toMatch(/clearTerrainCache: \(\) => terrainRunner\.abortAndClearCache\(\{ keepResult: !classEditEndsLabRuns\(analysePanel, id\), editedScan: id \}\)/);
    const i = main.indexOf('wireFrameChange({');
    expect(main.slice(i, i + 900)).toMatch(/endLabRuns: \(\) => terrainRunner\.endLabRuns\(\)/);
  });
});
