/**
 * Tile states drawn from real LAS and LAZ headers, compared with what an
 * index states about them. No point is decoded.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { crsFromWkt } from '../src/io/crs';
import { parseVpc, resolveVpcAssets, selectionByPath, type VpcIndex } from '../src/io/vpc';
import { COMPARE_MAX_BYTES, HeaderSlots, boundsUnits, checkTileFiles, indexBoundsUnits, readTileHeader, sameContent, sameTile, tileReport, type TileCheck, type TileReport } from '../src/io/vpcTiles';

const fixture = (name: string): File => {
  const b = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));
  return new File([new Uint8Array(b)], name.split('/').pop()!, { lastModified: 1_700_000_000_000 });
};
/** 900 points, EPSG:32613, [500000, 4100000, 198.802] to [500029, 4100029, 201.198]. */
const utm13 = (): File => fixture('terrain-access-utm.las');
const UTM13_BOX = [500000, 4100000, 198.802, 500029, 4100029, 201.198];

type Entry = readonly [id: string, href: string, properties?: Record<string, unknown>, bbox?: number[]];
const indexOf = (...entries: Entry[]): VpcIndex => parseVpc(new TextEncoder().encode(JSON.stringify({
  type: 'FeatureCollection',
  features: entries.map(([id, href, properties = {}, bbox]) => ({ type: 'Feature', id, properties, ...(bbox ? { bbox } : {}), assets: { data: { href } } })),
})));

async function report(index: VpcIndex, files: Record<string, File>, links: Record<string, File> = {}): Promise<TileReport<File>> {
  const resolved = resolveVpcAssets(index, selectionByPath(Object.entries(files).map(([path, file]) => ({ path, file }))), new Map(Object.entries(links)));
  const checks = new Map<File, TileCheck>();
  await checkTileFiles([...resolved.values()].flatMap((r) => (r.state === 'linked' ? [r.file] : [])), { onChecked: (f, c) => checks.set(f, c) });
  // Compare the pairs the report asks about, as the controller does.
  const answers = new Map<string, boolean | null>();
  const key = (a: File, b: File): string => [a, b].map((f) => [...checks.keys()].indexOf(f)).join();
  for (;;) {
    const ask: [File, File][] = [];
    const got = tileReport(index, resolved, checks, (a, b) => {
      if (!answers.has(key(a, b))) ask.push([a, b]);
      return answers.get(key(a, b)) ?? null;
    });
    if (ask.length === 0) return got;
    for (const [a, b] of ask) answers.set(key(a, b), await sameContent(a, b));
  }
}
const only = async (entry: Entry, file: File): Promise<TileReport<File>['rows'][number]> =>
  (await report(indexOf(entry), { [entry[1]]: file })).rows[0]!;

/** `UTM(17)` is EPSG:32617 with its code; `ESRI_UTM(17)` is the same system under another name and without a code. */
const GEOG = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';
const mercator = (zone: number): string => `PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",${6 * zone - 183}],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0]`;
const UTM = (zone: number): string => `PROJCS["WGS 84 / UTM zone ${zone}N",${GEOG},${mercator(zone)},UNIT["metre",1,AUTHORITY["EPSG","9001"]],AUTHORITY["EPSG","${32600 + zone}"]]`;
const ESRI_UTM = (zone: number): string => `PROJCS["WGS_1984_UTM_Zone_${zone}N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000],PARAMETER["False_Northing",0],PARAMETER["Central_Meridian",${6 * zone - 183}],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0],UNIT["Meter",1]]`;
/** A plan in US survey feet with NAVD88 heights in metres. */
const FEET = `COMPD_CS["NY and NAVD88",PROJCS["NAD83 / New York Long Island (ftUS)",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic_2SP"],UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]],AUTHORITY["EPSG","2263"]],VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]`;

/** Rows for files that differ only in the system their header names; each beside what the index states. */
async function withHeaders(...tiles: (readonly [wkt: string, properties: Record<string, unknown>])[]): Promise<TileReport<File>['rows']> {
  const read = await readTileHeader(utm13());
  if (!read.ok) throw new Error('the fixture header was not read');
  const files = tiles.map((_, i) => new File([], `f${i}.las`, { lastModified: i + 1 }));
  const idx = indexOf(...tiles.map(([, p], i): Entry => [`t${i}`, `f${i}.las`, p]));
  const checks = new Map(files.map((f, i): [File, TileCheck] => [f, { ok: true, header: { ...read.header, lastModified: i + 1, crs: crsFromWkt(tiles[i]![0]) } }]));
  return tileReport(idx, resolveVpcAssets(idx, selectionByPath(files.map((file) => ({ path: file.name, file }))), new Map()), checks).rows;
}

