/**
 * labRunSurfaceStanding.test.ts: a Flow Pulse run or Terrain Access route
 * belongs to the terrain surface it was built on. The Results list shows it
 * as Ready only while that surface is the current result, as out of date
 * while the held result is out of date, and not at all once another result
 * is held. Its 3D layers are hidden while out of date, come back when the
 * result is current again, and are released once another result is held.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  announceTerrainSurfaces,
  labRun,
  labSurfaceStanding,
  publishLabRun,
  resetResultSignalsForTest,
  restateLabRuns,
  subscribeResultSignals,
  type TerrainSurfaces,
} from '../src/app/results/resultSignals';
import { signalSources, type SignalsReader } from '../src/app/results/resultsIndex';
import { acquireFlowOverlay, disposePersistentFlowOverlay } from '../src/ui/fieldSimulation/flowPulseLab';
import { acquireTerrainAccessOverlay, disposePersistentTerrainAccessOverlay } from '../src/ui/fieldSimulation/terrainAccessLab';
import { overlayRegistry } from '../src/app/overlayRegistry';
import { buildFlowAccumulationBuffers, flowOverlayFrame } from '../src/render/flowOverlayGeometry';
import { buildTerrainAccessMapBuffers, terrainAccessOverlayFrame } from '../src/render/terrainAccessOverlayGeometry';
import { prepareTerrainAccessPreview } from '../src/simulation/terrainAccess/terrainAccessPreview';
import { runFlowPulse, FLOW_PULSE_DEFAULTS, type FlowRunIdentity } from '../src/simulation/flowPulse/flowPulseRunner';
import type { HorizontalScale } from '../src/simulation/flowPulse/dtmFlowGrid';
import type { TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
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
  layerId: 'layer-a', filename: 'site.laz', sourceDigest: 'aaaa',
  analysisInputDigest: 'bbbb', build: 'test-build', id: 'run-1',
  generatedAt: '2026-01-01T00:00:00.000Z', processingManifestHead: null,
};

const PROFILE = (): TerrainAccessProfile => ({
  name: 'test', maxLongitudinalGrade: 10, maxCrossSlope: 10, maxStepHeight: 10, maxRuggedness: null,
  vehicleWidth: 0, vehicleLength: null, minimumTerrainConfidence: 0, unknownPolicy: 'block', obstacleHeightThreshold: null,
});

/** The held terrain result the Analyse workspace would report. */
let now: TerrainSurfaces = { held: null, current: null };
function hold(held: object | null, current: boolean): void {
  now = { held, current: current ? held : null };
  restateLabRuns();
}

const shown = (host: ReturnType<typeof fakeHost>): boolean => host.objects.some((o) => o.visible);
const listed = (id: string): boolean => overlayRegistry.available().some((e) => e.id === id);

beforeEach(() => {
  disposePersistentFlowOverlay();
  disposePersistentTerrainAccessOverlay();
  resetResultSignalsForTest();
  now = { held: null, current: null };
});

describe('where a lab run stands against the held terrain result', () => {
  it('counts every run as current before the Analyse workspace reports a surface', () => {
    expect(labSurfaceStanding({})).toBe('current');
  });

  it('reads current, then out of date, then gone, and drops a run whose surface is no longer held', () => {
    const surface = {};
    announceTerrainSurfaces(() => now);
    hold(surface, true);
    publishLabRun('flow-pulse', { outcome: { ok: true }, layerId: 'a', filename: null, surface });
    let told = 0;
    subscribeResultSignals(() => { told += 1; });
    expect(labSurfaceStanding(surface)).toBe('current');
    hold(surface, false);
    expect(labSurfaceStanding(surface)).toBe('held');
    expect(labRun('flow-pulse')).not.toBeNull();
    expect(told).toBe(1);
    // Nothing moved: nobody is told again.
    restateLabRuns();
    expect(told).toBe(1);
    hold({}, true);
    expect(labSurfaceStanding(surface)).toBe('gone');
    expect(labRun('flow-pulse')).toBeNull();
    expect(told).toBe(2);
  });
});

