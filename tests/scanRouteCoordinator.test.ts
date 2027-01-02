/**
 * scanRouteCoordinator.test.ts
 *
 * The scan route over fake ports: detection routes the panels, a manual
 * override wins and pins, a streaming re-evaluation only rescues an interior
 * or object misread on a sparse frame, the settled one-shot spends only on a
 * landed verdict, and the run-terrain hatch fires for the explicit override
 * alone. The classifier is injected, so each case names its verdict outright.
 * Metrics run on a small real box of points. The routing service is the real
 * one over a bare context, with its timer replaced by a queue the test drains.
 * Nothing here touches a panel or the Viewer. A view spy per port method
 * records what the route asked for. Each case reads the last call it cares about.
 * A later block pins that a CRS change on the routed scan gathers and
 * measures again under the new frame, as a reopen would, and only when the
 * frame's units or its horizontal reference moved. The last block pins the
 * same for a clip box change, after a debounce, and that an export reads the
 * clip in force, also after a clip change made while another scan was active.
 * The final block pins that a report is never measured from another layer's
 * points while its own scan is hidden, locked or not combined with the shown
 * layers, and that it is measured again once the gather reads the scan.
 * An isolate on another layer, which hides the scan while its own checkbox is
 * on, is named as such, and following the reason measures the scan again.
 * No reason says its step measures the scan: under a clip box that keeps none
 * of the points read, or only Withheld ones, following it leads to the clip
 * box reason, and turning the clip off then measures the scan.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createScanRouteCoordinator,
  treatAsDisabledFor,
  CLIP_REMEASURE_DEBOUNCE_MS,
  REPORT_SCAN_CLIP_EMPTY,
  type RouteGeometry,
  type ScanRouteCoordinatorDeps,
  type ScanRouteViewPort,
} from '../src/app/scanRouteCoordinator';
import { createScanRouteService } from '../src/app/ScanRouteService';
import type { AppContext } from '../src/app/appContext';
import type { Truncation } from '../src/io/truncation';
import type { ScanShape, SpaceKind } from '../src/terrain/scanShape';
import { settleTerrainGatherFrame, gatherDeclineCause, MIXED_FRAME_REASON, MIXED_GLTF_FRAME_REASON, UNPROVEN_FRAME_REASON } from '../src/terrain/gatherUpAxis';
import { CLIP_KEEPS_NO_COMBINED_POINTS, CLIP_KEEPS_NO_POINTS, CLIP_KEEPS_ONLY_WITHHELD, clipDeclineReason, clipLayersLeftOut, sampleStridedTerrain } from '../src/render/terrainStreamSample';
import type { ClipBox } from '../src/render/clip/clipBox';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { spaceContextStillCurrent } from '../src/export/exportScanIdentity';
import { CrsService } from '../src/geo/CrsService';
import { routeUnitFrame } from '../src/app/scanRouteCoordinator';
import { objectMetrics } from '../src/terrain/objectMetrics';
import type { CrsInfo } from '../src/io/crs';
import { gatherReadsLayer, integrableEntries } from '../src/render/integrableClouds';
import { reportScanLeftOut, REPORT_SCAN_HIDDEN, REPORT_SCAN_LOCKED, REPORT_SCAN_HIDDEN_LOCKED, REPORT_SCAN_NOT_COMBINED,
  REPORT_SCAN_ISOLATED, REPORT_SCAN_ISOLATED_HIDDEN, REPORT_SCAN_ISOLATED_LOCKED, REPORT_SCAN_ISOLATED_HIDDEN_LOCKED,
  REPORT_SCAN_HIDDEN_APART, REPORT_SCAN_LOCKED_APART, REPORT_SCAN_HIDDEN_LOCKED_APART, REPORT_SCAN_ISOLATED_APART,
  REPORT_SCAN_ISOLATED_HIDDEN_APART, REPORT_SCAN_ISOLATED_LOCKED_APART, REPORT_SCAN_ISOLATED_HIDDEN_LOCKED_APART, reportKindMismatch } from '../src/app/scanRouteCoordinator';
import type { LayerCompatibility } from '../src/model/layerCompatibility';
import { resolveVisibility, nextSolo, type LayerInfo } from '../src/model/layerModel';

function box(n = 400): Float32Array {
  const p = new Float32Array(n * 3);
  let s = 7;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0xffffffff);
  for (let i = 0; i < n; i++) {
    p[i * 3] = rnd() * 10;
    p[i * 3 + 1] = rnd() * 8;
    p[i * 3 + 2] = rnd() * 3;
  }
  return p;
}

const shapeFor = (verdict: SpaceKind): ScanShape =>
  ({
    nonTerrain: verdict !== 'terrain',
    spaceKind: verdict,
    up: 'z',
    aspect: 1,
    overhangFraction: 0,
    wallCoverage: 0,
    floorCoverage: 0,
    ceilingCoverage: 0,
    topVegFraction: 0,
  }) as unknown as ScanShape;

interface Harness {
  deps: ScanRouteCoordinatorDeps;
  view: { [K in keyof ScanRouteViewPort]: ReturnType<typeof vi.fn> };
  verdict: { value: SpaceKind | null };
  detect: { value: SpaceKind | null; throws?: boolean };
  geometry: { resident: number; gathered: RouteGeometry | null };
  frame: { unit: number; vert: number; known: boolean; horizontal: boolean; rev: number; target: string | null; clip: string };
  scheduled: Array<() => void>;
  log: string[];
}

function harness(over: Partial<{ detect: SpaceKind | null; unit: number; vert: number; known: boolean; residentOnly: boolean; log: boolean }> = {}): Harness {
  const ctx = { scanRoute: { overridden: false, typeOverride: 'auto' } } as unknown as AppContext;
  const routing = createScanRouteService(ctx);
  const scheduled: Array<() => void> = [];
  routing.schedule = (run) => { scheduled.push(run); };
  routing.cancelScheduled = () => { scheduled.length = 0; };
  const verdict = { value: null as SpaceKind | null };
  const detect = { value: over.detect === undefined ? 'terrain' : over.detect, throws: false };
  const geometry = {
    resident: 1000,
    gathered: { positions: box(), residentOnly: over.residentOnly ?? false, totalPoints: 1000 } as RouteGeometry | null,
  };
  const frame = { unit: over.unit ?? 1, vert: over.vert ?? over.unit ?? 1, known: over.known ?? true, horizontal: false, rev: 3, target: 'scan-1' as string | null, clip: '' };
  const view = {
    setObjectScanType: vi.fn(), setAnalyseScanType: vi.fn(), showSpace: vi.fn(), showObject: vi.fn(),
    setObjectVisible: vi.fn(), setAnalyseVisible: vi.fn(), setDockAnalyse: vi.fn(), expandAnalyseAndRunTerrain: vi.fn(),
  };
  const log: string[] = [];
  const deps: ScanRouteCoordinatorDeps = {
    routing,
    geometry: {
      gatherForRouting: () => geometry.gathered,
      residentPointTotal: () => geometry.resident,
      hasRgb: () => false,
    },
    frame: {
      linearUnitToMetres: () => frame.unit,
      verticalUnitToMetres: () => frame.vert,
      linearUnitKnown: () => frame.known,
      horizontalCrs: () => frame.horizontal,
      exportTargetId: () => frame.target,
      crsRevision: () => frame.rev,
      clipKey: () => frame.clip,
      basename: () => 'tile',
    },
    verdict: { get: () => verdict.value, set: (v) => { verdict.value = v; } },
    view,
    log: over.log ? (line) => log.push(line) : undefined,
    classify: () => {
      if (detect.throws) throw new Error('classifier failed');
      if (detect.value === null) throw new Error('undecidable');
      return shapeFor(detect.value);
    },
  };
  return { deps, view, verdict, detect, geometry, frame, scheduled, log };
}

describe('scan route coordinator', () => {
  let h: Harness;
  beforeEach(() => { h = harness(); });

  it('terrain detected: Analyse shown, Object hidden, no terrain run', () => {
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.verdict.value).toBe('terrain');
    expect(h.view.setAnalyseVisible).toHaveBeenLastCalledWith(true);
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(false);
    expect(h.view.setDockAnalyse).toHaveBeenLastCalledWith(true, true);
    expect(h.view.expandAnalyseAndRunTerrain).not.toHaveBeenCalled();
    expect(c.spaceExport()).toBeNull();
  });

  it('interior detected: space report shown, Terrain segment disabled with its reason', () => {
    h = harness({ detect: 'interior' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.view.showSpace).toHaveBeenCalledTimes(1);
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(true);
    expect(h.view.setAnalyseVisible).toHaveBeenLastCalledWith(false);
    const [override, effective, disabled, committed] = h.view.setAnalyseScanType.mock.calls.at(-1)![0];
    expect(override).toBe('auto');
    expect(effective).toBe('interior');
    expect(disabled?.terrain).toMatch(/reads as an interior/);
    expect(committed).toBe(true); // settled at open: soft-committed
    const ctx = c.spaceExport();
    expect(ctx?.spaceKind).toBe('interior');
    expect(ctx?.object).toBeNull();
    expect(ctx?.targetId).toBe('scan-1');
    expect(ctx?.basename).toBe('tile');
  });

  it('the export names the axis a Y-up scan is stored with, and its points count as Z-up', () => {
    h = harness({ detect: 'interior' });
    h.geometry.gathered = { ...h.geometry.gathered!, sourceUpAxis: 'y' };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(c.spaceExport()?.storedUpAxis).toBe('y');
    expect(c.spaceExport()?.upAxis).toBe('z');
  });

  it('a report read from two shown scans names both, and the names stay as gathered', () => {
    h = harness({ detect: 'interior' });
    const names: Record<string, string> = { 'scan-1': 'east', 'scan-2': 'west' };
    h.deps = { ...h.deps, frame: { ...h.deps.frame, basename: () => 'east', layerName: (id: string) => names[id] ?? null } };
    h.geometry.gathered = { ...h.geometry.gathered!, sourceEpochs: { 'scan-1': 1, 'scan-2': 1 } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.view.showSpace.mock.calls.at(-1)![3]).toBe(2);
    delete names['scan-2']; // the other scan closes after the gather
    const ctx = c.spaceExport();
    expect(ctx?.basename).toBe('east');
    expect(ctx?.combinedWith).toEqual(['west']);
  });

  describe('when a file was not read whole', () => {
    const cut = { read: 400, declared: 90_000 };
    const low = { read: 100, declared: 300, lowCount: true };
    /** The export context of a report read from `ids`, with the truncation of each scan by id. */
    const contextOf = (ids: readonly string[], cuts: Record<string, Truncation | null>) => {
      h = harness({ detect: 'interior' });
      const names: Record<string, string> = { 'scan-1': 'east', 'scan-2': 'west', 'scan-3': 'north' };
      h.deps = { ...h.deps, frame: { ...h.deps.frame, basename: () => 'east', layerName: (id: string) => names[id] ?? null, truncation: (id: string) => cuts[id] ?? null } };
      h.geometry.gathered = { ...h.geometry.gathered!, sourceEpochs: Object.fromEntries(ids.map((id) => [id, 1])) };
      const c = createScanRouteCoordinator(h.deps);
      c.beginScan(true);
      return c.spaceExport()!;
    };

    it('one scan carries its own truncation and the coverage note', () => {
      const ctx = contextOf(['scan-1'], { 'scan-1': cut, 'scan-2': low });
      expect(ctx).toMatchObject({ truncation: cut, coverageNote: 'Truncated: 400 of 90,000 points read' });
      expect(ctx).not.toHaveProperty('truncations');
    });

    it('several scans carry the truncation of each cut one by name', () => {
      const ctx = contextOf(['scan-1', 'scan-2', 'scan-3'], { 'scan-1': cut, 'scan-3': low });
      expect(ctx.truncations).toEqual([{ name: 'east', truncation: cut }, { name: 'north', truncation: low }]);
      expect(ctx).not.toHaveProperty('truncation');
      expect(ctx).not.toHaveProperty('coverageNote');
    });

    it('the cut scan is named when it is not the active one', () => {
      expect(contextOf(['scan-1', 'scan-2'], { 'scan-2': cut }).truncations).toEqual([{ name: 'west', truncation: cut }]);
    });

    it('whole scans carry none', () => {
      for (const ids of [['scan-1'], ['scan-1', 'scan-2']]) {
        const ctx = contextOf(ids, {});
        for (const key of ['truncation', 'truncations', 'coverageNote']) expect(ctx).not.toHaveProperty(key);
      }
    });
  });

  it('a clip that keeps points of only the active scan names no other scan', () => {
    h = harness({ detect: 'interior' });
    const sources: Record<string, object> = { 'scan-1': {}, 'scan-2': {} };
    const names: Record<string, string> = { 'scan-1': 'east', 'scan-2': 'west' };
    h.deps = {
      ...h.deps,
      frame: { ...h.deps.frame, basename: () => 'east', layerName: (id: string) => names[id] ?? null },
      geometry: { ...h.deps.geometry, ownSource: () => sources['scan-1'], sourceOf: (id: string) => sources[id] ?? null },
    };
    h.geometry.gathered = { ...h.geometry.gathered!, sourceEpochs: { 'scan-1': 1, 'scan-2': 1 }, clip: { kept: 3, mode: 'keep-inside', keptSources: [sources['scan-1']] } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.view.showSpace.mock.calls.at(-1)).toHaveLength(2);
    expect(c.spaceExport()).not.toHaveProperty('combinedWith');
  });

  it('a report read from the active scan alone carries no combined names', () => {
    h = harness({ detect: 'interior' });
    h.geometry.gathered = { ...h.geometry.gathered!, sourceEpochs: { 'scan-1': 1 } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.view.showSpace.mock.calls.at(-1)).toHaveLength(2);
    expect(c.spaceExport()).not.toHaveProperty('combinedWith');
  });

  it('object detected: object metrics and a copied export context', () => {
    h = harness({ detect: 'object' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.view.showObject).toHaveBeenCalledTimes(1);
    const ctx = c.spaceExport()!;
    expect(ctx.spaceKind).toBe('object');
    expect(ctx.object).not.toBeNull();
    expect(ctx.positions).not.toBe(h.geometry.gathered!.positions);
    expect(ctx.positions).toEqual(h.geometry.gathered!.positions);
  });

  it('unknown detection at open: Analyse stays available, nothing committed', () => {
    h = harness({ detect: null });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.verdict.value).toBeNull();
    expect(h.view.setAnalyseVisible).toHaveBeenLastCalledWith(true);
    expect(c.detectionCommitted()).toBe(false);
  });

  it('a throwing classifier is treated as undecided, never as a crash', () => {
    h.detect.throws = true;
    const c = createScanRouteCoordinator(h.deps);
    expect(() => c.beginScan(true)).not.toThrow();
    expect(h.view.setAnalyseVisible).toHaveBeenLastCalledWith(true);
  });

  it('manual terrain override on an interior: runs terrain and pins', () => {
    h = harness({ detect: 'interior' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    c.setTypeOverride('terrain');
    expect(h.verdict.value).toBe('terrain');
    expect(h.view.expandAnalyseAndRunTerrain).toHaveBeenCalledTimes(1);
    expect(h.deps.routing.pinned).toBe(true);
    expect(c.detectionCommitted()).toBe(false);
    // Pinned: a streaming re-route is a no-op.
    h.geometry.resident = 1_000_000;
    c.onStreamingNodeReady();
    expect(h.scheduled).toHaveLength(0);
  });

  it('manual object and interior overrides route by themselves with no detection', () => {
    h = harness({ detect: null });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    c.setTypeOverride('object');
    expect(h.view.showObject).toHaveBeenCalledTimes(1);
    expect(h.verdict.value).toBe('object');
    c.setTypeOverride('interior');
    expect(h.view.showSpace).toHaveBeenCalledTimes(1);
    expect(h.verdict.value).toBe('interior');
  });

  it('a forced non-terrain route with no geometry keeps the panel alive, empty', () => {
    h = harness({ detect: null });
    h.geometry.gathered = null;
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    c.setTypeOverride('interior');
    expect(h.view.showSpace).toHaveBeenLastCalledWith(null, null);
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(true);
    expect(c.spaceExport()).toBeNull();
  });

  it('streaming re-route: growth-gated and debounced, rescues an interior misread', () => {
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false); // sparse early frame read as terrain
    expect(h.verdict.value).toBe('terrain');
    h.geometry.resident = 1200; // below the growth factor
    c.onStreamingNodeReady();
    expect(h.scheduled).toHaveLength(0);
    h.geometry.resident = 2000;
    h.detect.value = 'interior';
    c.onStreamingNodeReady();
    expect(h.scheduled).toHaveLength(1);
    h.scheduled[0]();
    expect(h.verdict.value).toBe('interior');
    expect(h.view.showSpace).toHaveBeenCalledTimes(1);
  });

  it('a streaming re-route never flips the session TO terrain', () => {
    h = harness({ detect: 'interior' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    h.detect.value = 'terrain';
    h.geometry.resident = 5000;
    c.onStreamingNodeReady();
    h.scheduled[0]();
    expect(h.verdict.value).toBe('interior');
  });

  it('settled one-shot: soft-commits the standing verdict once, then stays spent', () => {
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    expect(c.detectionCommitted()).toBe(false);
    const facts = { hierarchyDepth: 3, residentPointCount: 4000, residentAtDepth: () => true };
    c.onStreamingSettled(facts);
    expect(c.detectionCommitted()).toBe(true);
    const calls = h.view.setAnalyseScanType.mock.calls.length;
    c.onStreamingSettled({ ...facts, residentPointCount: 9000 });
    expect(h.view.setAnalyseScanType.mock.calls.length).toBe(calls);
  });

  it('settled poll waits for the depth gate', () => {
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    c.onStreamingSettled({ hierarchyDepth: 3, residentPointCount: 4000, residentAtDepth: () => false });
    expect(c.detectionCommitted()).toBe(false);
  });

  it('a refused settled verdict keeps the one-shot armed until the geometry changes', () => {
    h = harness({ detect: 'interior' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    h.detect.value = 'terrain'; // a ceiling-heavy frame against a standing interior route: refused
    const facts = { hierarchyDepth: 2, residentPointCount: 4000, residentAtDepth: () => true };
    c.onStreamingSettled(facts);
    expect(c.detectionCommitted()).toBe(false);
    c.onStreamingSettled(facts); // same resident set: no retry
    h.detect.value = 'interior';
    c.onStreamingSettled({ ...facts, residentPointCount: 8000 });
    expect(c.detectionCommitted()).toBe(true);
  });

  it('an undecidable settled frame retries on the very next poll', () => {
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    h.detect.value = null;
    const facts = { hierarchyDepth: 2, residentPointCount: 4000, residentAtDepth: () => true };
    c.onStreamingSettled(facts);
    expect(c.detectionCommitted()).toBe(false);
    h.detect.value = 'terrain';
    c.onStreamingSettled(facts); // identical resident count, but the last frame was undecided
    expect(c.detectionCommitted()).toBe(true);
  });

  it('RGB and unit facts reach the metrics, and feet convert for the object measure', () => {
    h = harness({ detect: 'object', unit: 0.3048, known: true });
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, hasRgb: () => true } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    const ctx = c.spaceExport()!;
    expect(ctx.unitToMetres).toBeCloseTo(0.3048, 6);
    expect(ctx.unitKnown).toBe(true);
    const metres = createScanRouteCoordinator(harness({ detect: 'object', unit: 1, known: true }).deps);
    metres.beginScan(true);
    // Feet scaled to metres shrink the measured extent against the metre run.
    expect(ctx.object!.longestDimensionM).toBeLessThan(metres.spaceExport()!.object!.longestDimensionM);
    expect(ctx.object!.longestDimensionM).toBeCloseTo(metres.spaceExport()!.object!.longestDimensionM * 0.3048, 3);
  });

  it('an unknown unit is carried as unknown, never dressed as metres', () => {
    h = harness({ detect: 'interior', unit: 1, known: false });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(c.spaceExport()!.unitKnown).toBe(false);
  });

  it('a resident-only gather is recorded on the metrics', () => {
    h = harness({ detect: 'interior', residentOnly: true });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    expect(c.spaceExport()!.space.reasons.join(' ')).toMatch(/streamed-in/i);
  });

  it('reset forgets the scan: verdict, export context, pending re-route', () => {
    h = harness({ detect: 'object' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(false);
    h.geometry.resident = 5000;
    c.onStreamingNodeReady();
    expect(h.scheduled).toHaveLength(1);
    c.reset();
    expect(h.scheduled).toHaveLength(0);
    expect(c.spaceExport()).toBeNull();
    expect(h.verdict.value).toBeNull();
    expect(h.deps.routing.typeOverride).toBe('auto');
  });

  it('the debug line names the verdict and the sample', () => {
    h = harness({ log: true });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(h.log[0]).toMatch(/^\[scan-type\] open verdict=terrain .* sampled=400 resident=1000$/);
  });

  it('treatAsDisabledFor names the detected kind and the hatch', () => {
    expect(treatAsDisabledFor('terrain')).toBeUndefined();
    expect(treatAsDisabledFor(null)).toBeUndefined();
    expect(treatAsDisabledFor('object')!.terrain).toMatch(/compact object.*Run terrain contours anyway/);
  });
});

describe('the space or object report follows a CRS change on the routed scan', () => {
  const UNVERIFIED = 'Coordinate units are unverified';
  const lastObject = (h: Harness) => h.view.showObject.mock.calls.at(-1)! as [
    { obb: { lengthM: number } } | null,
    { linearUnit: { known: boolean }; reasons: string[] } | null,
    ScanShape | null,
  ];

  it('an object report moves from source units to metres and back with the CRS', () => {
    const h = harness({ detect: 'object', unit: 1, known: false });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(lastObject(h)[1]!.linearUnit.known).toBe(false);
    expect(lastObject(h)[1]!.reasons.join(' ')).toContain(UNVERIFIED);

    // A metre CRS is chosen in the Inspector.
    h.frame.known = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    expect(h.view.showObject).toHaveBeenCalledTimes(2);
    expect(lastObject(h)[1]!.linearUnit.known).toBe(true);
    expect(lastObject(h)[1]!.reasons.join(' ')).not.toContain(UNVERIFIED);
    expect(lastObject(h)[2]).not.toBeNull();
    expect(c.spaceExport()!.crsRevision).toBe(4);
    expect(c.spaceExport()!.unitKnown).toBe(true);

    // "Use detected" puts the unknown frame back.
    h.frame.known = false;
    h.frame.rev = 5;
    c.remeasureForFrame();
    expect(lastObject(h)[1]!.linearUnit.known).toBe(false);
    expect(lastObject(h)[1]!.reasons.join(' ')).toContain(UNVERIFIED);
    expect(c.spaceExport()!.crsRevision).toBe(5);
    expect(c.spaceExport()!.unitKnown).toBe(false);
  });

  it('the figures scale with the new unit, on a fresh routing gather', () => {
    const h = harness({ detect: 'object', unit: 1, known: true });
    const gather = vi.fn(() => h.geometry.gathered);
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, gatherForRouting: gather } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    const metres = c.spaceExport()!.object!.obb.lengthM;
    h.frame.unit = 0.3048;
    h.frame.vert = 0.3048;
    h.frame.rev = 4;
    c.remeasureForFrame();
    expect(gather).toHaveBeenCalledTimes(2);
    expect(gather).toHaveBeenLastCalledWith(60_000);
    expect(c.spaceExport()!.unitToMetres).toBeCloseTo(0.3048, 6);
    expect(c.spaceExport()!.object!.obb.lengthM).toBeCloseTo(metres * 0.3048, 3);
  });

  it('an interior report re-measures through showSpace', () => {
    const h = harness({ detect: 'interior', unit: 1, known: false });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    h.frame.known = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    expect(h.view.showSpace).toHaveBeenCalledTimes(2);
    expect((h.view.showSpace.mock.calls.at(-1)![0] as { linearUnit: { known: boolean } }).linearUnit.known).toBe(true);
    expect(h.view.showObject).not.toHaveBeenCalled();
  });

  it('a report already measured under this frame is left alone, and one for another scan is measured for the active scan', () => {
    const h = harness({ detect: 'object', known: false });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    c.remeasureForFrame(); // same revision
    expect(h.view.showObject).toHaveBeenCalledTimes(1);
    h.frame.target = 'scan-2';
    h.frame.known = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    // The page and its export name the active scan, so the export is not refused as stale.
    expect(h.view.showObject).toHaveBeenCalledTimes(2);
    expect(c.spaceExport()!.targetId).toBe('scan-2');
    expect(c.spaceExport()!.crsRevision).toBe(4);
  });

  it('on Auto, another scan made active that reads as terrain gets the terrain route, and the routed scan gets its own route back', () => {
    const h = harness({ detect: 'object' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(c.spaceExport()!.targetId).toBe('scan-1');
    h.frame.target = 'scan-2';
    h.detect.value = 'terrain';
    c.remeasureForLayers();
    // The page shown is the terrain Analyse page, as the control says.
    expect(h.view.setAnalyseVisible).toHaveBeenLastCalledWith(true);
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(false);
    expect(h.view.expandAnalyseAndRunTerrain).not.toHaveBeenCalled();
    expect(c.spaceExport()).toBeNull();
    // Routed like a fresh open of a settled scan: Terrain is the selected pill.
    expect(h.view.setObjectScanType.mock.calls.at(-1)![0]).toEqual(['auto', 'terrain', undefined, true]);
    expect(h.view.setAnalyseScanType.mock.calls.at(-1)![0]).toEqual(['auto', 'terrain', undefined, true]);
    // Back on the first scan (the active-scan change calls remeasureForClip):
    // routed as an object again, measured and stamped for it.
    h.frame.target = 'scan-1';
    h.detect.value = 'object';
    c.remeasureForClip();
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(true);
    expect(h.view.setAnalyseVisible).toHaveBeenLastCalledWith(false);
    expect(h.view.showObject.mock.calls.at(-1)![0]).not.toBeNull();
    expect(c.spaceExport()!.targetId).toBe('scan-1');
    expect(h.view.setObjectScanType.mock.calls.at(-1)![0][1]).toBe('object');
  });

  it('a pinned route keeps its page for another scan that reads as terrain and says why', () => {
    const h = harness({ detect: 'object' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    h.deps.routing.pin();
    h.frame.target = 'scan-2';
    h.detect.value = 'terrain';
    c.remeasureForLayers();
    expect(h.view.showObject.mock.calls.at(-1)).toEqual([null, null, null, reportKindMismatch('object', 'terrain')]);
    expect(reportKindMismatch('object', 'terrain')).toBe('The active scan reads as terrain, so it is not measured as an object. Choose Object under "Treat scan as" to measure it.');
    expect(h.view.setAnalyseVisible).not.toHaveBeenLastCalledWith(true);
    expect(c.spaceExport()).toBeNull();
  });

  it('a scan made active after a layer round trip is measured and stamped for that scan again', () => {
    const h = harness({ detect: 'object' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    h.frame.target = 'scan-2';
    c.remeasureForLayers();
    expect(c.spaceExport()!.targetId).toBe('scan-2');
    h.frame.target = 'scan-1';
    c.remeasureForLayers();
    expect(c.spaceExport()!.targetId).toBe('scan-1');
    expect(h.view.showObject).toHaveBeenCalledTimes(3);
  });

  it('a "Treat scan as" choice keeps its kind on another scan, and the control shows the active scan', () => {
    const h = harness({ detect: 'interior' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    c.setTypeOverride('object');
    // The routed scan reads as an interior, so its control greys out Terrain.
    expect(h.view.setObjectScanType.mock.calls.at(-1)![0]).toEqual(['object', 'object', treatAsDisabledFor('interior'), false]);
    h.frame.target = 'scan-2';
    h.detect.value = 'terrain';
    c.remeasureForLayers();
    expect(h.view.showObject.mock.calls.at(-1)![0]).not.toBeNull();
    expect(c.spaceExport()!.targetId).toBe('scan-2');
    expect(h.view.setObjectScanType.mock.calls.at(-1)![0]).toEqual(['object', 'object', undefined, false]);
  });

  it('a terrain route and a closed scan have no report to re-measure', () => {
    const h = harness({ detect: 'terrain' });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    h.frame.rev = 4;
    c.remeasureForFrame();
    expect(h.view.showObject).not.toHaveBeenCalled();
    expect(h.view.showSpace).not.toHaveBeenCalled();
    const o = harness({ detect: 'object' });
    const co = createScanRouteCoordinator(o.deps);
    co.beginScan(true);
    co.reset();
    o.frame.rev = 4;
    co.remeasureForFrame();
    expect(o.view.showObject).toHaveBeenCalledTimes(1);
  });

  // The viewer's gather settles the up axis from the format and the resolved
  // CRS (gatherUpAxis.ts), so the harness gathers through that same rule.
  const UTM = { kind: 'projected', epsg: 32612, name: 'WGS 84 / UTM zone 12N', linearUnit: 'metre', linearUnitToMetres: 1 } as never;
  /** A 6 x 8 m room, 3 m high, stored Y-up: floor and ceiling are planes in Y. */
  function yUpRoom(W = 6, D = 8, H = 3, step = 0.25): Float32Array {
    const t: number[] = [];
    const push = (x: number, up: number, z: number): void => { t.push(x, up, z); };
    for (let x = 0; x <= W; x += step) for (let z = 0; z <= D; z += step) { push(x, 0, z); push(x, H, z); }
    for (let u = 0; u <= H; u += step) for (let x = 0; x <= W; x += step) { push(x, u, 0); push(x, u, D); }
    for (let u = 0; u <= H; u += step) for (let z = 0; z <= D; z += step) { push(0, u, z); push(W, u, z); }
    return Float32Array.from(t);
  }
  function gatherAs(h: Harness, format: 'glb' | 'ply'): void {
    const stored = yUpRoom();
    let decline: string | null = null;
    h.deps = {
      ...h.deps,
      geometry: {
        ...h.deps.geometry,
        gatherForRouting: () => {
          const p = Float32Array.from(stored);
          const f = settleTerrainGatherFrame([{ format, crs: h.frame.horizontal ? UTM : null, detected: 'y' }], false, p);
          decline = f && !f.ok ? f.reason : null;
          return f?.ok ? { positions: p, residentOnly: false, totalPoints: p.length / 3 } : null;
        },
        declineReason: () => decline,
      },
    };
  }

  it('a glTF that the gather declines under the new CRS shows the empty report and no export', () => {
    const h = harness({ detect: 'object', known: false });
    gatherAs(h, 'glb');
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    expect(c.spaceExport()).not.toBeNull();

    h.frame.known = true;
    h.frame.horizontal = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    expect(h.view.showObject.mock.calls.at(-1)!.slice(0, 3)).toEqual([null, null, null]);
    expect(c.spaceExport()).toBeNull();

    // "Use detected" brings the figures back.
    h.frame.known = false;
    h.frame.horizontal = false;
    h.frame.rev = 5;
    c.remeasureForFrame();
    expect(lastObject(h)[0]).not.toBeNull();
    expect(c.spaceExport()!.crsRevision).toBe(5);
  });

  it('a PLY whose up axis depends on the CRS measures as a reopen under that CRS would', () => {
    const h = harness({ detect: 'interior', known: false });
    gatherAs(h, 'ply');
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    const before = c.spaceExport()!.space.dims;

    h.frame.known = true;
    h.frame.horizontal = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    const reopened = createScanRouteCoordinator(h.deps);
    reopened.beginScan(true);
    const after = c.spaceExport()!.space.dims;
    expect(after).toEqual(reopened.spaceExport()!.space.dims);
    // Rotated before, read as stored now: the height is a different axis.
    expect(after.heightM).not.toBeCloseTo(before.heightM, 3);
  });

  it('the same units and horizontal frame only restamp the export, with no new render', () => {
    const h = harness({ detect: 'object', known: true });
    const gather = vi.fn(() => h.geometry.gathered);
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, gatherForRouting: gather } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    const first = c.spaceExport()!;
    // Two picks with the same factors on this scan, each a new revision. (A
    // report shown while another scan is active is measured for that scan.)
    h.frame.rev = 4;
    c.remeasureForFrame();
    h.frame.rev = 5;
    c.remeasureForFrame();
    expect(h.view.showObject).toHaveBeenCalledTimes(1);
    expect(gather).toHaveBeenCalledTimes(1);
    expect(c.spaceExport()!.crsRevision).toBe(5);
    expect(c.spaceExport()!.object).toBe(first.object);
  });

  it('a geographic pick keeps the unit factors but changes the horizontal frame, so it re-measures', () => {
    const h = harness({ detect: 'object', known: false });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    h.frame.horizontal = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    expect(h.view.showObject).toHaveBeenCalledTimes(2);
  });

  it('an export captured before the change is refused; the panel and the new context share one measurement', () => {
    const h = harness({ detect: 'object', known: false });
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    const captured = c.spaceExport()!;
    h.frame.known = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    const live = { targetId: h.frame.target, crsRevision: h.frame.rev };
    expect(spaceContextStillCurrent(captured, live)).toBe(false);
    expect(spaceContextStillCurrent(c.spaceExport()!, live)).toBe(true);
    expect(lastObject(h)[0]).toBe(c.spaceExport()!.object);
    expect(lastObject(h)[1]).toBe(c.spaceExport()!.space);
  });

  it('a declined gather states its reason on the empty report, without the terrain wording', () => {
    const h = harness({ detect: 'object', known: false });
    gatherAs(h, 'glb');
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    h.frame.known = true;
    h.frame.horizontal = true;
    h.frame.rev = 4;
    c.remeasureForFrame();
    const [object, space, shape, reason] = h.view.showObject.mock.calls.at(-1)!;
    expect([object, space, shape]).toEqual([null, null, null]);
    expect(reason).toMatch(/^glTF stores Y as the up axis by specification/);
    expect(reason).not.toMatch(/Terrain analysis/);
  });

  it('a forced object route whose gather declines states the reason too', () => {
    const h = harness({ detect: null });
    h.geometry.gathered = null;
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, declineReason: () => 'Terrain analysis did not run. The axes disagree.' } };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    c.setTypeOverride('object');
    expect(h.view.showObject).toHaveBeenLastCalledWith(null, null, null, 'The axes disagree.');
  });

  it('a WKT-only CRS the gather treats as horizontal is re-measured after Local, then "Use detected"', () => {
    // The file declares a WKT whose horizontal part did not resolve: its kind
    // is unknown, but the gather still reads it as a horizontal reference.
    const declared: CrsInfo = {
      source: 'wkt', wkt: 'COMPD_CS["custom"]', name: 'custom', linearUnit: 'unknown', linearUnitToMetres: 1,
      isGeographic: false, horizontalUnresolved: true,
    } as CrsInfo;
    const store = new Map<string, never>();
    const service = new CrsService({
      get: (k) => store.get(k),
      set: (k, o) => { store.set(k, { ...o, updatedAt: 1 } as never); },
      clear: (k) => { store.delete(k); },
    });
    service.resolveForScan({ name: 'room.ply', detected: declared, source: 'las-vlr' });
    expect(service.current()?.kind).toBe('unknown');
    const stored = yUpRoom();
    const gather = vi.fn(() => {
      const p = Float32Array.from(stored);
      const f = settleTerrainGatherFrame([{ format: 'ply', crs: service.current(), detected: 'y' }], false, p);
      return f?.ok ? { positions: p, residentOnly: false, totalPoints: p.length / 3 } : null;
    });
    const h = harness({ detect: 'interior' });
    const deps = {
      ...h.deps,
      geometry: { ...h.deps.geometry, gatherForRouting: gather },
      frame: { ...h.deps.frame, ...routeUnitFrame(() => service.context(), () => service.current()), crsRevision: () => service.crsRevision() },
    };
    const c = createScanRouteCoordinator(deps);
    c.beginScan(true);
    const asDeclared = c.spaceExport()!.space.dims;

    service.setOverride({ override: { epsg: null, kind: 'local' }, detected: declared, source: 'las-vlr' });
    c.remeasureForFrame();
    expect(c.spaceExport()!.space.dims).not.toEqual(asDeclared); // rotated by its point layout

    service.setOverride({ override: { epsg: null, kind: 'detected' }, detected: declared, source: 'las-vlr' });
    c.remeasureForFrame();
    expect(gather).toHaveBeenCalledTimes(3);
    expect(c.spaceExport()!.space.dims).toEqual(asDeclared);
  });

  describe('a mixed-layer decline is worded for the report, not for terrain analysis', () => {
    const cases = [
      ['a local mesh beside Z-up layers', MIXED_FRAME_REASON,
        'A mesh layer with no coordinate system is read as Y-up, and the other visible layers are Z-up, so they are not in one frame. Hide or lock one side, then choose an option under "Treat scan as" again.'],
      ['a glTF beside Z-up layers', MIXED_GLTF_FRAME_REASON,
        'A glTF or GLB layer is Y-up by specification, and the other visible layers are Z-up, so they are not in one frame. Hide or lock one side, then choose an option under "Treat scan as" again.'],
      ['layers with no proven shared frame', UNPROVEN_FRAME_REASON,
        'The visible layers have not proven they share a frame, so they are not measured together. Hide or lock all but one layer, then choose an option under "Treat scan as" again.'],
    ] as const;

    for (const [name, reason, cause] of cases) {
      it(`${name}: the report states its own cause, and choosing a type again re-gathers`, () => {
        const h = harness({ detect: null });
        h.geometry.gathered = null;
        h.deps = { ...h.deps, geometry: { ...h.deps.geometry, declineReason: () => (h.geometry.gathered ? null : reason) } };
        const c = createScanRouteCoordinator(h.deps);
        c.beginScan(true);
        c.setTypeOverride('object');
        expect(h.view.showObject).toHaveBeenLastCalledWith(null, null, null, cause);
        // The other side is hidden: choosing the type again gathers afresh.
        h.geometry.gathered = { positions: box(), residentOnly: false, totalPoints: 400 };
        h.detect.value = 'object';
        c.setTypeOverride('object');
        expect(lastObject(h)[0]).not.toBeNull();
        expect(c.spaceExport()).not.toBeNull();
      });
    }

    it('a new scan that does not route to Object clears the report left from the last one', () => {
      const h = harness({ detect: 'object' });
      h.deps = { ...h.deps, geometry: { ...h.deps.geometry, declineReason: () => (h.geometry.gathered ? null : UNPROVEN_FRAME_REASON) } };
      const c = createScanRouteCoordinator(h.deps);
      c.beginScan(true);
      expect(lastObject(h)[0]).not.toBeNull();
      // A second layer opens and the two have not proven a shared frame.
      h.geometry.gathered = null;
      h.detect.value = null;
      c.beginScan(true);
      expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(false);
      expect(h.view.showObject).toHaveBeenLastCalledWith(null, null, null,
        'The visible layers have not proven they share a frame, so they are not measured together. Hide or lock all but one layer, then choose an option under "Treat scan as" again.');
      expect(c.spaceExport()).toBeNull();
    });

    it('a terrain route with no report on screen leaves the Object panel alone', () => {
      const h = harness({ detect: 'terrain' });
      const c = createScanRouteCoordinator(h.deps);
      c.beginScan(true);
      expect(h.view.showObject).not.toHaveBeenCalled();
      expect(h.view.showSpace).not.toHaveBeenCalled();
    });

    it('the Analyse panel keeps its terrain wording', () => {
      expect(MIXED_FRAME_REASON).toBe(
        'Terrain analysis did not run. A mesh layer with no coordinate system is read as Y-up, and the other visible layers are Z-up, so together they describe no single surface. Hide or lock one side, then run.');
      expect(MIXED_GLTF_FRAME_REASON).toBe(
        'Terrain analysis did not run. A glTF or GLB layer is Y-up by specification, and the other visible layers are Z-up, so together they describe no single surface. Hide or lock one side, then run.');
    });
  });
});

describe('the space and object density follow the gather scale rule', () => {
  type Note = { code: string; measured?: number; loaded?: number; scaled?: number; clipped?: boolean };
  type Space = { floorAreaM2: number; quality: { densityPerM2: number; sampledPointCount: number; sourcePointCount: number }; notes: Note[]; reasons: string[] };
  const lastSpace = (h: Harness) => h.view.showSpace.mock.calls.at(-1)![0] as Space;
  const counted = (s: Space, m: number) => m / s.floorAreaM2;

  it('a clipped interior scales to the points the clip kept and still shows every loaded point', () => {
    const h = harness({ detect: 'interior' });
    h.geometry.gathered = { positions: box(400), residentOnly: false, totalPoints: 2000, clip: { kept: 400, mode: 'keep-inside' } };
    createScanRouteCoordinator(h.deps).beginScan(true);
    const s = lastSpace(h);
    expect(s.quality.sampledPointCount).toBe(400);
    expect(s.quality.sourcePointCount).toBe(2000);
    expect(s.quality.densityPerM2).toBeCloseTo(counted(s, 400), 9);
    expect(s.notes.some((n) => n.code === 'density-scaled')).toBe(false);
  });

  it('an unstrided interior read with Withheld points is not scaled and shows every loaded point', () => {
    const h = harness({ detect: 'interior' });
    h.geometry.gathered = { positions: box(400), residentOnly: false, totalPoints: 500, withheldExcludedCount: 100 };
    createScanRouteCoordinator(h.deps).beginScan(true);
    const s = lastSpace(h);
    expect(s.quality.sourcePointCount).toBe(500);
    expect(s.quality.densityPerM2).toBeCloseTo(counted(s, 400), 9);
    expect(s.notes.some((n) => n.code === 'density-scaled')).toBe(false);
  });

  it('a strided read with Withheld points scales by the stride alone and names both counts', () => {
    const h = harness({ detect: 'interior' });
    // Stride 4 over 2000 points: 500 read, 100 of them Withheld.
    h.geometry.gathered = { positions: box(400), residentOnly: false, totalPoints: 2000, withheldExcludedCount: 100 };
    createScanRouteCoordinator(h.deps).beginScan(true);
    const s = lastSpace(h);
    expect(s.quality.sourcePointCount).toBe(2000);
    expect(s.quality.densityPerM2).toBeCloseTo(counted(s, 400) * 4, 9);
    expect(s.notes.find((n) => n.code === 'density-scaled')).toEqual({
      code: 'density-scaled', measured: 400, loaded: 2000, scaled: 1600, clipped: false,
    });
    const caveat = s.reasons.find((r) => /scaled from a/.test(r))!;
    expect(caveat).toContain('to 1,600 of the 2,000 loaded points: the ones not marked Withheld');
    expect(caveat).not.toContain('1,600-point loaded sample');
  });

  it('a strided clipped read names the clip box in the caveat', () => {
    const h = harness({ detect: 'interior' });
    // The clip kept 2000 of 8000; stride 4 over those: 500 read, 100 Withheld.
    h.geometry.gathered = { positions: box(400), residentOnly: false, totalPoints: 8000, clip: { kept: 2000, mode: 'keep-inside' }, withheldExcludedCount: 100 };
    createScanRouteCoordinator(h.deps).beginScan(true);
    const s = lastSpace(h);
    expect(s.quality.sourcePointCount).toBe(8000);
    expect(s.quality.densityPerM2).toBeCloseTo(counted(s, 400) * 4, 9);
    const caveat = s.reasons.find((r) => /scaled from a/.test(r))!;
    expect(caveat).toContain('to 1,600 of the 8,000 loaded points: the ones the clip box keeps, less any marked Withheld');
  });

  it('an object report reads the same scale for its spacing and shows every loaded point', () => {
    const h = harness({ detect: 'object' });
    h.geometry.gathered = { positions: box(400), residentOnly: false, totalPoints: 2000, clip: { kept: 500, mode: 'keep-inside' }, withheldExcludedCount: 100 };
    const c = createScanRouteCoordinator(h.deps);
    c.beginScan(true);
    const space = c.spaceExport()!.space as unknown as Space;
    expect(space.quality.sourcePointCount).toBe(2000);
    expect(space.notes.some((n) => n.code === 'density-scaled')).toBe(false);
    // Kept 500, of which 100 Withheld were read and left out: no stride, so no spacing correction.
    expect(c.spaceExport()!.object!.medianSpacingM).toBeCloseTo(objectMetrics(box(400)).medianSpacingM, 12);
  });
});

describe('the space or object report follows the clip box in force', () => {
  type Note = { code: string; clipped?: boolean };
  type Space = { floorAreaM2: number; quality: { sourcePointCount: number }; notes: Note[]; reasons: string[] };
  const lastSpace = (h: Harness) => h.view.showSpace.mock.calls.at(-1)![0] as Space;
  const CLIP_NOTE = 'the ones the clip box keeps';
  const caveatOf = (s: Space) => s.reasons.find((r) => /scaled from a/.test(r)) ?? '';
  // 400 measured of 1,600 kept by a clip over 8,000 loaded: stride 4 under the clip.
  const clipped = (): RouteGeometry => ({ positions: box(400), residentOnly: false, totalPoints: 8000, clip: { kept: 1600, mode: 'keep-inside' } });
  // 400 measured of 8,000 loaded with no clip: stride 20, a different point set.
  const whole = (): RouteGeometry => ({ positions: box(400).map((v) => v * 3), residentOnly: false, totalPoints: 8000 });

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function clippedInterior(): { h: Harness; c: ReturnType<typeof createScanRouteCoordinator> } {
    const h = harness({ detect: 'interior' });
    h.frame.clip = 'keep-inside|0,0,0|10,8,3';
    h.geometry.gathered = clipped();
    const c = createScanRouteCoordinator(h.deps);
    c.setTypeOverride('interior');
    return { h, c };
  }

  it('the export context holds the clip box its points were read under', () => {
    const { h, c } = clippedInterior();
    expect(c.spaceExport()!.clip).toEqual({ kept: 1600, total: 8000, mode: 'keep-inside' });
    h.frame.clip = '';
    h.geometry.gathered = whole();
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(c.spaceExport()!.clip).toBeUndefined();
  });

  it('turning the clip off measures the report again, with no clip-box note', () => {
    const { h, c } = clippedInterior();
    expect(caveatOf(lastSpace(h))).toContain(CLIP_NOTE);
    const clippedArea = lastSpace(h).floorAreaM2;
    const renders = h.view.showSpace.mock.calls.length;
    h.frame.clip = '';
    h.geometry.gathered = whole();
    c.remeasureForClip();
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders); // debounced
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    const s = lastSpace(h);
    expect(caveatOf(s)).not.toContain(CLIP_NOTE);
    expect(s.notes.find((n) => n.code === 'density-scaled')).toEqual({ code: 'density-scaled', measured: 400, loaded: 8000 });
    expect(s.floorAreaM2).toBeGreaterThan(clippedArea);
    expect(c.spaceExport()!.space).toBe(s);
    expect(c.spaceExport()!.clipKey).toBe('');
  });

  it('turning a clip on after the report was measured names the clip box', () => {
    const h = harness({ detect: 'interior' });
    h.geometry.gathered = whole();
    const c = createScanRouteCoordinator(h.deps);
    c.setTypeOverride('interior');
    expect(caveatOf(lastSpace(h))).not.toContain(CLIP_NOTE);
    h.frame.clip = 'keep-inside|0,0,0|10,8,3';
    h.geometry.gathered = clipped();
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(caveatOf(lastSpace(h))).toContain(CLIP_NOTE);
    expect(c.spaceExport()!.clipKey).toBe('keep-inside|0,0,0|10,8,3');
  });

  it('a burst of clip edits measures once, after the last one', () => {
    const { h, c } = clippedInterior();
    const renders = h.view.showSpace.mock.calls.length;
    for (let i = 1; i <= 5; i++) {
      h.frame.clip = `keep-inside|0,0,0|${10 + i},8,3`;
      c.remeasureForClip();
      vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS / 2);
    }
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders);
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
  });

  it('an export asked for during the debounce reads the clip in force', () => {
    const { h, c } = clippedInterior();
    h.frame.clip = '';
    h.geometry.gathered = whole();
    c.remeasureForClip();
    const ctx = c.spaceExport()!;
    expect(ctx.clipKey).toBe('');
    expect(ctx.space.notes?.find((n) => n.code === 'density-scaled')).toEqual({ code: 'density-scaled', measured: 400, loaded: 8000 });
    expect(ctx.space).toBe(lastSpace(h));
    const renders = h.view.showSpace.mock.calls.length;
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders); // already measured
  });

  it('an export captured under another clip box is refused', () => {
    const { h, c } = clippedInterior();
    const captured = c.spaceExport()!;
    h.frame.clip = '';
    const live = { targetId: h.frame.target, crsRevision: h.frame.rev, clipKey: h.frame.clip };
    expect(spaceContextStillCurrent(captured, live)).toBe(false);
    h.geometry.gathered = whole();
    c.remeasureForClip();
    expect(spaceContextStillCurrent(c.spaceExport()!, live)).toBe(true);
  });

  it('an object report follows the clip too', () => {
    const h = harness({ detect: 'object' });
    h.frame.clip = 'keep-outside|0,0,0|1,1,1';
    h.geometry.gathered = clipped();
    const c = createScanRouteCoordinator(h.deps);
    c.setTypeOverride('object');
    const before = h.view.showObject.mock.calls.length;
    h.frame.clip = '';
    h.geometry.gathered = whole();
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showObject).toHaveBeenCalledTimes(before + 1);
    expect(c.spaceExport()!.spaceKind).toBe('object');
    expect(c.spaceExport()!.clipKey).toBe('');
  });

  it('the same clip, a terrain route or a closed scan measures nothing; another active scan is measured', () => {
    const { h, c } = clippedInterior();
    const renders = h.view.showSpace.mock.calls.length;
    c.remeasureForClip(); // the same clip key: an outline toggle, a page open
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders);

    h.frame.target = 'scan-2';
    c.remeasureForClip(); // the shell calls this when the active scan changes
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    expect(c.spaceExport()!.targetId).toBe('scan-2');

    h.frame.clip = '';
    h.frame.target = 'scan-1';
    c.remeasureForClip();
    c.reset();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);

    const t = harness();
    const tc = createScanRouteCoordinator(t.deps);
    tc.beginScan(true);
    t.frame.clip = 'keep-inside|0,0,0|1,1,1';
    tc.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(t.view.showSpace).not.toHaveBeenCalled();
    expect(t.view.showObject).not.toHaveBeenCalled();
    expect(tc.spaceExport()).toBeNull();
  });

  /** Measured under a clip; another layer is picked and the report is measured for it; the clip turns off while it is active. */
  function clipOffWhileAway(): { h: Harness; c: ReturnType<typeof createScanRouteCoordinator>; renders: number } {
    const { h, c } = clippedInterior();
    const renders = h.view.showSpace.mock.calls.length;
    h.frame.target = 'scan-2';
    h.frame.clip = '';
    h.geometry.gathered = whole();
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    // Another scan is active: the report is measured for it, not left stamped for scan-1.
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    expect(c.spaceExport()!.targetId).toBe('scan-2');
    return { h, c, renders: renders + 1 };
  }

  it('a clip change made while another scan was active is measured when the scan is active again', () => {
    const { h, c, renders } = clipOffWhileAway();
    h.frame.target = 'scan-1';
    c.remeasureForClip(); // the shell calls this on every active-layer change
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    expect(caveatOf(lastSpace(h))).not.toContain(CLIP_NOTE);
    const live = { targetId: h.frame.target, crsRevision: h.frame.rev, clipKey: h.frame.clip };
    expect(spaceContextStillCurrent(c.spaceExport()!, live)).toBe(true);
  });

  it('an export reads the clip in force even when no re-measure is pending', () => {
    const { h, c, renders } = clipOffWhileAway();
    h.frame.target = 'scan-1';
    const live = { targetId: h.frame.target, crsRevision: h.frame.rev, clipKey: h.frame.clip };
    const ctx = c.spaceExport()!;
    expect(spaceContextStillCurrent(ctx, live)).toBe(true);
    expect(ctx.clipKey).toBe('');
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    expect(caveatOf(lastSpace(h))).not.toContain(CLIP_NOTE);
    c.spaceExport(); // the clip has not moved since: nothing is measured again
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
  });

  it('a CRS change that keeps the units still measures a report left under another clip', () => {
    const { h, c, renders } = clipOffWhileAway();
    h.frame.target = 'scan-1';
    h.frame.rev += 1;
    c.remeasureForFrame();
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    expect(c.spaceExport()!.clipKey).toBe('');
    expect(c.spaceExport()!.crsRevision).toBe(h.frame.rev);
  });

  it('a clip box that keeps no points gives the report the clip box cause, not a terrain one', () => {
    const h = harness({ detect: 'interior' });
    h.frame.clip = 'keep-inside|0,0,0|10,8,3';
    h.geometry.gathered = clipped();
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, declineReason: () => (h.geometry.gathered ? null : CLIP_KEEPS_NO_POINTS) } };
    const c = createScanRouteCoordinator(h.deps);
    c.setTypeOverride('interior');
    h.frame.clip = 'keep-inside|100,100,100|101,101,101';
    h.geometry.gathered = null;
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenLastCalledWith(null, null,
      'The clip box keeps none of the loaded points. Move or resize the box, change which side it keeps, or turn the clip off.');
    expect(c.spaceExport()).toBeNull();
    // The Analyse panel status keeps its terrain lead.
    expect(CLIP_KEEPS_NO_POINTS.startsWith('Terrain analysis did not run. ')).toBe(true);
    expect(gatherDeclineCause(CLIP_KEEPS_NO_POINTS)).not.toMatch(/terrain/i);
  });

  it('a clip box that keeps none of the read points while a shown layer is not combined names this scan', () => {
    const h = harness({ detect: 'interior' });
    h.frame.clip = 'keep-inside|0,0,0|10,8,3';
    h.geometry.gathered = clipped();
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, declineReason: () => (h.geometry.gathered ? null : CLIP_KEEPS_NO_COMBINED_POINTS) } };
    const c = createScanRouteCoordinator(h.deps);
    c.setTypeOverride('interior');
    h.frame.clip = 'keep-inside|100,100,100|101,101,101';
    h.geometry.gathered = null;
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenLastCalledWith(null, null, REPORT_SCAN_CLIP_EMPTY);
  });
});