/** Overwrite header fields of a LAS file: byte offsets from the LAS 1.4 public header block. */
async function patched(file: File, edits: readonly (readonly [offset: number, value: number])[]): Promise<File> {
  const buf = await file.arrayBuffer();
  const view = new DataView(buf);
  for (const [offset, value] of edits) view.setFloat64(offset, value, true);
  return new File([buf], file.name, { lastModified: file.lastModified });
}
/** The same file with the class of its last point changed, so only the content tells them apart. */
async function recoded(file: File): Promise<File> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const at = view.getUint32(96, true) + 899 * view.getUint16(105, true) + (view.getUint8(104) >= 6 ? 16 : 15);
  bytes[at] = bytes[at]! ^ 1;
  return new File([bytes], file.name, { lastModified: file.lastModified });
}
const MAX_X = 179;
const MIN_X = 187;

describe('a tile whose header agrees with the index', () => {
  it('is ready, with the figures of the header', async () => {
    const row = await only(['a', 'a.las', { 'pc:count': 900, 'proj:bbox': UTM13_BOX, 'proj:epsg': 32613 }], utm13());
    expect(row.status).toBe('ready');
    expect(row.header).toMatchObject({ count: 900, compressed: false });
    expect(row.header!.min).toEqual([500000, 4100000, expect.closeTo(198.802, 6)]);
    expect(row.header!.crs?.epsg).toBe(32613);
    expect(row.notes.join(' ')).not.toMatch(/differ/);
  });

  it('is ready when the index states nothing to compare', async () => {
    expect((await only(['a', 'a.las'], utm13())).status).toBe('ready');
    expect((await only(['a', 'a.laz'], fixture('tiny.laz'))).status).toBe('ready');
    expect((await only(['a', 'a.copc.laz'], fixture('copc/terrain-access-utm.copc.laz'))).header).toMatchObject({ count: 900, compressed: true });
  });

  it('allows the bounds one storage step and no more', async () => {
    const box = (dx: number): number[] => UTM13_BOX.map((v, i) => (i === 0 ? v + dx : v));
    const at = async (dx: number) => (await only(['a', 'a.las', { 'proj:bbox': box(dx), 'proj:epsg': 32613 }], utm13())).status;
    expect(await at(0.001)).toBe('ready');
    expect(await at(0.002)).toBe('mismatch');
  });
});

