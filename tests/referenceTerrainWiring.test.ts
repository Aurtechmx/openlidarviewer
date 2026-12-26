/**
 * Opening an elevation raster beside the terrain on screen: when the dialog is
 * refused, what the file states, which choices block, and what a run returns.
 * The dialog is replaced with a recorder; reading and subtracting are the real
 * code, and ASCII grids are read in this thread.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReferenceChoice, ReferencePreview, ReferenceTerrainDialogDeps } from '../src/ui/referenceTerrainDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/referenceTerrainDialog', () => ({ openReferenceTerrainDialog: (d: unknown) => { dialogs.push(d); } }));

const downloads = vi.hoisted(() => [] as Array<{ name: string; blob: Blob }>);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => { downloads.push({ name, blob }); } }));

import { openReferenceComparison, openReferenceTerrain, type ReferenceTerrainHost, type ReferenceTerrainInput, type ReferenceTerrainShell } from '../src/app/referenceTerrainWiring';
import { recordTerrainRunReads } from '../src/app/projectFrame';
import { spatialContextFrom, type SpatialContext } from '../src/geo/SpatialContext';
import { crsFromWkt } from '../src/io/crs';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { readAsciiGrid } from '../src/io/asciiGridRead';
import { NAVD88, UTM_10N } from './helpers/esriWkt';
import { textOf } from './helpers/zipReader';
import { asciiGrid, elevationTiff, fileOf, type ElevationTiffSpec } from './helpers/elevationTiff';

const frameOf = (): SpatialContext => spatialContextFrom({ ...crsFromWkt(wktForEpsg(32610)!), epsg: 32610, verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalLinearUnit: 'metre', verticalUnitToMetres: 1 });

/** Terrain heights 101 to 104 at (10, 20), cells of 2 m; the reference below is 1 m lower. */
function terrain(over: Partial<ReferenceTerrainInput> = {}): ReferenceTerrainInput {
  const dtm = { z: new Float32Array([1, 2, 3, 4]), coverage: new Uint8Array([2, 1, 2, 0]), cols: 2, rows: 2, cellSizeM: 2, originH1: 0, originH2: 0 };
  return {
    result: { dtm } as unknown as ReferenceTerrainInput['result'], worldOriginX: 10, worldOriginY: 20, worldOriginZ: 100,
    filename: 'ridge.laz', sceneUpAxis: 'z', isStale: () => false, ...over,
  };
}

const ROWS = [[102, 103], [100, 101]];
const tif = (s: Partial<ElevationTiffSpec> = {}): File => fileOf('ref.tif', elevationTiff({ rows: ROWS, ...s }));
const CHOICE: ReferenceChoice = { surface: 'dtm', missing: null, read: 'whole' };
const idle = (): AbortSignal => new AbortController().signal;

beforeEach(() => { dialogs.length = 0; downloads.length = 0; });

async function open(input: ReferenceTerrainInput | null, over: Partial<ReferenceTerrainShell> = {}) {
  const toasts: string[] = [];
  await openReferenceComparison({ input: async () => input, frame: () => ({ context: frameOf(), wkt: null }), toast: (m) => toasts.push(m), readAscii: readAsciiGrid, ...over });
  return { toasts, deps: dialogs.at(-1) as ReferenceTerrainDialogDeps | undefined };
}
async function previewOf(files: File[], input = terrain(), over: Partial<ReferenceTerrainShell> = {}): Promise<ReferencePreview> {
  const p = await (await open(input, over)).deps!.preview(files, idle());
  if ('refusal' in p) throw new Error(p.refusal);
  return p;
}

