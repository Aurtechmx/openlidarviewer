/**
 * A terrain export is anchored only at the origin of a scan the gather read,
 * and named after that scan. The shipped Viewer methods run against a fake
 * `this` holding the layer map, so a Viewer that ignores the anchor fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Viewer } from '../src/render/Viewer';
import { terrainExportAnchor } from '../src/app/projectFrame';
import { lonLatMapContext, LONLAT_ANCHOR_NOT_ANALYSED } from '../src/export/lonLatMapper';
import { contourStudioRefusals } from '../src/ui/contourStudioMount';
import { lonLatRefusedFor } from '../src/ui/AnalysePanel';
import { geojsonPointer } from '../src/terrain/export/contourDeliverableBuild';

// Header minima of two adjacent scans: 300 m E, 182 m N and 1 m up apart.
const west = { name: 'west.las', sourceOrigin: [548953.8, 4118077.5, 600] as [number, number, number] };
const east = { name: 'east.las', sourceOrigin: [549253.8, 4118259.5, 601] as [number, number, number] };
type Layer = { cloud: typeof west; visible: boolean; locked?: boolean; placement?: unknown };

function viewerWith(layers: Record<string, Layer>): Viewer {
  const clouds = new Map(Object.entries(layers).map(([id, l]) => [id, { mesh: { visible: l.visible }, locked: l.locked ?? false, cloud: l.cloud, placement: l.placement ?? null }]));
  return Object.assign(Object.create(Viewer.prototype) as Viewer, { _clouds: clouds, _streaming: null });
}

const isolateWest = (): Viewer => viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false } });

describe('Viewer.terrainFrameIsSingleOrigin with an anchor', () => {
  it('is false for the active scan when only another scan is read (isolate other)', () => {
    expect(isolateWest().terrainFrameIsSingleOrigin(east)).toBe(false);
  });
  it('is false when the active scan is locked', () => {
    const v = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: true, locked: true } });
    expect(v.terrainFrameIsSingleOrigin(east)).toBe(false);
  });
  it('is true when the active scan is the one read', () => {
    expect(isolateWest().terrainFrameIsSingleOrigin(west)).toBe(true);
  });
  it('is true with no static anchor (streamed scan) or no anchor given', () => {
    expect(isolateWest().terrainFrameIsSingleOrigin(null)).toBe(true);
    expect(isolateWest().terrainFrameIsSingleOrigin()).toBe(true);
  });
});

describe('terrainExportAnchor', () => {
  it('east active, west isolated: not placed, not the shared frame, named after west', () => {
    expect(terrainExportAnchor(isolateWest(), east)).toEqual({ placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'run', analysedName: 'west.las' });
  });
  it('west active and read: placed, keeps the active name', () => {
    expect(terrainExportAnchor(isolateWest(), west)).toEqual({ placed: true, sharedFrame: false, anchorNotAnalysed: false, anchorStep: null, analysedName: null });
  });
  // One scan read is anchorable at its origin less its placement, so making it
  // active and running again places the export: the anchor step, not the shared frame.
  it('west active and hidden, east placed in the project frame: the active scan not read, named after east', () => {
    const placement = { sourceOrigin: east.sourceOrigin, sourceToProject: [300, 182, 1], projectToSource: [-300, -182, -1] };
    const v = viewerWith({ w: { cloud: west, visible: false }, e: { cloud: east, visible: true, placement } });
    expect(terrainExportAnchor(v, west)).toEqual({ placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'run', analysedName: 'east.las' });
  });
  it('both read at different origins: the shared frame, not the anchor case', () => {
    const v = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: true } });
    expect(terrainExportAnchor(v, east)).toEqual({ placed: false, sharedFrame: true, anchorNotAnalysed: false, anchorStep: null, analysedName: null });
  });
});

describe('text for an export whose active scan was not analysed', () => {
  const crs = { kind: 'projected', name: 'NAD83(2011) / UTM zone 17N', epsg: 6346, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
  it('lon/lat names the cause and the step, not the shared frame', () => {
    const ctx = lonLatMapContext(crs, null, { sharedFrame: false, anchorNotAnalysed: true });
    expect(ctx).toEqual({ lonLatRefusal: LONLAT_ANCHOR_NOT_ANALYSED });
    expect(LONLAT_ANCHOR_NOT_ANALYSED).toContain('Make the scan analysed the active scan, run terrain analysis again, then export.');
    expect(LONLAT_ANCHOR_NOT_ANALYSED).not.toContain('Open the scan on its own');
  });
  it('the Studio note gives that sentence with no source-CRS pointer', () => {
    const result = { model: { features: [{}] } } as never;
    const ctx = lonLatMapContext(crs, null, { anchorNotAnalysed: true });
    expect(contourStudioRefusals(result, lonLatRefusedFor(ctx)).geojson).toBe(LONLAT_ANCHOR_NOT_ANALYSED);
  });
  it('the Complete package points to the local-frame GeoJSON', () => {
    expect(geojsonPointer(LONLAT_ANCHOR_NOT_ANALYSED, true)).toBe('The contours are in the local-frame GeoJSON.');
  });
});

describe('main.ts wiring', () => {
  const src = readFileSync('src/main.ts', 'utf8');
  it('takes the origin and the lon/lat refusal from the anchor check on the layers the held result read', () => {
    expect(src).toContain('const anchor = terrainExportAnchor(viewer, cloud, terrainRunReads(analysePanel?.currentResult()));');
    expect(src).toContain("const place = terrainExportPlace(anchor, cloud, streaming, viewer.layerProjectOffset(scans.activeId ?? ''), kmlDeps.scanExtent()?.extent), origin = place.origin;");
    expect(src).toContain('lonLatMapContext(cur ?? null, origin ?? null, { ...anchor, ...place }),');
  });
  it('leaves recording the layers each run read to the runner, which takes them at the gather', () => {
    expect(src).not.toContain('recordTerrainRunReads(');
    expect(src).toContain('runCrsRefusal: () => terrainBlockReason(viewer, scans.activeCloud(), crsService)'); // a run reading a scan in another CRS than the active scan is refused
    expect(src).toContain('terrainExportAnchor(viewer, scans.activeCloud(), terrainRunReads(analysePanel?.currentResult())).analysedName');
  });
  it('names terrain exports and the sheet title after the scan read', () => {
    expect(src).toContain('getExportBasename: analysedScanName,');
    expect(src).toContain('title: `${analysedScanName()}: Contours`');
  });
});