describe('a tile whose header disagrees with the index', () => {
  it('reports a count that differs', async () => {
    const row = await only(['a', 'a.las', { 'pc:count': 901 }], utm13());
    expect(row.status).toBe('mismatch');
    expect(row.notes.join(' ')).toContain('901');
    expect(row.notes.join(' ')).toContain('900');
  });

  it('compares bounds only in one verified projected system', async () => {
    const far = [1, 2, 3, 4, 5, 6];
    expect((await only(['a', 'a.las', { 'proj:bbox': far, 'proj:epsg': 32613 }], utm13())).status).toBe('mismatch');
    const undeclared = await only(['a', 'a.las', { 'proj:bbox': far }], utm13());
    expect(undeclared.status).toBe('ready');
    expect(undeclared.notes.join(' ')).toMatch(/bounds .*not compared: .*not shown to use one coordinate system/i);
    const noFrame = await only(['a', 'a.las', { 'proj:bbox': far, 'proj:epsg': 32613 }], fixture('tiny.las'));
    expect(noFrame.status).toBe('ready');
    expect(noFrame.notes.join(' ')).toMatch(/names no coordinate system/i);
  });

  it('does not compare heights when the index names no vertical system', async () => {
    const box = [260000, 3290000, 900, 260038, 3290038, 901];
    const row = await only(['a', 'a.las', { 'proj:bbox': box, 'proj:epsg': 6344 }], fixture('evlr-crs-utm15.las'));
    expect(row.status).toBe('ready');
    expect(row.notes.join(' ')).toMatch(/heights .*not compared/i);
  });

  it('reports a file in another coordinate system than the index states', async () => {
    const row = await only(['a', 'a.las', { 'proj:epsg': 32612, 'proj:bbox': UTM13_BOX }], utm13());
    expect(row.status).toBe('incompatible');
    expect(row.notes.join(' ')).toContain('32612');
  });

  it('does not call a code and a definition without a code two systems', async () => {
    const wkt = 'PROJCRS["Site grid",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["x",METHOD["Transverse Mercator"]],CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1]]';
    const row = await only(['a', 'a.las', { 'proj:wkt2': wkt, 'proj:bbox': [1, 2, 3, 4] }], utm13());
    expect(row.status).toBe('ready');
    expect(row.notes.join(' ')).toMatch(/not compared/);
  });

  it('does not call two spellings of a system without a code two systems, unless degrees, units or parameters differ', async () => {
    const geog = 'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]';
    const old = `PROJCS["Site_Grid_East",${geog},PROJECTION["Transverse_Mercator"],PARAMETER["Central_Meridian",-93],PARAMETER["Scale_Factor",0.9996],UNIT["Meter",1]]`;
    const modern = 'PROJCRS["Site grid east",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",ELLIPSOID["GRS 1980",6378137,298.257222101]]],CONVERSION["x",METHOD["Transverse Mercator"],PARAMETER["Longitude of natural origin",-93]],CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1]]';
    const read = await readTileHeader(utm13());
    const statusFor = (header: string, stated: string) => {
      if (!read.ok) throw new Error('the fixture header was not read');
      const file = utm13();
      const idx = indexOf(['a', 'a.las', { 'proj:wkt2': stated }]);
      const links = resolveVpcAssets(idx, selectionByPath([{ path: 'a.las', file }]), new Map());
      return tileReport(idx, links, new Map([[file, { ok: true, header: { ...read.header, crs: crsFromWkt(header) } }]])).rows[0]!.status;
    };
    expect(statusFor(old, modern)).toBe('ready');
    expect(statusFor(old, geog)).toBe('incompatible');
    // The same names in feet are another system.
    expect(statusFor(old, old.replace('UNIT["Meter",1]', 'UNIT["Foot_US",0.3048006096012192]'))).toBe('incompatible');
    expect(statusFor(old, modern.replace('LENGTHUNIT["metre",1]', 'LENGTHUNIT["US survey foot",0.304800609601219]'))).toBe('incompatible');
    expect(statusFor(old, old.replace('Site_Grid_East', 'Site_Grid_West').replace('-93', '-99'))).toBe('incompatible');
  });

  it('says so when the header and the index are not shown to use one system, with or without bounds', async () => {
    for (const stated of [{ 'proj:epsg': 32618 }, { 'proj:wkt2': UTM(18) }]) {
      const [row] = await withHeaders([ESRI_UTM(17), stated]);
      expect(row!.status).toBe('ready');
      expect(row!.notes).toEqual([expect.stringMatching(/^Coordinate system: the index states .*(32618|zone 18N).*, the header WGS_1984_UTM_Zone_17N\. They are not shown to be one system\.$/)]);
    }
    // Nothing stated, nothing to compare.
    expect((await withHeaders([ESRI_UTM(17), {}]))[0]!.notes).toEqual([]);
    // A code that names no horizontal system is stated and not compared.
    expect((await withHeaders([UTM(17), { 'proj:epsg': 5703 }]))[0]!.notes).toEqual([expect.stringMatching(/EPSG:5703.*not shown to be one system/)]);
  });

  it('gives the unit of a difference in bounds', async () => {
    const box = (d: number, e = 0): number[] => {
      const past = [0, 0, 0, d, 0, e];
      return UTM13_BOX.map((v, i) => v + past[i]!);
    };
    const metres = (await only(['a', 'a.las', { 'proj:bbox': box(7), 'proj:epsg': 32613 }], utm13())).notes[0];
    expect(metres).toBe('Bounds: the index and the header differ by up to 7 metres in easting or northing.');
    const feet = (await withHeaders([FEET, { 'proj:wkt2': FEET, 'proj:bbox': box(7, 2) }]))[0]!.notes;
    expect(feet[0]).toBe('Bounds: the index and the header differ by up to 7 US survey ft in easting or northing.');
    expect(feet[1]).toBe('Bounds: the index and the header differ by up to 2 metres in height.');
  });

  it('reports an entry that states two systems, and compares the header with both', async () => {
    const both = { 'proj:epsg': 32618, 'proj:wkt2': UTM(17), 'proj:bbox': [1, 2, 3, 4] };
    const [one] = await withHeaders([UTM(17), both]);
    expect(one!.status).toBe('mismatch');
    expect(one!.notes[0]).toBe('Coordinate system: the index states two, EPSG:32618 and WGS 84 / UTM zone 17N (EPSG:32617). The header states WGS 84 / UTM zone 17N (EPSG:32617).');
    expect(one!.notes.join(' ')).toMatch(/bounds in the index were not compared: the index states two/i);
    expect((await withHeaders([UTM(18), both]))[0]!.status).toBe('mismatch');
    expect((await withHeaders([UTM(19), both]))[0]!.status).toBe('incompatible');
    // A header that names no system contradicts neither.
    const plain = await only(['a', 'a.las', both], fixture('tiny.las'));
    expect(plain.status).toBe('ready');
    expect(plain.notes.join(' ')).toMatch(/states two, EPSG:32618 and .*32617/);
    // A code that is not a horizontal one, beside a definition.
    expect((await withHeaders([UTM(17), { 'proj:epsg': 5703, 'proj:wkt2': UTM(17) }]))[0]!.notes).toEqual([expect.stringMatching(/^EPSG:5703 in the index was not compared/)]);
    // The code and the definition of one system agree.
    const same = (await withHeaders([UTM(17), { 'proj:epsg': 32617, 'proj:wkt2': UTM(17) }]))[0]!;
    expect([same.status, same.notes]).toEqual(['ready', []]);
  });

  it('keeps the longitude and latitude footprint out of the comparison', async () => {
    const row = await only(['a', 'a.las', { 'proj:epsg': 32613 }, [10, 10, 11, 11]], utm13());
    expect(row.status).toBe('ready');
    expect(row.tile.declared.footprint).toEqual([10, 10, 11, 11]);
  });
});