describe('opening', () => {
  it.each([
    ['no terrain', null, 'Run terrain analysis first. A reference terrain is compared with its current result.'],
    ['a Y-up scan', terrain({ sceneUpAxis: 'y' }), 'A reference terrain is compared on Z-up scans.'],
    ['no world position', terrain({ worldOriginZ: null }), 'The terrain has no world position, so a reference file cannot be placed on it.'],
  ] as const)('is refused with %s', async (_what, input, message) => {
    const { toasts, deps } = await open(input);
    expect([toasts, deps]).toEqual([[message], undefined]);
  });

  it('asks the Analyse panel for its result', async () => {
    const toast = vi.fn();
    const panel = { flowPulseInput: () => null } as unknown as Awaited<ReturnType<ReferenceTerrainHost['panel']>>;
    await openReferenceTerrain({ panel: async () => panel, crs: { context: frameOf, current: () => null }, toast });
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

describe('what the file states', () => {
  it('is listed, and nothing blocks once the surface is stated', async () => {
    const p = await previewOf([tif({ noData: '-9999' })]);
    const facts = new Map(p.facts);
    expect(facts.get('File')).toBe('ref.tif');
    expect(facts.get('Format')).toBe('GeoTIFF, float32 samples.');
    expect(facts.get('Grid')).toBe('2 by 2 cells of 2');
    expect(facts.get('Extent')).toBe('X 10 to 14, Y 20 to 24');
    expect(facts.get('Coordinate system')).toContain('32610');
    expect(facts.get('Height reference')).toMatch(/NAVD88|5703/);
    expect(facts.get('Height unit')).toBe('m');
    expect(facts.get('Cells with no height')).toBe('Marked -9999');
    expect(p.asksMissing).toBe(false);
    expect(p.reads).toEqual([{ id: 'whole', label: 'The whole file, 2 by 2 cells', refusal: null }]);
    expect(p.issues({ ...CHOICE, surface: null }).map((i) => i.code)).toEqual(['surface.undeclared']);
    expect(p.issues(CHOICE)).toEqual([]);
  });
  it('states the scale, and what is not stated', async () => {
    const items = '<Item name="SCALE" sample="0" role="scale">0.5</Item><Item name="OFFSET" sample="0" role="offset">-3</Item>';
    const facts = new Map((await previewOf([tif({ items, horizontal: null, vertical: null })])).facts);
    expect(facts.get('Format')).toBe('GeoTIFF, float32 samples. Height = stored value x 0.5 - 3.');
    expect(['Coordinate system', 'Height reference', 'Height unit', 'Cells with no height'].map((k) => facts.get(k))).toEqual(['Not stated', 'Not stated', 'Not stated', 'No NoData value stated']);
  });
  it('refuses a file that is no elevation raster, and a cancelled read', async () => {
    const { deps } = await open(terrain());
    expect(await deps!.preview([fileOf('a.tif', 'no')], idle())).toHaveProperty('refusal');
    const stop = new AbortController();
    stop.abort();
    expect(await deps!.preview([tif()], stop.signal)).toEqual({ refusal: 'Reading was cancelled.' });
  });
});

describe('what the terrain was built from', () => {
  const basisOf = async (analysedBasis: ReferenceTerrainInput['analysedBasis']) => (await open(terrain({ analysedBasis }))).deps!.terrain;
  const full = { coverage: 'full', analysedPointCount: 500, declaredPointCount: 500, loadStride: null } as const;
  it('is stated for a full read, with nothing to warn about', async () => {
    expect(await basisOf(full)).toEqual({ basis: 'Terrain built from: 500 of 500 points (full read).', limited: false });
  });
  it('is a limit for a sample, a clip box, several scans and an area', async () => {
    const sampled = await basisOf({ coverage: 'sampled', analysedPointCount: 300_000, declaredPointCount: 90_000_000, loadStride: 300, scanCount: 2, clip: { kept: 300_000, total: 400_000, mode: 'keep-inside' } });
    expect(sampled.limited).toBe(true);
    for (const part of ['300,000 of 90,000,000 points', 'from 2 scans', 'whole-dataset support not claimed', 'inside a clip box']) expect(sampled.basis).toContain(part);
    const area = await basisOf({ ...full, area: { name: 'the drawn area', complete: false, problems: ['a node failed'], nodesRead: 3, nodesRequired: 4, pointsInside: 400, pointsUsed: 400, withheldExcluded: 0, excludedClasses: [], marginPoints: 1, marginCells: 2, pastSource: false, heightRange: null } } as never);
    expect(area.limited).toBe(true);
    expect(area.basis).toMatch(/^Terrain points: Read from the source inside the drawn area/);
    expect(area.basis).toContain('Incomplete area read: 3 of 4 nodes read');
  });
  it('is said to be unknown when it was not recorded, and a sampled grid says so by itself', async () => {
    expect(await basisOf(null)).toEqual({ basis: 'How many points the terrain was built from is not recorded.', limited: true });
    const input = terrain({ analysedBasis: full });
    const sampled = { ...input, result: { dtm: { ...input.result.dtm, coverageMode: 'sampled' } } as unknown as ReferenceTerrainInput['result'] };
    expect((await open(sampled)).deps!.terrain).toMatchObject({ limited: true, basis: expect.stringContaining('a sample of the points') });
  });
});

describe('a comparison', () => {
  it('gives terrain minus reference', async () => {
    const r = await (await previewOf([tif()])).run(CHOICE, idle(), () => {});
    expect(r).toMatchObject({ state: 'ready', name: 'ref.tif', value: { cells: 4, compared: 3, missingInTerrain: 1, all: { mean: 1 }, interpolated: { cells: 1 } } });
  });

  const comparedWith = async (over: Partial<ReferenceTerrainInput>) => {
    const r = await (await previewOf([tif()], terrain(over))).run(CHOICE, idle(), () => {});
    if (r.state !== 'ready') throw new Error(r.message);
    return r;
  };

  it('is saved with the names and digests of both files', async () => {
    // The panel names its scan without the extension, and a name can hold a dot of its own.
    const input = terrain({ filename: 'ridge.v2' });
    recordTerrainRunReads(input.result, { ids: ['1'], names: ['ridge.v2.laz'], singleOrigin: true });
    const r = await comparedWith({ ...input, exportDigests: async () => ({ sourceSha256: 'a'.repeat(64), sourceSha256Note: null }) as never });
    expect(await r.save(idle())).toBe('ridge.v2-minus-ref.zip');
    expect(downloads.map((d) => d.name)).toEqual(['ridge.v2-minus-ref.zip']);
    const figures = JSON.parse(textOf(new Uint8Array(await downloads[0]!.blob.arrayBuffer()), 'figures.json'));
    expect(figures).toMatchObject({
      terrain: { files: ['ridge.v2.laz'], sha256: 'a'.repeat(64) }, reference: { file: 'ref.tif', sha256: r.reference.source.sha256 },
      cells: { shared: 4, compared: 3, missingInTerrain: 1, refused: 0 }, figures: { all: { mean: 1 } }, coordinateSystem: { epsg: 32610 },
    });
    expect(figures.software).toMatch(/^OpenLiDARViewer \d/);
  });

  it('names the scan as the panel does when the run recorded no file, and says that its digest is not recorded', async () => {
    const r = await comparedWith({ filename: 'ridge' });
    await r.save(idle());
    const { terrain: t } = JSON.parse(textOf(new Uint8Array(await downloads[0]!.blob.arrayBuffer()), 'figures.json'));
    expect(t).toMatchObject({ files: ['ridge'], sha256: null, sha256Note: 'not recorded by this export path' });
  });

  it('gives the name the browser writes when the scan name cannot be a file name', async () => {
    const r = await comparedWith({ filename: 'ridge 09:30' });
    expect(await r.save(idle())).toBe('ridge 09_30-minus-ref.zip');
    expect(downloads.map((d) => d.name)).toEqual(['ridge 09_30-minus-ref.zip']);
  });

  it('is not saved once the terrain or the figures shown are others', async () => {
    let stale = false;
    const r = await comparedWith({ isStale: () => stale });
    const dropped = new AbortController();
    const late = r.save(dropped.signal);
    dropped.abort();
    await expect(late).rejects.toThrow('The terrain on screen changed.');
    stale = true;
    await expect(r.save(idle())).rejects.toThrow('The terrain on screen changed.');
    expect(downloads).toEqual([]);
  });

  it('is the same after the camera moved: it reads the terrain, its place and the file only', async () => {
    const input = terrain();
    const p = await previewOf([tif({ rows: [[102.5, 103], [99, 101.25]] })], input);
    const cellsOf = (r: Awaited<ReturnType<typeof p.run>>) => (r.state === 'ready' ? { value: r.value, reference: r.reference } : r.message);
    const first = cellsOf(await p.run(CHOICE, idle(), () => {}));
    // Neither the input nor the preview holds a camera.
    const again = cellsOf(await p.run(CHOICE, idle(), () => {}));
    const reopened = cellsOf(await (await previewOf([tif({ rows: [[102.5, 103], [99, 101.25]] })], input)).run(CHOICE, idle(), () => {}));
    expect(first).toHaveProperty('value.compared', 3);
    expect(again).toEqual(first);
    expect(reopened).toEqual(first);
  });

  it('reads an ASCII grid with its .prj, and asks for the missing-value policy', async () => {
    const wkt = compoundWkt(wktForEpsg(32610)!, 5703)!;
    const text = asciiGrid([[102, -9999], [100, 101]]).replace('NODATA_value -9999\n', '');
    const p = await previewOf([fileOf('ref.asc', text), fileOf('ref.prj', wkt)]);
    expect(p.asksMissing).toBe(true);
    expect(p.issues(CHOICE).map((i) => i.code)).toEqual(['missing.undeclared']);
    expect(p.issues({ ...CHOICE, missing: 'default' })).toEqual([]);
    expect(await p.run({ ...CHOICE, missing: 'default' }, idle(), () => {})).toMatchObject({ state: 'ready', value: { compared: 3, missingInBoth: 1, all: { mean: 1 } } });
  });

  it('reads an ASCII grid with the .prj Esri software writes', async () => {
    const files = [fileOf('ref.asc', asciiGrid(ROWS)), fileOf('ref.prj', `${UTM_10N},${NAVD88}`)];
    const p = await previewOf(files);
    expect(new Map(p.facts).get('Height reference')).toContain('5703');
    expect(p.issues(CHOICE)).toEqual([]);
    expect(await p.run(CHOICE, idle(), () => {})).toMatchObject({ state: 'ready', value: { compared: 3, all: { mean: 1 } } });
    // A scan that states its system by a definition alone is matched through its WKT.
    const context = spatialContextFrom({ ...crsFromWkt(UTM_10N), verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalLinearUnit: 'metre', verticalUnitToMetres: 1 });
    expect((await previewOf([tif()], terrain(), { frame: () => ({ context, wkt: UTM_10N }) })).issues(CHOICE)).toEqual([]);
  });

  it('offers the part under the terrain, and gives the same figures from it', async () => {
    const rows = Array.from({ length: 6 }, (_, r) => Array.from({ length: 5 }, (_, c) => 100 + c + (5 - r)));
    const p = await previewOf([tif({ rows, place: [8, 18, 2] })]);
    expect(p.reads).toEqual([
      { id: 'whole', label: 'The whole file, 5 by 6 cells', refusal: null },
      { id: 'crop', label: 'Only the part under the terrain, 2 by 2 cells', refusal: null },
    ]);
    const [whole, part] = await Promise.all((['whole', 'crop'] as const).map((read) => p.run({ ...CHOICE, read }, idle(), () => {})));
    if (whole!.state !== 'ready' || part!.state !== 'ready') throw new Error('refused');
    expect(part!.value.all).toEqual(whole!.value.all);
    expect([...part!.value.difference]).toEqual([...whole!.value.difference]);
    expect(part!.reference.window).toEqual({ col: 1, row: 3, width: 2, height: 2 });
  });

  it('says why a file too large is not read whole and offers the part', async () => {
    const p = await previewOf([fileOf('big.asc', asciiGrid(ROWS, { ncols: 5000, nrows: 5000 }))]);
    expect(p.reads[0]!.refusal).toMatch(/16,000,000 cells/);
    expect(p.reads[1]).toMatchObject({ id: 'crop', refusal: null });
    const hard = await previewOf([fileOf('huge.asc', asciiGrid(ROWS, { ncols: 20000, nrows: 20000 }))]);
    expect(hard.reads[0]!.refusal).toMatch(/268,435,456/);
  });

  it('refuses a file on another grid, before and at the run', async () => {
    const p = await previewOf([tif({ place: [11, 20, 2] })]);
    expect(p.issues(CHOICE).map((i) => i.code)).toEqual(['grid.lattice']);
    expect(await p.run(CHOICE, idle(), () => {})).toMatchObject({ state: 'refused', message: expect.stringContaining('0.5 of a cell') });
  });

  it('says why a top surface is not there', async () => {
    const p = await previewOf([tif()]);
    const c = { ...CHOICE, surface: 'dsm:all-returns' } as const;
    expect(p.issues(c)).toHaveLength(1);
    expect(await p.run(c, idle(), () => {})).toEqual({ state: 'refused', message: p.issues(c)[0]!.detail });
  });

  it('ends as cancelled, at the read and after it', async () => {
    const p = await previewOf([tif()]);
    const stop = new AbortController();
    expect(await p.run(CHOICE, stop.signal, () => stop.abort())).toEqual({ state: 'cancelled', message: 'Cancelled. Nothing was compared.' });
    const late = new AbortController();
    expect(await p.run(CHOICE, late.signal, (text) => { if (text.startsWith('Subtracting')) late.abort(); })).toMatchObject({ state: 'cancelled' });
  });

  it('is dropped when the terrain changed before, during and after the read', async () => {
    for (const at of [0, 1, 2]) {
      let checks = 0;
      const p = await previewOf([tif()], terrain({ isStale: () => checks++ >= at }));
      expect(await p.run(CHOICE, idle(), () => {})).toMatchObject({ state: 'stale' });
    }
  });

  it('tells the dialog only once the terrain is another one', async () => {
    let stale = false;
    let notify = (): void => {};
    const stop = vi.fn();
    const { deps } = await open(terrain({ isStale: () => stale, onResultChange: (f) => { notify = f; return stop; } }));
    const changed = vi.fn();
    const off = deps!.onTerrainChange(changed);
    notify();
    expect(changed).not.toHaveBeenCalled();
    stale = true;
    notify();
    expect(changed).toHaveBeenCalledTimes(1);
    off();
    expect(stop).toHaveBeenCalled();
  });
});
