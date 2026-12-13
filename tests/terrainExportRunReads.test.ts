/**
 * terrainExportRunReads.test.ts: a terrain export is placed and named from the
 * layers the RUN read, recorded with its result, not from what is shown when the
 * export is pressed. The local-frame step names what places the export, and
 * every file of a local-frame export names the CRS as the source, not placed.
 *
 * The shipped Viewer method runs against a fake `this` holding the layer map.
 */
import { describe, it, expect } from 'vitest';
import { Viewer } from '../src/render/Viewer';
import { captureTerrainRunReads, recordTerrainRunReads, terrainExportAnchor, terrainRunReads } from '../src/app/projectFrame';
import {
  lonLatMapContext, LONLAT_ANCHOR_NOT_ANALYSED, LONLAT_ANCHOR_HIDDEN, LONLAT_ANCHOR_CLOSED, LONLAT_SHARED_FRAME,
} from '../src/export/lonLatMapper';
import { localFrameReasonFor } from '../src/terrain/export/demPackage';
import { contourStudioRefusals } from '../src/ui/contourStudioMount';
import { lonLatRefusedFor } from '../src/ui/AnalysePanel';
import { analysisFreshnessBreach } from '../src/science/analysisFreshness';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { serializeContours } from '../src/terrain/contour/contourDownload';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildContourDeliverableFromResult, type DeliverableBuildOptions } from '../src/terrain/export/contourDeliverableBuild';
import { exportDigests } from '../src/science/exportDigestRecord';
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';

// West opened first (it sets the project origin, no placement); east and C beside it.
const west = { name: 'west.las', sourceOrigin: [500000, 4100000, 0] as [number, number, number] };
const east = { name: 'east.las', sourceOrigin: [500300, 4100182, 1] as [number, number, number] };
const unmounted = { name: 'C.las', sourceOrigin: [7000000, 900000, 300] as [number, number, number] };
type Cloud = typeof west;
type Layer = { cloud: Cloud; visible: boolean; locked?: boolean; placement?: unknown; mounted?: boolean };

function viewerWith(layers: Record<string, Layer>): Viewer {
  const clouds = new Map(Object.entries(layers).map(([id, l]) => [id, {
    mesh: { visible: l.visible }, locked: l.locked ?? false, cloud: l.cloud, placement: l.placement ?? null, ...(l.mounted === false ? { mounted: false } : {}),
  }]));
  return Object.assign(Object.create(Viewer.prototype) as Viewer, { _clouds: clouds, _streaming: null });
}
const eastPlacement = { sourceOrigin: east.sourceOrigin, sourceToProject: [300, 182, 1], projectToSource: [-300, -182, -1] };
/** What a run read, captured from the layers at the gather and recorded with its result, as the runner does. */
const ran = (atRun: Viewer, ids: string[]): NonNullable<ReturnType<typeof terrainRunReads>> => {
  const result = {};
  recordTerrainRunReads(result, captureTerrainRunReads(ids, atRun));
  return terrainRunReads(result)!;
};