describe('tiles that do not share one coordinate system', () => {
  it('marks the ones outside the system most files share', async () => {
    const r = await report(indexOf(['other', 'o.las'], ['a', 'a.las'], ['b', 'b.laz'], ['plain', 'p.las']), {
      'o.las': fixture('storage-history-regridded.las'), 'a.las': utm13(), 'b.laz': fixture('copc/terrain-access-utm.copc.laz'), 'p.las': fixture('tiny.las'),
    });
    expect(r.rows.map((x) => x.status)).toEqual(['incompatible', 'ready', 'ready', 'ready']);
    expect(r.rows[0]!.notes.join(' ')).toMatch(/most/);
    // One group per system, and one for files that name none.
    expect(r.frames.map((f) => f.tiles)).toEqual([1, 2, 1]);
    expect(r.frames.map((f) => f.verified)).toEqual([true, true, false]);
    expect(r.rows.map((x) => x.frame)).toEqual([0, 1, 1, 2]);
  });
});

describe('a file that is not shown to share the system of the others', () => {
  it('cuts a very long name in its note', async () => {
    const long = `PROJCS["${'x'.repeat(100_000)}",${GEOG},UNIT["metre",1]]`;
    const [row] = await withHeaders([UTM(18), { 'proj:wkt2': long }]);
    expect(row!.notes[0]).toMatch(/^Coordinate system: the index states x{200}\u2026, the header /);
  });

  it('is ready with a note', async () => {
    const rows = await withHeaders([ESRI_UTM(17), {}], [UTM(18), {}], [UTM(18), {}]);
    expect(rows.map((r) => r.status)).toEqual(['ready', 'ready', 'ready']);
    expect(rows[0]!.notes).toEqual([expect.stringMatching(/^Coordinate system: this file uses WGS_1984_UTM_Zone_17N; most files that name a system use .*32618.*\. They are not shown to be one system\.$/)]);
    expect(rows[1]!.notes).toEqual([]);
  });

  it('does not call half of the files most files', async () => {
    const rows = await withHeaders([UTM(17), {}], [UTM(18), {}]);
    expect(rows.map((r) => r.status)).toEqual(['ready', 'incompatible']);
    expect(rows[1]!.notes[0]).toMatch(/other files that name a system use .*32617/);
  });
});