describe('the Results list entry of a lab run', () => {
  function reader(): SignalsReader {
    return { observatory: () => null, observatoryToScene: () => null, lab: labRun, standing: labSurfaceStanding, subscribe: subscribeResultSignals };
  }

  it('reads Ready while its surface is current, Out of date while the result is out of date, and goes with a new result', () => {
    const surface = {};
    announceTerrainSurfaces(() => now);
    hold(surface, true);
    publishLabRun('flow-pulse', { outcome: { ok: true }, layerId: 'a', filename: null, surface });
    publishLabRun('terrain-access', { outcome: { ok: true }, layerId: 'a', filename: null, surface });
    const source = signalSources(reader(), () => 'a', () => null);
    expect(source.list().map((e) => e.status)).toEqual(['ready', 'ready']);
    hold(surface, false);
    expect(source.list().map((e) => e.status)).toEqual(['stale', 'stale']);
    // The clip box put back.
    hold(surface, true);
    expect(source.list().map((e) => e.status)).toEqual(['ready', 'ready']);
    // A run published over another surface than the one held is never listed as Ready.
    publishLabRun('flow-pulse', { outcome: { ok: true }, layerId: 'a', filename: null, surface: {} });
    expect(source.list().map((e) => `${e.type}:${e.status}`)).toEqual(['terrain-access:ready']);
    hold({}, true);
    expect(source.list()).toEqual([]);
  });
});

describe('the 3D layers of a lab run', () => {
  it('Flow Pulse drainage lines hide while the result is out of date, return when it is current, and go with a new result', () => {
    const host = fakeHost();
    const dtm = dtmOf([[4, 3, 2], [3, 2, 1], [2, 1, 0]]);
    announceTerrainSurfaces(() => now);
    hold(dtm, true);
    const outcome = runFlowPulse(dtm, projected, { ...FLOW_PULSE_DEFAULTS }, identity);
    if (!outcome.ok) throw new Error(`fixture run refused: ${outcome.code}`);
    const overlay = acquireFlowOverlay(host, () => false, dtm)!;
    overlay.setAccumulation(buildFlowAccumulationBuffers(outcome.grid, outcome.routed, outcome.accumulation, flowOverlayFrame('z', 0, 0, 1)));
    expect(shown(host)).toBe(true);
    expect(listed('flow-drainage')).toBe(true);
    hold(dtm, false);
    expect(shown(host)).toBe(false);
    expect(listed('flow-drainage')).toBe(false);
    hold(dtm, true);
    expect(shown(host)).toBe(true);
    expect(listed('flow-drainage')).toBe(true);
    hold(dtmOf([[1, 1, 1], [1, 1, 1], [1, 1, 1]]), true);
    expect(host.objects).toHaveLength(0);
    expect(listed('flow-drainage')).toBe(false);
  });

  it('the Terrain Access map hides while the result is out of date, returns when it is current, and goes with a new result', () => {
    const host = fakeHost();
    const dtm = dtmOf([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    announceTerrainSurfaces(() => now);
    hold(dtm, true);
    const preview = prepareTerrainAccessPreview(dtm, projected, PROFILE(), { interpolated: 'route', maxCells: 1_000_000, withheldExcluded: null });
    if (!preview.ok) throw new Error(`fixture preview refused: ${preview.code}`);
    const overlay = acquireTerrainAccessOverlay(host, () => false, dtm)!;
    overlay.setMap(buildTerrainAccessMapBuffers(preview.grid, preview.map, terrainAccessOverlayFrame('z', 0, 0, 1)));
    overlayRegistry.available().find((e) => e.id === 'terrain-access-map')!.set(true);
    expect(shown(host)).toBe(true);
    hold(dtm, false);
    expect(shown(host)).toBe(false);
    expect(listed('terrain-access-map')).toBe(false);
    hold(dtm, true);
    expect(shown(host)).toBe(true);
    expect(listed('terrain-access-map')).toBe(true);
    hold(null, false);
    expect(host.objects).toHaveLength(0);
  });
});