describe('the anchor comes from the layers the run read (G09, G19)', () => {
  it('records and returns the read layers, their names and frame with the result, and nothing for an unrecorded one', () => {
    const result = {};
    recordTerrainRunReads(result, captureTerrainRunReads(['w'], viewerWith({ w: { cloud: west, visible: true } })));
    expect(terrainRunReads(result)).toEqual({ ids: ['w'], names: ['west.las'], singleOrigin: true });
    expect(terrainRunReads({})).toBeNull();
    expect(terrainRunReads(null)).toBeNull();
    recordTerrainRunReads({}, captureTerrainRunReads(null, null));
    expect(captureTerrainRunReads(null, null)).toBeNull();
  });

  it('C active and unmounted, west isolated for the run, then C isolated: still not placed and named after west', () => {
    // After the run the user shows C and hides west: the gather would read C now.
    const atRun = viewerWith({ w: { cloud: west, visible: true }, c: { cloud: unmounted, visible: false, mounted: false } });
    const after = viewerWith({ w: { cloud: west, visible: false }, c: { cloud: unmounted, visible: true, mounted: false } });
    expect(terrainExportAnchor(after, unmounted, ran(atRun, ['w']))).toEqual({
      placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'show', analysedName: 'west.las',
    });
  });

  it('west active and read, then the other scan isolated: still placed at west and named after west', () => {
    const after = viewerWith({ w: { cloud: west, visible: false }, c: { cloud: unmounted, visible: true, mounted: false } });
    expect(terrainExportAnchor(after, west, ran(after, ['w']))).toEqual({
      placed: true, sharedFrame: false, anchorNotAnalysed: false, anchorStep: null, analysedName: null,
    });
    // The live state alone would have named and placed it after C.
    expect(terrainExportAnchor(after, west).analysedName).toBe('C.las');
  });

  it('east active and hidden for the run, then east shown and west hidden: not placed at east, named after west', () => {
    const after = viewerWith({ w: { cloud: west, visible: false }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const a = terrainExportAnchor(after, east, ran(after, ['w']));
    expect(a.placed).toBe(false);
    expect(a.analysedName).toBe('west.las');
    expect(lonLatMapContext(null, null, a)).toEqual({ lonLatRefusal: LONLAT_ANCHOR_HIDDEN });
  });

  it('east shown again beside west after the run keeps the anchor reason, not the shared-frame one', () => {
    const after = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const a = terrainExportAnchor(after, east, ran(after, ['w']));
    expect(a).toMatchObject({ placed: false, sharedFrame: false, anchorNotAnalysed: true, analysedName: 'west.las' });
  });

  it('east active and hidden, the run reads west, then west is closed: not placed, named after west, anchor reason', () => {
    const atRun = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false, placement: eastPlacement } });
    const reads = ran(atRun, ['w']);
    const after = viewerWith({ e: { cloud: east, visible: true, placement: eastPlacement } });
    expect(after.terrainFrameIsSingleOrigin(east, ['w'])).toBe(false);
    const a = terrainExportAnchor(after, east, reads);
    expect(a).toEqual({ placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'reopen', analysedName: 'west.las' });
    const crs = { kind: 'projected', name: 'UTM', epsg: 6346, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
    expect(lonLatMapContext(crs, null, a)).toEqual({ lonLatRefusal: LONLAT_ANCHOR_CLOSED });
    expect(localFrameReasonFor(lonLatMapContext(crs, null, a).lonLatRefusal)).toBe(LONLAT_ANCHOR_CLOSED);
  });

  it('west active and read with a scan at the same origin, which is then closed: still placed at west', () => {
    const tile = { name: 'tile.las', sourceOrigin: west.sourceOrigin };
    const atRun = viewerWith({ w: { cloud: west, visible: true }, t: { cloud: tile, visible: true } });
    const reads = ran(atRun, ['w', 't']);
    const after = viewerWith({ w: { cloud: west, visible: true } });
    expect(terrainExportAnchor(after, west, reads)).toEqual({ placed: true, sharedFrame: false, anchorNotAnalysed: false, anchorStep: null, analysedName: null });
  });

  it('west active and hidden, the run reads east (placed), then east is closed: the step opens east again, named after east', () => {
    const atRun = viewerWith({ w: { cloud: west, visible: false }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const reads = ran(atRun, ['e']);
    const after = viewerWith({ w: { cloud: west, visible: true } });
    const a = terrainExportAnchor(after, west, reads);
    expect(a).toEqual({ placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'reopen', analysedName: 'east.las' });
    expect(lonLatMapContext(null, null, a)).toEqual({ lonLatRefusal: LONLAT_ANCHOR_CLOSED });
  });

  it('with no recorded reads the live gather still decides', () => {
    const v = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false } });
    expect(terrainExportAnchor(v, east, null)).toMatchObject({ placed: false, anchorNotAnalysed: true, analysedName: 'west.las' });
  });
});

