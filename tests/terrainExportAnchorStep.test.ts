/**
 * terrainExportAnchorStep.test.ts: a scan left on its own after the other scan
 * is closed exports placed at the same origin as a session that opened only that
 * file, and the step given when the active scan is not the scan analysed names
 * what works in the state the layers are in at export time.
 *
 * The shipped Viewer method runs against a fake `this` holding the layer map.
 */
import { describe, it, expect } from 'vitest';
import { Viewer } from '../src/render/Viewer';
import { captureTerrainRunReads, recordTerrainRunReads, terrainExportAnchor, terrainExportOrigin, terrainRunReads } from '../src/app/projectFrame';
import {
  lonLatMapContext, LONLAT_ANCHOR_NOT_ANALYSED, LONLAT_ANCHOR_HIDDEN, LONLAT_ANCHOR_OTHER_SHOWN, LONLAT_ANCHOR_CLOSED, LONLAT_SHARED_FRAME,
} from '../src/export/lonLatMapper';
import { localFrameReasonFor } from '../src/terrain/export/demPackage';

// West opened first sets the project origin; east is placed 300 m E, 182 m N, 1 m up from it.
const west = { name: 'west.las', origin: [548951, 4118076, 603] as [number, number, number], sourceOrigin: [548951, 4118076, 603] as [number, number, number] };
const east = { name: 'east.las', origin: [549251, 4118258, 604] as [number, number, number], sourceOrigin: [549251, 4118258, 604] as [number, number, number] };
type Cloud = typeof west;
type Layer = { cloud: Cloud; visible: boolean; placement?: unknown };
const eastPlacement = { sourceOrigin: east.sourceOrigin, sourceToProject: [300, 182, 1], projectToSource: [-300, -182, -1] };

function viewerWith(layers: Record<string, Layer>): Viewer {
  const clouds = new Map(Object.entries(layers).map(([id, l]) => [id, { mesh: { visible: l.visible }, locked: false, cloud: l.cloud, placement: l.placement ?? null }]));
  return Object.assign(Object.create(Viewer.prototype) as Viewer, { _clouds: clouds, _streaming: null });
}
const ran = (atRun: Viewer, ids: string[]): NonNullable<ReturnType<typeof terrainRunReads>> => {
  const result = {};
  recordTerrainRunReads(result, captureTerrainRunReads(ids, atRun));
  return terrainRunReads(result)!;
};
const crs = { kind: 'projected', name: 'UTM', epsg: 6346, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;

describe('a scan left on its own after the other scan is closed', () => {
  // West was closed; east keeps its placement in the frame west set.
  const alone = viewerWith({ e: { cloud: east, visible: true, placement: eastPlacement } });

  it('exports placed, with no refusal', () => {
    const a = terrainExportAnchor(alone, east, ran(alone, ['e']));
    expect(a.placed).toBe(true);
    expect(a.sharedFrame).toBe(false);
    expect(lonLatMapContext(crs, terrainExportOrigin(east.origin, alone.layerProjectOffset('e')), a).lonLatRefusal).toBeUndefined();
  });

  it('places the surface at the same world coordinates as a session that opened only that file', () => {
    // The surface holds east's points shifted by its placement (project frame).
    const surfaceX = 0.50115966796875 + 300;
    const held = terrainExportOrigin(east.origin, alone.layerProjectOffset('e'));
    const fresh = terrainExportOrigin(east.origin, viewerWith({ e: { cloud: east, visible: true } }).layerProjectOffset('e'));
    expect(Math.abs((surfaceX + held[0]) - (0.50115966796875 + fresh[0]))).toBeLessThan(0.001);
    expect(held).toEqual([548951, 4118076, 603]);
    expect(fresh).toEqual(east.origin);
  });

  it('a scan never moved keeps exporting placed at its own origin', () => {
    const v = viewerWith({ w: { cloud: west, visible: true } });
    expect(terrainExportAnchor(v, west, ran(v, ['w'])).placed).toBe(true);
    expect(terrainExportOrigin(west.origin, v.layerProjectOffset('w'))).toEqual(west.origin);
  });

  it('two loaded scans at different origins both read still export in the local frame', () => {
    const both = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const a = terrainExportAnchor(both, west, ran(both, ['w', 'e']));
    expect(a).toMatchObject({ placed: false, sharedFrame: true, anchorNotAnalysed: false });
    expect(lonLatMapContext(crs, null, a).lonLatRefusal).toBe(LONLAT_SHARED_FRAME);
  });
});

describe('the step when the active scan is not the scan analysed', () => {
  it('the scan analysed is open and shown: make it active and run again', () => {
    const v = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false, placement: eastPlacement } });
    const a = terrainExportAnchor(v, east, ran(v, ['w']));
    expect(lonLatMapContext(crs, null, a).lonLatRefusal).toBe(LONLAT_ANCHOR_NOT_ANALYSED);
  });

  it('the scan analysed is hidden and another scan shown: show it and hide the other, or isolate it', () => {
    const atRun = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false, placement: eastPlacement } });
    const after = viewerWith({ w: { cloud: west, visible: false }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const a = terrainExportAnchor(after, east, ran(atRun, ['w']));
    expect(lonLatMapContext(crs, null, a).lonLatRefusal).toBe(LONLAT_ANCHOR_HIDDEN);
    expect(LONLAT_ANCHOR_HIDDEN).toContain('isolate');
    expect(localFrameReasonFor(LONLAT_ANCHOR_HIDDEN)).toBe(LONLAT_ANCHOR_HIDDEN);
  });

  it('another shown scan would also be read: hide or isolate the other scan', () => {
    const v = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const atRun = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false, placement: eastPlacement } });
    const a = terrainExportAnchor(v, east, ran(atRun, ['w']));
    expect(lonLatMapContext(crs, null, a).lonLatRefusal).toBe(LONLAT_ANCHOR_OTHER_SHOWN);
    expect(LONLAT_ANCHOR_OTHER_SHOWN).toContain('Hide the other shown scans');
    expect(localFrameReasonFor(LONLAT_ANCHOR_OTHER_SHOWN)).toBe(LONLAT_ANCHOR_OTHER_SHOWN);
  });

  it('the scan analysed has been closed: open it again', () => {
    const atRun = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false, placement: eastPlacement } });
    const reads = ran(atRun, ['w']);
    const after = viewerWith({ e: { cloud: east, visible: true, placement: eastPlacement } });
    const a = terrainExportAnchor(after, east, reads);
    expect(a.analysedName).toBe('west.las');
    expect(lonLatMapContext(crs, null, a).lonLatRefusal).toBe(LONLAT_ANCHOR_CLOSED);
    expect(LONLAT_ANCHOR_CLOSED).toContain('Open the scan analysed again');
    expect(localFrameReasonFor(LONLAT_ANCHOR_CLOSED)).toBe(LONLAT_ANCHOR_CLOSED);
  });

  it('no step text says another layer is loaded or to open the scan on its own', () => {
    for (const s of [LONLAT_ANCHOR_NOT_ANALYSED, LONLAT_ANCHOR_HIDDEN, LONLAT_ANCHOR_OTHER_SHOWN, LONLAT_ANCHOR_CLOSED]) {
      expect(s).not.toContain('on its own');
      expect(s).not.toMatch(/\u2014/);
    }
  });
});