describe('the unit of bounds', () => {
  it('names the plan and the height unit, or says that one is not named', async () => {
    expect(boundsUnits(crsFromWkt(FEET), true)).toBe('US survey ft; height in metres');
    expect(boundsUnits(crsFromWkt(FEET), false)).toBe('US survey ft');
    expect(boundsUnits(crsFromWkt(UTM(17)), true)).toBe('metres; height unit not named');
    expect(boundsUnits(null, true)).toBe('unit not named');
    expect(boundsUnits(crsFromWkt(GEOG), false)).toBe('degrees');
    const declared = (p: Record<string, unknown>) => indexOf(['a', 'a.las', p]).tiles[0]!.declared;
    expect(indexBoundsUnits(declared({ 'proj:epsg': 32618, 'proj:bbox': [1, 2, 3, 4] }))).toBe('metres');
    expect(indexBoundsUnits(declared({ 'proj:bbox': [1, 2, 3, 4] }))).toBe('unit not named');
    expect(indexBoundsUnits(declared({ 'proj:epsg': 32618, 'proj:wkt2': FEET, 'proj:bbox': [1, 2, 3, 4] }))).toBe('the index names two units');
    expect(indexBoundsUnits(declared({ 'proj:epsg': 32618, 'proj:wkt2': UTM(17), 'proj:bbox': [1, 2, 3, 4] }))).toBe('metres');
  });
});