describe('the anchor step leads to a placed export (G10, G20)', () => {
  it('says to run terrain analysis again, because making the scan active alone leaves the held result stale', () => {
    expect(LONLAT_ANCHOR_NOT_ANALYSED).toContain('run terrain analysis again');
    // The held result was stamped with the scan active at run time (east).
    // Making west active without a run is a scan breach: the export is refused.
    const stamp = { targetId: 'e', classificationEpoch: 0, crsRevision: 1, coverageMode: 'full' };
    expect(analysisFreshnessBreach(stamp, { targetId: 'w', classificationEpoch: 0, crsRevision: 1 }, (a, b) => a === b)).toBe('scan');
  });

  it('following the step (west active, west still isolated, run again) gives a placed export with no refusal', () => {
    const v = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: false, placement: eastPlacement } });
    // The new run reads west, and its result records that.
    const a = terrainExportAnchor(v, west, ran(v, ['w']));
    expect(a.placed).toBe(true);
    expect(lonLatMapContext(null, west.sourceOrigin, a).lonLatRefusal).toBeUndefined();
  });
});

describe('active scan hidden beside a placed scan (G11)', () => {
  const v = viewerWith({ w: { cloud: west, visible: false }, e: { cloud: east, visible: true, placement: eastPlacement } });
  const a = terrainExportAnchor(v, west, ran(v, ['e']));

  it('says the active scan is not the scan analysed and to make east active and run again, which places it', () => {
    expect(a).toEqual({ placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'run', analysedName: 'east.las' });
    expect(lonLatMapContext(null, null, a)).toEqual({ lonLatRefusal: LONLAT_ANCHOR_NOT_ANALYSED });
    expect(terrainExportAnchor(v, east, ran(v, ['e'])).placed).toBe(true);
  });

  it('the README Frame line and the Studio GeoJSON button give that sentence', () => {
    expect(localFrameReasonFor(LONLAT_ANCHOR_NOT_ANALYSED)).toBe(LONLAT_ANCHOR_NOT_ANALYSED);
    const result = { model: { features: [{}] } } as never;
    expect(contourStudioRefusals(result, lonLatRefusedFor(lonLatMapContext(null, null, a))).geojson).toBe(LONLAT_ANCHOR_NOT_ANALYSED);
  });

  it('both scans read at different origins with the active one among them stays the shared frame', () => {
    const both = viewerWith({ w: { cloud: west, visible: true }, e: { cloud: east, visible: true, placement: eastPlacement } });
    const b = terrainExportAnchor(both, west, ran(both, ['w', 'e']));
    expect(b).toMatchObject({ sharedFrame: true, anchorNotAnalysed: false, anchorStep: null });
    const crs = { kind: 'projected', name: 'UTM', epsg: 6346, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
    expect(lonLatMapContext(crs, null, b).lonLatRefusal).toBe(LONLAT_SHARED_FRAME);
  });
});

describe('every file of a local-frame export names the CRS as the source, not placed (G00, G12)', () => {
  const DIGESTS = exportDigests(null, { source: 'las-vlr', name: 'NAD83(2011) / UTM zone 17N', epsg: 6346, verticalEpsg: 5703 });
  const pts = (): Float32Array => {
    const p: number[] = [];
    for (let i = 0; i < 30; i += 0.5) for (let j = 0; j < 30; j += 0.5) p.push(i, j, 4 * Math.exp(-((i - 15) ** 2 + (j - 15) ** 2) / 80));
    return new Float32Array(p);
  };
  const result = analyseContours(pts(), {
    intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
    shapeStyle: 'generalized', crs: 'EPSG:6346', horizontalEpsg: 6346, verticalEpsg: 5703, verticalDatum: 'NAVD88 height (EPSG:5703)',
  } as Parameters<typeof analyseContours>[1]);
  const provenance = buildExportProvenance(result, { digests: DIGESTS, basename: 'west', generatedAt: new Date('2026-01-01T00:00:00Z'), softwareVersion: '0.7.2', metricVersion: 'v0.4.4', verticalUnitToMetres: 1 });
  const NOT_PLACED = /source CRS .*EPSG:6346.*, not placed \(local frame\)/;
  const placedAt = { x: 548950, y: 4118490, z: 600 };
  const serialize = (fmt: 'dxf' | 'svg' | 'geojson-native', worldOrigin: typeof placedAt | null): string =>
    serializeContours(result.model, fmt, { basename: 'west', labels: result.labels, provenance, worldOrigin, linearUnit: 'metre' }).content as string;
  const line = (text: string, key: string): string => text.split('\n').find((l) => l.includes(key)) ?? '';

  it('the standalone DXF stamp', () => {
    const local = serialize('dxf', null);
    expect(line(local, 'Horizontal CRS')).toMatch(NOT_PLACED);
    expect(line(local, 'CRS origin')).toContain('not placed (local frame)');
    const placed = serialize('dxf', placedAt);
    expect(line(placed, 'Horizontal CRS')).not.toContain('not placed');
    expect(line(placed, 'Horizontal CRS')).toContain('EPSG:6346');
  });

  it('the SVG metadata and its title block', () => {
    const local = serialize('svg', null);
    const meta = local.slice(local.indexOf('<metadata>'), local.indexOf('</metadata>'));
    expect(line(meta, 'Horizontal CRS')).toMatch(NOT_PLACED);
    expect(local).toMatch(/Horizontal CRS: source CRS .*EPSG:6346.*, not placed \(local frame\)/);
    expect(serialize('svg', placedAt)).not.toContain('not placed');
  });

  it('the source-CRS GeoJSON metadata', () => {
    const md = (JSON.parse(serialize('geojson-native', null)) as { metadata: Record<string, unknown> }).metadata;
    expect(md.horizontalCrs).toMatch(NOT_PLACED);
    expect(md.localFrame).toBe(true);
    const placedMd = (JSON.parse(serialize('geojson-native', placedAt)) as { metadata: Record<string, unknown> }).metadata;
    expect(placedMd.horizontalCrs).toBe(provenance.horizontalCrs);
    expect(placedMd.localFrame).toBeUndefined();
  });

  it('the Complete (ZIP) DXF, source-CRS GeoJSON and provenance JSON', () => {
    const zip = buildContourDeliverableFromResult(result, {
      decision: validatedDecision(DTM_CLAIMS), basename: 'west', worldOrigin: null, isGeographic: false, digests: DIGESTS,
      linearUnit: 'metre', verticalUnitToMetres: 1, softwareVersion: '0.7.2', metricVersion: 'v0.4.4',
      generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null,
    } as DeliverableBuildOptions);
    const text = (n: string): string => new TextDecoder().decode(extractEntry(zip, n)!);
    expect(line(text('west_Contours_Cartographic.dxf'), 'Horizontal CRS')).toMatch(NOT_PLACED);
    const gj = JSON.parse(text('west_Contours_SourceCRS.geojson')) as { metadata: Record<string, unknown> };
    expect(gj.metadata.horizontalCrs).toMatch(NOT_PLACED);
    expect(gj.metadata.localFrame).toBe(true);
    const pj = JSON.parse(text('west_Provenance.json')) as Record<string, unknown>;
    expect(pj.horizontalCrs).toMatch(NOT_PLACED);
    expect(pj.localFrame).toBe(true);
  });

  it('agrees with the DEM README wording', () => {
    const demLine = provenanceLines(provenance, { notPlaced: true }).find((l) => l.startsWith('Horizontal CRS'))!;
    expect(line(serialize('dxf', null), 'Horizontal CRS')).toContain(demLine.replace(/^Horizontal CRS\s+/, ''));
  });
});