describe('the space report is not measured while the gather leaves its own scan out', () => {
  type Layer = { mesh: { visible: boolean }; locked?: boolean; mounted?: boolean; compatibility?: LayerCompatibility; pts: Float32Array; flags?: Uint8Array };
  type Space = { floorAreaM2: number };
  const lastSpaceCall = (h: Harness) => h.view.showSpace.mock.calls.at(-1)!;
  const B_POINTS = box(400);
  const A_POINTS = box(400).map((v) => v * 4);

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /**
   * A scene whose gather keeps the layers the Viewer keeps: shown, unlocked,
   * and combinable. The last static layer (else the stream) is the report's
   * scan; it is measured with the other static layers hidden, so its figures
   * are its own. `compatibility` is every static layer's, as the Viewer
   * classifies loaded layers whether hidden, locked or isolated. The gather
   * samples through the Viewer's own sampler under `clip.box`, so a clip that
   * keeps none of the read points, or only Withheld ones (`flags`), declines
   * with the Viewer's clip box reason.
   */
  function scene(ids: Record<string, Float32Array>, stream: { id: string; pts: Float32Array } | null = null, compatibility?: LayerCompatibility, flags: Record<string, Uint8Array> = {}) {
    const layers = new Map<string, Layer>(Object.entries(ids).map(([id, pts]) => [id, { mesh: { visible: true }, compatibility, pts, flags: flags[id] }]));
    const clip = { box: null as ClipBox | null };
    let decline: string | null = null;
    const target = Object.keys(ids).at(-1) ?? stream!.id;
    for (const [id, l] of layers) l.mesh.visible = id === target;
    // The app's layer view state: each layer's own Show checkbox and the isolated layer.
    const view = { visible: new Map([...layers].map(([id, l]) => [id, l.mesh.visible])), solo: null as string | null };
    const streaming = stream ? { id: stream.id, joins: (n: number) => n === 0 } : null;
    const viewer = {
      getCloud: (id: string) => layers.get(id),
      isCloudVisible: (id: string) => layers.get(id)?.mesh.visible === true,
      isCloudLocked: (id: string) => layers.get(id)?.locked === true,
      gatherReads: (id: string, shown?: (k: string) => boolean) => gatherReadsLayer(layers, id, streaming, shown),
    };
    const h = harness({ detect: 'interior' });
    h.frame.target = target;
    const gather = (maxPoints: number): RouteGeometry | null => {
      decline = null;
      const kept = integrableEntries(layers).map(([, l]) => ({ pos: l.pts, flags: l.flags, source: l }));
      const streamed = stream && streaming!.joins(kept.length) ? [{ key: '0-0-0-0', pos: stream.pts }] : [];
      const n = [...kept, ...streamed].reduce((s, b) => s + b.pos.length / 3, 0);
      if (n === 0) return null;
      const sample = sampleStridedTerrain(kept, streamed, n, maxPoints, false, { clip: clip.box, onClipEmpty: (cause) => { decline = clipDeclineReason(cause, clipLayersLeftOut(layers.values(), kept.length, false)); } });
      return sample ? { positions: sample.positions, residentOnly: false, totalPoints: n, clip: sample.clip, withheldExcludedCount: sample.withheldExcludedCount } : null;
    };
    h.deps = { ...h.deps, geometry: { ...h.deps.geometry, gatherForRouting: gather, declineReason: () => decline, leftOut: () => reportScanLeftOut(viewer, h.frame.target, view),
      ownSource: () => layers.get(h.frame.target ?? ''), gatherKey: () => [...layers.keys()].filter((id) => viewer.gatherReads(id)).join('|') } };
    const c = createScanRouteCoordinator(h.deps);
    c.setTypeOverride('interior');
    const own = c.spaceExport()!.space.floorAreaM2;
    return { h, c, layers, own, view, clip };
  }
  /** Draw each layer as the LayerService does: the real resolveVisibility over the view state. */
  const applyView = (layers: Map<string, Layer>, view: { visible: Map<string, boolean>; solo: string | null }) => {
    const infos = [...layers].map(([id, l]): LayerInfo => ({ id, name: id, pointCount: 0, visible: view.visible.get(id) ?? true, locked: l.locked === true }));
    for (const [id, on] of resolveVisibility(infos, view.solo)) layers.get(id)!.mesh.visible = on;
  };
  /** Show the other layer and hide the report's scan. */
  const swap = (layers: Map<string, Layer>) => {
    layers.get('terrainA')!.mesh.visible = true;
    layers.get('roomB')!.mesh.visible = false;
  };

  it('showing, locking or hiding another layer measures the report again, so the export never keeps old figures', () => {
    const { h, c, layers, own } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    layers.get('terrainA')!.mesh.visible = true;
    c.remeasureForLayers();
    const both = (lastSpaceCall(h)[0] as Space).floorAreaM2;
    expect(both).not.toBe(own);
    expect(c.spaceExport()!.space.floorAreaM2).toBe(both);
    layers.get('terrainA')!.locked = true;
    c.remeasureForLayers();
    expect((lastSpaceCall(h)[0] as Space).floorAreaM2).toBe(own);
    expect(c.spaceExport()!.space.floorAreaM2).toBe(own);
    layers.get('terrainA')!.locked = false;
    c.remeasureForLayers();
    expect(c.spaceExport()!.space.floorAreaM2).toBe(both);
    // Hidden while another scan is active: the export asked for later measures again first.
    h.frame.target = 'terrainA';
    layers.get('terrainA')!.mesh.visible = false;
    c.remeasureForLayers();
    h.frame.target = 'roomB';
    expect(c.spaceExport()!.space.floorAreaM2).toBe(own);
  });

  it('a clip box that keeps only another layer\'s points measures nothing under this scan\'s name', () => {
    const { h, c, layers, clip } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    layers.get('terrainA')!.mesh.visible = true;
    clip.box = { box: { min: [20, -1, -1], max: [41, 33, 13] }, mode: 'keep-inside', enabled: true }; // A's points only
    h.frame.clip = 'keep-inside|20,-1,-1|41,33,13';
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_CLIP_EMPTY]);
    expect(c.spaceExport()).toBeNull();
    // With A hidden the box keeps none of the points read, but it keeps A's: the reason names this scan.
    layers.get('terrainA')!.mesh.visible = false;
    c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_CLIP_EMPTY]);
    // A display sample or a truncated read holds part of the file: the reason is about the loaded points.
    expect(lastSpaceCall(h)[2]).toMatch(/none of this scan's loaded points/);
    expect(c.spaceExport()).toBeNull();
  });

  it('making the other scan active measures the report for it, so the page follows it and its export is not refused', () => {
    const { h, c, layers, view } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    layers.get('terrainA')!.mesh.visible = true;
    view.visible.set('terrainA', true);
    c.remeasureForLayers();
    const renders = h.view.showSpace.mock.calls.length;
    h.frame.target = 'terrainA';
    c.remeasureForClip(); // the shell calls this when the active scan changes
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders + 1);
    const live = { targetId: 'terrainA', crsRevision: h.frame.rev, clipKey: h.frame.clip };
    expect(spaceContextStillCurrent(c.spaceExport()!, live)).toBe(true);
    // Hiding the active scan now says why, not the combined figures measured before.
    layers.get('terrainA')!.mesh.visible = false;
    view.visible.set('terrainA', false);
    c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
    expect(c.spaceExport()).toBeNull();
  });

  it('hiding the scan shows why it is not measured and drops the export, and showing it measures it again', () => {
    const { h, c, layers, own } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    const renders = h.view.showSpace.mock.calls.length;
    c.remeasureForLayers(); // nothing changed for the report's scan
    expect(h.view.showSpace).toHaveBeenCalledTimes(renders);
    swap(layers);
    c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
    expect(c.spaceExport()).toBeNull();
    // A clip edit while B is hidden measures nothing of A's.
    h.frame.clip = 'keep-inside|0,0,0|40,32,12';
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
    expect(c.spaceExport()).toBeNull();
    layers.get('terrainA')!.mesh.visible = false;
    layers.get('roomB')!.mesh.visible = true;
    c.remeasureForLayers();
    expect((lastSpaceCall(h)[0] as Space).floorAreaM2).toBe(own);
    expect(c.spaceExport()!.basename).toBe('tile');
    expect(c.spaceExport()!.clipKey).toBe(h.frame.clip);
  });

  it('a clip edit after the scan is hidden never shows the other layer under its name', () => {
    const { h, c, layers, own } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    // Only the clip timer runs, as before the layer hook existed.
    swap(layers);
    h.frame.clip = 'keep-inside|0,0,0|40,32,12';
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    for (const [space] of h.view.showSpace.mock.calls) if (space) expect((space as Space).floorAreaM2).toBe(own);
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
  });

  it('an export asked for after the scan is hidden is refused, so no floor plan gathers another layer', () => {
    const { c, layers } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    const captured = c.spaceExport()!;
    swap(layers);
    expect(c.spaceExport()).toBeNull();
    expect(c.spaceExport()).not.toBe(captured);
  });

  it('a lone locked scan says it is locked, not that its points are loading, and unlocking measures it', () => {
    const { h, c, layers, own } = scene({ roomB: B_POINTS });
    layers.get('roomB')!.locked = true;
    h.frame.clip = 'keep-inside|0,0,0|10,8,3';
    c.remeasureForClip();
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_LOCKED]);
    layers.get('roomB')!.mesh.visible = false;
    c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN_LOCKED]);
    layers.get('roomB')!.locked = false;
    layers.get('roomB')!.mesh.visible = true;
    c.remeasureForLayers();
    expect((lastSpaceCall(h)[0] as Space).floorAreaM2).toBe(own);
    expect(c.spaceExport()).not.toBeNull();
  });

  it('the empty report a terrain route left is measured once the other scan is locked or hidden', () => {
    const { h, c, layers, own } = scene({ terrainA: A_POINTS, roomB: B_POINTS }, null, 'unknown');
    // Both shown, with no shared frame proven; the terrain scan opens last and the route goes to terrain.
    layers.get('terrainA')!.mesh.visible = true;
    layers.get('roomB')!.mesh.visible = true;
    h.frame.target = 'terrainA';
    h.detect.value = 'terrain';
    c.setTypeOverride('auto');
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(false);
    // The room is made active: both layers still read together, so nothing is measured.
    h.detect.value = 'interior';
    h.frame.target = 'roomB';
    c.remeasureForClip();
    // Locking the terrain scan leaves only the room in the gather: it is measured.
    layers.get('terrainA')!.locked = true;
    c.remeasureForLayers();
    const roomOnly = (lastSpaceCall(h)[0] as Space).floorAreaM2;
    expect(roomOnly).toBe(own);
    expect(c.spaceExport()!.space.floorAreaM2).toBe(own);
    expect(c.spaceExport()!.targetId).toBe('roomB');
    // Unlocking brings back the reason; hiding the other scan measures again.
    layers.get('terrainA')!.locked = false;
    c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_NOT_COMBINED]);
    layers.get('terrainA')!.mesh.visible = false;
    c.remeasureForLayers();
    expect((lastSpaceCall(h)[0] as Space).floorAreaM2).toBe(roomOnly);
  });

  it('the empty report a terrain route left is measured once the other scan is removed', () => {
    const { h, c, layers, own } = scene({ terrainA: A_POINTS, roomB: B_POINTS }, null, 'unknown');
    layers.get('terrainA')!.mesh.visible = true;
    layers.get('roomB')!.mesh.visible = true;
    h.frame.target = 'terrainA';
    h.detect.value = 'terrain';
    c.setTypeOverride('auto');
    h.detect.value = 'interior';
    h.frame.target = 'roomB';
    c.remeasureForClip();
    expect(c.spaceExport()).toBeNull();
    // Removing the terrain scan leaves only the room in the gather: it is measured.
    layers.delete('terrainA');
    c.remeasureForLayers();
    expect(c.spaceExport()!.space.floorAreaM2).toBe(own);
    expect(c.spaceExport()!.targetId).toBe('roomB');
  });

  it('the terrain-routed scan made active again is not measured as the other scan\'s kind', () => {
    const { h, c, layers } = scene({ terrainA: A_POINTS, roomB: B_POINTS }, null, 'unknown');
    layers.get('terrainA')!.mesh.visible = true;
    layers.get('roomB')!.mesh.visible = true;
    h.frame.target = 'terrainA';
    h.detect.value = 'terrain';
    c.setTypeOverride('auto');
    h.detect.value = 'interior';
    h.frame.target = 'roomB';
    c.remeasureForClip();
    layers.get('terrainA')!.locked = true;
    c.remeasureForLayers();
    expect(c.spaceExport()!.targetId).toBe('roomB');
    // The room is hidden and the terrain scan unlocked and made active again.
    layers.get('roomB')!.mesh.visible = false;
    c.remeasureForLayers();
    layers.get('terrainA')!.locked = false;
    c.remeasureForLayers();
    h.detect.value = 'terrain';
    h.frame.target = 'terrainA';
    c.remeasureForClip();
    vi.runAllTimers();
    // Its route went to the terrain page: no space report, and the Object panel stays hidden.
    expect(c.spaceExport()).toBeNull();
    expect(h.view.setObjectVisible).toHaveBeenLastCalledWith(false);
    expect(lastSpaceCall(h)[0]).toBeNull();
    // Making the room active again measures it once more.
    layers.get('roomB')!.mesh.visible = true;
    layers.get('terrainA')!.locked = true;
    c.remeasureForLayers();
    h.detect.value = 'interior';
    h.frame.target = 'roomB';
    c.remeasureForClip();
    vi.runAllTimers();
    expect(c.spaceExport()!.targetId).toBe('roomB');
  });

  it('a manual Terrain pick is not measured as an interior once the other scan is locked', () => {
    const { h, c, layers } = scene({ terrainA: A_POINTS, roomB: B_POINTS }, null, 'unknown');
    layers.get('terrainA')!.mesh.visible = true;
    layers.get('roomB')!.mesh.visible = true;
    h.frame.target = 'terrainA';
    h.detect.value = 'terrain';
    c.setTypeOverride('terrain');
    h.detect.value = 'interior';
    h.frame.target = 'roomB';
    c.remeasureForClip();
    layers.get('terrainA')!.locked = true;
    c.remeasureForLayers();
    expect(c.spaceExport()).toBeNull();
    expect(h.view.setObjectScanType.mock.calls.at(-1)?.[0]?.slice(0, 2)).toEqual(['terrain', 'terrain']);
  });

  it('a scan hidden while another was active is not measured when it is active again', () => {
    const { h, c, layers } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    h.frame.target = 'terrainA';
    swap(layers);
    c.remeasureForLayers(); // another scan is active: left alone
    h.frame.target = 'roomB';
    c.remeasureForClip(); // the shell calls this on every active-layer change
    vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
    expect(c.spaceExport()).toBeNull();
  });

  it('a "Treat as" choice made while the scan is hidden waits for it to be shown', () => {
    const { h, c, layers, own } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    swap(layers);
    c.setTypeOverride('interior');
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
    layers.get('terrainA')!.mesh.visible = false;
    layers.get('roomB')!.mesh.visible = true;
    c.remeasureForLayers();
    expect((lastSpaceCall(h)[0] as Space).floorAreaM2).toBe(own);
  });

  it('a CRS change with the same units does not keep figures for a scan now hidden', () => {
    const { h, c, layers } = scene({ roomB: B_POINTS });
    layers.get('roomB')!.mesh.visible = false;
    h.frame.rev += 1;
    c.remeasureForFrame();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
    expect(c.spaceExport()).toBeNull();
  });

  it('a streamed scan beside a shown static layer is not measured from the static points', () => {
    const { h, c, layers, own } = scene({}, { id: 'stream-1', pts: B_POINTS });
    layers.set('terrainA', { mesh: { visible: true }, pts: A_POINTS });
    c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_NOT_COMBINED]);
    expect(c.spaceExport()).toBeNull();
    layers.get('terrainA')!.mesh.visible = false;
    c.remeasureForLayers();
    expect((lastSpaceCall(h)[0] as Space).floorAreaM2).toBe(own);
  });

  it('isolating another layer says so while the scan\'s own checkbox is on, and clearing the isolate measures it again', () => {
    const { h, c, layers, view } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    view.visible.set('terrainA', true); // A's own checkbox is on, as it is when the user presses its Isolate
    view.solo = nextSolo(view.solo, 'terrainA'); // Isolate on A's row; B stays the report's scan
    applyView(layers, view);
    c.remeasureForLayers();
    expect(view.visible.get('roomB')).toBe(true);
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED]);
    expect(c.spaceExport()).toBeNull();
    // Unticking and ticking B's own checkbox does not show it while A is isolated.
    view.visible.set('roomB', false); applyView(layers, view); c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_HIDDEN]);
    view.visible.set('roomB', true); applyView(layers, view); c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED]);
    // Pressing Isolate on A again, as the reason says, measures B again, with A shown beside it.
    view.solo = nextSolo(view.solo, 'terrainA');
    applyView(layers, view);
    c.remeasureForLayers();
    expect(layers.get('terrainA')!.mesh.visible).toBe(true);
    expect(lastSpaceCall(h)[0]).not.toBeNull();
    expect(c.spaceExport()).not.toBeNull();
  });

  it('an isolate on another layer and the scan\'s own hidden or locked state are named together, and following the text measures it', () => {
    const { h, c, layers, view } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    view.visible.set('terrainA', true);
    view.visible.set('roomB', false);
    view.solo = 'terrainA';
    applyView(layers, view); c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_HIDDEN]);
    layers.get('roomB')!.locked = true; c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_HIDDEN_LOCKED]);
    view.visible.set('roomB', true); applyView(layers, view); c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_LOCKED]);
    // Clear the isolate, then show and unlock the scan.
    view.visible.set('roomB', false); view.solo = null; layers.get('roomB')!.locked = true;
    applyView(layers, view); c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN_LOCKED]);
    view.visible.set('roomB', true); layers.get('roomB')!.locked = false;
    applyView(layers, view); c.remeasureForLayers();
    expect(layers.get('terrainA')!.mesh.visible).toBe(true);
    expect(lastSpaceCall(h)[0]).not.toBeNull();
    expect(c.spaceExport()).not.toBeNull();
  });

  describe.each(['horizontal-only', 'unknown'] as const)('with %s layers that cannot be measured together and the other layer ticked', (compat) => {
    /** B is the report's scan; A's own checkbox is on and the two are never combined. */
    const apart = () => {
      const s = scene({ terrainA: A_POINTS, roomB: B_POINTS }, null, compat);
      s.view.visible.set('terrainA', true);
      const follow = () => { applyView(s.layers, s.view); s.c.remeasureForLayers(); };
      const measured = () => {
        expect((lastSpaceCall(s.h)[0] as Space).floorAreaM2).toBe(s.own);
        expect(s.c.spaceExport()).not.toBeNull();
      };
      return { ...s, follow, measured };
    };

    it('the plain reasons would not measure the scan, so they are not given', () => {
      const { h, c, layers, view, follow } = apart();
      view.solo = 'terrainA'; follow();
      expect(lastSpaceCall(h)[2]).toBe(REPORT_SCAN_ISOLATED_APART);
      // Pressing Isolate on A again leaves both shown and neither read.
      view.solo = null; follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_NOT_COMBINED]);
      view.visible.set('roomB', false); follow();
      expect(lastSpaceCall(h)[2]).toBe(REPORT_SCAN_HIDDEN_APART);
      view.visible.set('roomB', true); follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_NOT_COMBINED]);
      layers.get('roomB')!.locked = true; c.remeasureForLayers();
      expect(lastSpaceCall(h)[2]).toBe(REPORT_SCAN_LOCKED_APART);
      layers.get('roomB')!.locked = false; c.remeasureForLayers();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_NOT_COMBINED]);
    });

    it('an isolate on another layer names the other layers and pressing Isolate on this scan measures it', () => {
      const { h, view, follow, measured } = apart();
      view.solo = nextSolo(view.solo, 'terrainA'); follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_APART]);
      view.solo = nextSolo(view.solo, 'roomB'); follow();
      measured();
    });

    it('an isolate with the scan hidden or locked names each cause, and following the text measures it', () => {
      const { h, layers, view, follow, measured } = apart();
      view.visible.set('roomB', false); view.solo = 'terrainA'; follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_HIDDEN_APART]);
      layers.get('roomB')!.locked = true; follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_HIDDEN_LOCKED_APART]);
      view.visible.set('roomB', true); follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_LOCKED_APART]);
      // Press Isolate on this scan and unlock it.
      view.solo = nextSolo(view.solo, 'roomB'); layers.get('roomB')!.locked = false; follow();
      measured();
      // The hidden variant: pressing Isolate on this scan shows it whatever its checkbox says.
      view.visible.set('roomB', false); view.solo = 'terrainA'; follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_ISOLATED_HIDDEN_APART]);
      view.solo = nextSolo(view.solo, 'roomB'); follow();
      measured();
    });

    it('a hidden or locked scan names the other visible layers, and showing or unlocking it and hiding or locking them measures it', () => {
      const { h, layers, view, follow, measured } = apart();
      view.visible.set('roomB', false); follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN_APART]);
      view.visible.set('roomB', true); view.visible.set('terrainA', false); follow();
      measured();
      view.visible.set('terrainA', true); layers.get('roomB')!.locked = true; follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_LOCKED_APART]);
      layers.get('roomB')!.locked = false; layers.get('terrainA')!.locked = true; follow();
      measured();
      layers.get('terrainA')!.locked = false; layers.get('roomB')!.locked = true; view.visible.set('roomB', false); follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN_LOCKED_APART]);
      layers.get('roomB')!.locked = false; view.visible.set('roomB', true); view.visible.set('terrainA', false); follow();
      measured();
    });

    it('the plain reason is kept while the other layer is hidden, since following it measures the scan', () => {
      const { h, layers, view, follow, measured } = apart();
      view.visible.set('terrainA', false); view.visible.set('roomB', false); follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_HIDDEN]);
      view.visible.set('roomB', true); layers.get('roomB')!.locked = true; follow();
      expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_LOCKED]);
      layers.get('roomB')!.locked = false; follow();
      measured();
    });
  });

  it('no left-out reason says that its step measures the scan', () => {
    const reasons = [REPORT_SCAN_HIDDEN, REPORT_SCAN_LOCKED, REPORT_SCAN_HIDDEN_LOCKED, REPORT_SCAN_NOT_COMBINED,
      REPORT_SCAN_ISOLATED, REPORT_SCAN_ISOLATED_HIDDEN, REPORT_SCAN_ISOLATED_LOCKED, REPORT_SCAN_ISOLATED_HIDDEN_LOCKED,
      REPORT_SCAN_HIDDEN_APART, REPORT_SCAN_LOCKED_APART, REPORT_SCAN_HIDDEN_LOCKED_APART, REPORT_SCAN_ISOLATED_APART,
      REPORT_SCAN_ISOLATED_HIDDEN_APART, REPORT_SCAN_ISOLATED_LOCKED_APART, REPORT_SCAN_ISOLATED_HIDDEN_LOCKED_APART];
    for (const r of reasons) expect(r).not.toMatch(/measure (it|this)|measures/);
  });

  // A clip far from every layer keeps none of the points; one over the x <= 2
  // slab keeps only points marked Withheld there.
  const W = encodeExtendedClassificationFlags({ withheld: true });
  const withheldSlab = (pts: Float32Array): Uint8Array => Uint8Array.from({ length: pts.length / 3 }, (_, i) => (pts[i * 3] <= 2 ? W : 0));
  const NO_POINTS: ClipBox = { box: { min: [100, 100, 100], max: [101, 101, 101] }, mode: 'keep-inside', enabled: true };
  const ONLY_WITHHELD: ClipBox = { box: { min: [-1, -1, -1], max: [2, 100, 100] }, mode: 'keep-inside', enabled: true };

  describe.each([
    ['none of the points', NO_POINTS, CLIP_KEEPS_NO_POINTS],
    ['only Withheld points', ONLY_WITHHELD, CLIP_KEEPS_ONLY_WITHHELD],
  ] as const)('with a clip box that keeps %s', (_label, box, decline) => {
    const clipReason = gatherDeclineCause(decline);
    const setup = (ids: Record<string, Float32Array>, compat?: LayerCompatibility) => {
      const s = scene(ids, null, compat, { terrainA: withheldSlab(A_POINTS), roomB: withheldSlab(B_POINTS) });
      if (compat) s.view.visible.set('terrainA', true);
      const follow = () => { applyView(s.layers, s.view); s.c.remeasureForLayers(); };
      const setClip = (b: ClipBox | null) => {
        s.clip.box = b;
        s.h.frame.clip = b ? `${b.mode}|${b.box.min.join(',')}|${b.box.max.join(',')}` : '';
        s.c.remeasureForClip();
        vi.advanceTimersByTime(CLIP_REMEASURE_DEBOUNCE_MS);
      };
      const reasonIs = (r: string) => { expect(lastSpaceCall(s.h)).toEqual([null, null, r]); expect(s.c.spaceExport()).toBeNull(); };
      const measured = (own = true) => {
        const space = lastSpaceCall(s.h)[0] as Space;
        expect(space).not.toBeNull();
        if (own) expect(space.floorAreaM2).toBe(s.own);
        expect(s.c.spaceExport()).not.toBeNull();
      };
      // Each walk ends with the clip reason, then turning the clip off measures the scan.
      // With a layer left out (hidden or locked) the box may keep its points, so the report names this scan.
      const leftOut = () => [...s.layers.values()].some((l) => !l.mesh.visible || l.locked);
      const clipLast = (own = true) => { reasonIs(decline === CLIP_KEEPS_NO_POINTS && leftOut() ? REPORT_SCAN_CLIP_EMPTY : clipReason); setClip(null); measured(own); setClip(box); };
      return { ...s, follow, setClip, reasonIs, clipLast };
    };

    it('the report gives the clip box reason while the scan is shown', () => {
      const t = setup({ roomB: B_POINTS });
      t.setClip(box);
      t.clipLast();
    });

    it('a hidden, locked, or hidden and locked scan is named first, and the clip box reason follows its step', () => {
      const t = setup({ roomB: B_POINTS });
      t.setClip(box);
      t.view.visible.set('roomB', false); t.follow();
      t.reasonIs(REPORT_SCAN_HIDDEN);
      t.view.visible.set('roomB', true); t.follow();
      t.clipLast();
      t.layers.get('roomB')!.locked = true; t.follow();
      t.reasonIs(REPORT_SCAN_LOCKED);
      t.layers.get('roomB')!.locked = false; t.follow();
      t.clipLast();
      t.layers.get('roomB')!.locked = true; t.view.visible.set('roomB', false); t.follow();
      t.reasonIs(REPORT_SCAN_HIDDEN_LOCKED);
      t.layers.get('roomB')!.locked = false; t.view.visible.set('roomB', true); t.follow();
      t.clipLast();
    });

    it('an isolate on another layer is named first, and the clip box reason follows pressing Isolate again', () => {
      const t = setup({ terrainA: A_POINTS, roomB: B_POINTS });
      t.view.visible.set('terrainA', true);
      t.setClip(box);
      t.view.solo = nextSolo(t.view.solo, 'terrainA'); t.follow();
      t.reasonIs(REPORT_SCAN_ISOLATED);
      t.view.solo = nextSolo(t.view.solo, 'terrainA'); t.follow();
      t.clipLast(false); // A is shown again and read with the scan
      t.view.visible.set('roomB', false); t.layers.get('roomB')!.locked = true;
      t.view.solo = 'terrainA'; t.follow();
      t.reasonIs(REPORT_SCAN_ISOLATED_HIDDEN_LOCKED);
      t.view.solo = null; t.view.visible.set('roomB', true); t.layers.get('roomB')!.locked = false; t.follow();
      t.clipLast(false);
    });

    it('a scan not measured with the other visible layers is named first, and the clip box reason follows each step', () => {
      const t = setup({ terrainA: A_POINTS, roomB: B_POINTS }, 'unknown');
      t.setClip(box);
      t.follow();
      t.reasonIs(REPORT_SCAN_NOT_COMBINED);
      t.view.visible.set('terrainA', false); t.follow();
      t.clipLast();
      t.view.visible.set('terrainA', true); t.view.visible.set('roomB', false); t.follow();
      t.reasonIs(REPORT_SCAN_HIDDEN_APART);
      t.view.visible.set('roomB', true); t.view.visible.set('terrainA', false); t.follow();
      t.clipLast();
      t.view.visible.set('terrainA', true); t.layers.get('roomB')!.locked = true; t.follow();
      t.reasonIs(REPORT_SCAN_LOCKED_APART);
      t.layers.get('roomB')!.locked = false; t.layers.get('terrainA')!.locked = true; t.follow();
      t.clipLast();
      t.layers.get('terrainA')!.locked = false; t.view.solo = 'terrainA'; t.layers.get('roomB')!.locked = true; t.view.visible.set('roomB', false); t.follow();
      t.reasonIs(REPORT_SCAN_ISOLATED_HIDDEN_LOCKED_APART);
      t.view.solo = nextSolo(t.view.solo, 'roomB'); t.layers.get('roomB')!.locked = false; t.follow();
      t.clipLast();
    });
  });

  it('the isolated scan itself is not reported as isolated away', () => {
    const { h, c, layers, view } = scene({ terrainA: A_POINTS, roomB: B_POINTS });
    view.visible.set('roomB', false);
    view.solo = 'roomB'; // isolating B shows it whatever its own checkbox says
    layers.get('roomB')!.locked = true;
    applyView(layers, view); c.remeasureForLayers();
    expect(lastSpaceCall(h)).toEqual([null, null, REPORT_SCAN_LOCKED]);
  });

  it('is wired in the shell with the layer view state, so an isolate on another layer is named', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    expect(main).toContain('const layers = runtime.context.layers;');
    expect(main).toContain('leftOut: () => reportScanLeftOut(viewer, scans.activeExportTargetId(), layers)');
    // The Viewer answers the after-fix question from its own layers.
    const viewerSrc = readFileSync(join(import.meta.dirname, '..', 'src', 'render', 'Viewer.ts'), 'utf8');
    expect(viewerSrc).toMatch(/gatherReads\(id: string, shown\?: \(k: string\) => boolean\): boolean \{ return gatherReadsLayer\(this\._clouds, id, [^;]*, shown\); \}/);
  });
});