describe('files that cannot be used', () => {
  it.each([
    ['a file that is not LAS', new File(['not a scan'], 'a.las')],
    ['a file cut inside its header', new File([new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/tiny.las', import.meta.url)))).slice(0, 180)], 'a.las')],
    ['a damaged LAZ', fixture('las-laszip/broken_coder.laz')],
  ])('calls %s unreadable', async (_n, file) => {
    const row = await only(['a', 'a.las'], file);
    expect(row.status).toBe('unreadable');
    expect(row.header).toBeNull();
    expect(row.notes[0]!.length).toBeGreaterThan(10);
  });

  it('calls bounds that are not finite and ordered unreadable', async () => {
    for (const edits of [[[MIN_X, 600000]], [[MAX_X, Infinity]], [[MIN_X, NaN]]] as const) {
      expect((await only(['a', 'a.las'], await patched(utm13(), edits))).status).toBe('unreadable');
    }
  });

  it('explains a file the browser cannot read', async () => {
    const got = await readTileHeader(utm13(), () => Promise.reject(new DOMException('gone', 'NotReadableError')));
    expect(got).toMatchObject({ ok: false });
    expect(got.ok === false && got.detail).toMatch(/choose it again/i);
  });

  it('keeps missing, ambiguous and refused references apart', async () => {
    const r = await report(indexOf(['m', 'm.las'], ['r', '../r.las'], ['a', 'a.las']), { 'a.las': utm13() });
    expect(r.rows.map((x) => x.status)).toEqual(['missing', 'rejected', 'ready']);
    const two = selectionByPath([{ path: 'a.las', file: utm13() }, { path: './a.las', file: utm13() }]);
    const idx = indexOf(['a', 'a.las']);
    expect(tileReport(idx, resolveVpcAssets(idx, two, new Map()), new Map()).rows[0]!.status).toBe('ambiguous');
  });
});

describe('totals', () => {
  it('count each file once and keep unresolved tiles apart', async () => {
    const shared = utm13();
    const r = await report(indexOf(['a', 'a.las'], ['again', './a.las'], ['copy', 'x/copy.las'], ['tiny', 't.las'], ['m', 'm.las'], ['bad', '/x.las']),
      { 'a.las': shared, 't.las': fixture('tiny.las') }, { copy: utm13() });
    expect(r.ready).toEqual({ tiles: 4, files: 2, points: 912 });
    expect(r.unresolved).toBe(2);
    expect(r.rows.map((x) => x.sameFileAs)).toEqual([null, 'a', 'a', null, null, null]);
  });

  it('count two files with the same name, size, time, count and bounds apart when their paths differ', async () => {
    const [one, two] = [utm13(), await recoded(utm13())];
    const r = await report(indexOf(['a', 'a/tile.las'], ['again', './a/tile.las'], ['b', 'b/tile.las'], ['copy', 'c/tile.las']), { 'a/tile.las': one, 'b/tile.las': two, 'c/tile.las': utm13() });
    expect(r.ready).toEqual({ tiles: 4, files: 3, points: 2700 });
    expect(r.rows.map((x) => x.sameFileAs)).toEqual([null, 'a', null, null]);
  });

  it('compare a file linked by hand with the files that share its facts', async () => {
    const idx = indexOf(['a', 'a.las'], ['b', 'x/b.las'], ['c', 'x/c.las']);
    const r = await report(idx, { 'a.las': utm13() }, { b: await recoded(utm13()), c: await recoded(utm13()) });
    expect(r.ready).toEqual({ tiles: 3, files: 2, points: 1800 });
    expect(r.rows.map((x) => x.sameFileAs)).toEqual([null, null, 'b']);
    expect(r.rows[1]!.notes.join(' ')).not.toMatch(/may be|Every byte/);
    expect(r.rows[2]!.notes.join(' ')).toContain('Every byte of this file is the same as in the file of b.');
  });

  it('count a hand link that was not compared on its own, and say so', async () => {
    const idx = indexOf(['a', 'a.las'], ['b', 'x/b.las']);
    const [one, two] = [utm13(), utm13()];
    const checks = new Map<File, TileCheck>();
    await checkTileFiles([one, two], { onChecked: (f, c) => checks.set(f, c) });
    const r = tileReport(idx, resolveVpcAssets(idx, selectionByPath([{ path: 'a.las', file: one }]), new Map([['b', two]])), checks);
    expect(r.ready).toEqual({ tiles: 2, files: 2, points: 1800 });
    expect(r.rows[1]).toMatchObject({ status: 'ready', sameFileAs: null });
    expect(r.rows[1]!.notes.at(-1)).toMatch(/^This may be the file of a: .* was not compared\. It is counted on its own\.$/);
  });

  it('keep two paths apart when one hand link holds the content of both', async () => {
    const r = await report(indexOf(['hand', 'x/h.las'], ['a', 'a/t.las'], ['b', 'b/t.las']), { 'a/t.las': utm13(), 'b/t.las': utm13() }, { hand: utm13() });
    expect(r.rows.map((x) => x.sameFileAs)).toEqual([null, 'hand', null]);
    expect(r.ready).toEqual({ tiles: 3, files: 2, points: 1800 });
  });

  it('say nothing about tiles that are not checked yet', () => {
    const idx = indexOf(['a', 'a.las']);
    const r = tileReport(idx, resolveVpcAssets(idx, selectionByPath([{ path: 'a.las', file: utm13() }]), new Map()), new Map());
    expect(r.rows[0]!.status).toBe('pending');
    expect(r.ready).toEqual({ tiles: 0, files: 0, points: 0 });
    expect([r.pending, r.unresolved]).toEqual([1, 0]);
  });
});

describe('checkTileFiles', () => {
  const gate = () => {
    let running = 0;
    let most = 0;
    const waiting: (() => void)[] = [];
    const read = async (): Promise<TileCheck> => {
      running++;
      most = Math.max(most, running);
      await new Promise<void>((r) => waiting.push(r));
      running--;
      return { ok: false, detail: 'x' };
    };
    return { read, waiting, most: () => most };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('reads two headers at a time, each file once', async () => {
    const g = gate();
    const a = new File([], 'a');
    const files = [a, new File([], 'b'), a, new File([], 'c'), new File([], 'd'), new File([], 'e')];
    const seen: File[] = [];
    const done = checkTileFiles(files, { read: g.read, onChecked: (f) => seen.push(f) });
    for (let i = 0; i < 10; i++) {
      await tick();
      g.waiting.shift()?.();
    }
    await done;
    expect(g.most()).toBe(2);
    expect(seen.map((f) => f.name).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('keeps to two reads when a stopped check is followed by others', async () => {
    const g = gate();
    const slots = new HeaderSlots();
    const seen: string[] = [];
    const passes: Promise<void>[] = [];
    let stop = new AbortController();
    for (let i = 0; i < 4; i++) {
      stop.abort();
      stop = new AbortController();
      passes.push(checkTileFiles(['a', 'b', 'c'].map((n) => new File([], `${n}${i}`)), { read: g.read, slots, signal: stop.signal, onChecked: (f) => seen.push(f.name) }));
      await tick();
    }
    expect(g.waiting).toHaveLength(2);
    let reads = 0;
    for (let i = 0; i < 20; i++) {
      const go = g.waiting.shift();
      if (go) reads++;
      go?.();
      await tick();
    }
    await Promise.all(passes);
    expect(g.most()).toBe(2);
    // Two reads of the first pass were running when it stopped; the passes between read nothing.
    expect(reads).toBe(5);
    expect(seen.sort()).toEqual(['a3', 'b3', 'c3']);
    // The next check, after all of these ended, still has two slots.
    const last = checkTileFiles(['a', 'b', 'c', 'd'].map((n) => new File([], n)), { read: g.read, slots, onChecked: () => {} });
    const more = checkTileFiles(['e', 'f', 'g', 'h'].map((n) => new File([], n)), { read: g.read, slots, onChecked: () => {} });
    for (let i = 0; i < 20; i++) {
      await tick();
      g.waiting.shift()?.();
    }
    await Promise.all([last, more]);
    expect(g.most()).toBe(2);
  });

  it('starts no read and reports nothing after it is stopped', async () => {
    const g = gate();
    const stop = new AbortController();
    const seen: string[] = [];
    const done = checkTileFiles(['a', 'b', 'c', 'd'].map((n) => new File([], n)), { read: g.read, signal: stop.signal, onChecked: (f) => seen.push(f.name) });
    await tick();
    stop.abort();
    for (const go of g.waiting) go();
    await done;
    expect(g.waiting).toHaveLength(2);
    expect(seen).toEqual([]);
  });
});

describe('sameTile', () => {
  it('accepts a second reading of one file and refuses a changed one', async () => {
    const first = await readTileHeader(utm13());
    expect(sameTile(first, await readTileHeader(utm13()))).toBe(true);
    const other = [
      await readTileHeader(await patched(utm13(), [[MAX_X, 500040]])),
      await readTileHeader(fixture('tiny.las')),
      await readTileHeader(new File([await utm13().arrayBuffer(), 'x'], 'a.las', { lastModified: 1_700_000_000_000 })),
      await readTileHeader(new File([await utm13().arrayBuffer()], 'a.las', { lastModified: 5 })),
      { ok: false, detail: 'x' } as const,
    ];
    for (const o of other) expect(sameTile(first, o)).toBe(false);
  });
});

describe('sameContent', () => {
  const MB = 1024 ** 2;
  const filled = (size: number, at?: number): File => {
    const b = new Uint8Array(size);
    if (at !== undefined) b[at] = 1;
    return new File([b], 'a.las');
  };
  /** A file that states a size it does not hold, and serves zeros. */
  const large = (size: number, first = 0): { file: File; read: () => number } => {
    let read = 0;
    const file = new File([], 'a.las');
    Object.defineProperty(file, 'size', { value: size });
    Object.defineProperty(file, 'slice', { value: (a: number, b: number) => {
      read += b - a;
      const part = new Uint8Array(b - a);
      if (a === 0) part[0] = first;
      return new Blob([part]);
    } });
    return { file, read: () => read };
  };

  it('compares every byte, also past the first step', async () => {
    expect(await sameContent(filled(5 * MB), filled(5 * MB))).toBe(true);
    expect(await sameContent(filled(5 * MB), filled(5 * MB, 5 * MB - 1))).toBe(false);
    expect(await sameContent(filled(10), filled(11))).toBe(false);
  });

  it('does not call two files over the limit the same, and reads only their start', async () => {
    const [a, b] = [large(COMPARE_MAX_BYTES + 1), large(COMPARE_MAX_BYTES + 1)];
    expect(await sameContent(a.file, b.file)).toBeNull();
    expect([a.read(), b.read()]).toEqual([4 * MB, 4 * MB]);
    expect(await sameContent(a.file, large(COMPARE_MAX_BYTES + 1, 1).file)).toBe(false);
  });

  it('leaves the answer open when a read fails or is stopped', async () => {
    const broken = filled(10);
    Object.defineProperty(broken, 'slice', { value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) });
    expect(await sameContent(filled(10), broken)).toBeNull();
    expect(await sameContent(filled(10), filled(10), AbortSignal.abort())).toBeNull();
  });
});
