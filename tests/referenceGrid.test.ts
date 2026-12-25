/**
 * An elevation raster read as numbers: the metadata probe, the read of one
 * rectangle, what is refused, the memory check and cancelling. ASCII grids are
 * read by the code the worker runs, in this thread.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  bandItems, coordinateEpochOf, importReferenceGrid, probeReferenceGrid, referenceBudget, REFERENCE_BYTES_PER_CELL, windowOver, wholeWindow,
  type ReferenceGrid, type ReferenceImportOptions, type ReferenceProbe,
} from '../src/io/referenceGrid';
import { readAsciiGrid } from '../src/io/asciiGridRead';
import { asciiGrid, elevationTiff, fileOf, type ElevationTiffSpec } from './helpers/elevationTiff';
import { wktForEpsg } from '../src/io/epsgWkt';

const readAscii: ReferenceImportOptions['readAscii'] = (request, signal) => readAsciiGrid(request, signal);
const probeTiff = (s: ElevationTiffSpec): Promise<ReferenceProbe> => probeReferenceGrid([fileOf('dem.tif', elevationTiff(s))]);
const probeAscii = (text: string, prj?: string): Promise<ReferenceProbe> => probeReferenceGrid([fileOf('dem.asc', text), ...(prj ? [fileOf('dem.prj', prj)] : [])]);
const load = async (probe: Promise<ReferenceProbe>, o: ReferenceImportOptions = {}): Promise<ReferenceGrid> => importReferenceGrid(await probe, { readAscii, ...o });
/** The height and the centre of a cell counted from the south-west. */
const cell = (g: ReferenceGrid, col: number, row: number): [number, number, number] =>
  [g.originX + (col + 0.5) * g.cellSize, g.originY + (row + 0.5) * g.cellSize, g.heights[row * g.cols + col]!];

const FOUR = [[3, 4], [1, 2]];

describe('placement', () => {
  for (const [what, probe] of [['GeoTIFF', () => probeTiff({ rows: FOUR })], ['ASCII grid', () => probeAscii(asciiGrid(FOUR))]] as const) {
    it(`${what}: outer origin (10, 20), cell 2, rows [3, 4] then [1, 2]`, async () => {
      const g = await load(probe());
      expect(cell(g, 0, 0)).toEqual([11, 21, 1]);
      expect(cell(g, 1, 1)).toEqual([13, 23, 4]);
      expect([...g.heights]).toEqual([1, 2, 3, 4]);
      expect([...g.valid]).toEqual([1, 1, 1, 1]);
      expect([g.originX, g.originY, g.cellSize, g.cols, g.rows]).toEqual([10, 20, 2, 2, 2]);
    });
    it(`${what}: a part of the file moves the origin`, async () => {
      const g = await load(probe(), { window: { col: 1, row: 0, width: 1, height: 1 } });
      expect(cell(g, 0, 0)).toEqual([13, 23, 4]);
      expect(g.window).toEqual({ col: 1, row: 0, width: 1, height: 1 });
      const south = await load(probe(), { window: { col: 0, row: 1, width: 2, height: 1 } });
      expect([south.originX, south.originY, ...south.heights]).toEqual([10, 20, 1, 2]);
    });
  }

  it('moves a centre origin half a cell on both axes', async () => {
    const text = 'NCOLS 2\nNROWS 2\nXLLCENTER 11\nYLLCENTER 21\nCELLSIZE 2\nNODATA_VALUE -9999\n3 4\n1 2\n';
    const g = await load(probeAscii(text));
    expect(cell(g, 0, 0)).toEqual([11, 21, 1]);
    expect(cell(g, 1, 1)).toEqual([13, 23, 4]);
  });

  it('reads a tie point at a pixel centre', async () => {
    const keys = [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 2, 3072, 0, 1, 32610];
    const g = await load(probeTiff({ rows: FOUR, transform: [2, 0, 11, 0, -2, 23], fields: [[34735, 3, new Uint8Array(Uint16Array.from(keys).buffer), keys.length]] }));
    expect(cell(g, 0, 0)).toEqual([11, 21, 1]);
  });

  it('names the file, its digest and its size', async () => {
    const bytes = elevationTiff({ rows: FOUR });
    const g = await importReferenceGrid(await probeReferenceGrid([fileOf('dem.tif', bytes)]));
    expect(g.source).toEqual({ name: 'dem.tif', byteLength: bytes.length, lastModified: 1, prj: null, sha256: createHash('sha256').update(bytes).digest('hex') });
  });
});

describe('GeoTIFF samples', () => {
  it.each([['uint8', [[0, 255], [7, 1]], '255'], ['uint16', [[0, 65535], [7, 40000]], '65535'], ['int16', [[0, -32768], [-7, 300]], '-32768'], ['float32', [[0, -9999], [0.1, 1e-7]], '-9999']] as const)(
    '%s: NoData is a hole and zero is a height', async (type, rows, noData) => {
      const g = await load(probeTiff({ rows, type, noData }));
      expect([...g.valid]).toEqual([1, 1, 1, 0]);
      expect(g.heights[2]).toBe(0);
      expect(g.heights[3]).toBeNaN();
      const stored = type === 'float32' ? rows[1].map(Math.fround) : rows[1];
      expect([g.heights[0], g.heights[1]]).toEqual(stored);
    });

  it('compares NoData as stored, before the scale and the offset', async () => {
    const items = '<Item name="SCALE" sample="0" role="scale">0.1</Item><Item name="OFFSET" sample="0" role="offset">100</Item>';
    // Stored 0 is 100 m; stored -1000 is 0 m; stored 5 is NoData; the height 5 m is stored as -950.
    const g = await load(probeTiff({ rows: [[0, -1000], [5, -950]], type: 'int16', noData: '5', items }));
    expect([...g.valid]).toEqual([0, 1, 1, 1]);
    expect(g.heights[1]).toBeCloseTo(5, 12);
    expect(g.heights[2]).toBe(100);
    expect(g.heights[3]).toBeCloseTo(0, 12);
    expect(g.provenance).toMatchObject({ scale: 0.1, offset: 100 });
  });

  it('matches a Float32 NoData written as a rounded decimal', async () => {
    const low = -3.4028234663852886e38;
    const g = await load(probeTiff({ rows: [[low, 1]], noData: '-3.40282346638529e+38' }));
    expect([...g.valid]).toEqual([0, 1]);
  });

  it('takes a hidden cell, NaN and infinity as no height', async () => {
    const g = await load(probeTiff({ rows: [[1, NaN, Infinity], [4, 5, 6]], mask: [[1, 1, 1], [0, 1, 1]] }));
    expect([...g.valid]).toEqual([0, 1, 1, 1, 0, 0]);
  });

  it('leaves the cells of a strip the file leaves out with no height', async () => {
    const g = await load(probeTiff({ rows: [[1, 2], [3, 4], [5, 6]], rowsPerStrip: 1, absent: [1] }));
    expect([...g.valid]).toEqual([1, 1, 0, 0, 1, 1]);
    expect(g.heights[2]).toBeNaN();
    expect(g.provenance).toMatchObject({ absentCells: 2, cellsWithHeight: 4 });
  });

  it('reads the same heights whatever the strips', async () => {
    const rows = Array.from({ length: 7 }, (_, r) => Array.from({ length: 5 }, (_, c) => r * 10 + c + 0.25));
    const all = await Promise.all([1, 2, 3, 7].map((rowsPerStrip) => load(probeTiff({ rows, rowsPerStrip }), { window: { col: 1, row: 2, width: 3, height: 4 } })));
    for (const g of all) expect([...g.heights]).toEqual([51.25, 52.25, 53.25, 41.25, 42.25, 43.25, 31.25, 32.25, 33.25, 21.25, 22.25, 23.25]);
  });
});

describe('GeoTIFFs that are refused', () => {
  const mm = (tag: number, v: number) => [tag, 3, new Uint8Array(Uint16Array.of(v).buffer), 1] as const;
  const cases: Array<[string, ElevationTiffSpec, RegExp]> = [
    ['three bands', { rows: [[1, 2, 3]], type: 'uint8', over: { width: 1, spp: 3, photometric: 2 } }, /3 bands/],
    ['a palette', { rows: FOUR, type: 'uint8', over: { photometric: 3 }, fields: [[320, 3, new Uint8Array(1536), 768]] }, /palette/],
    ['inverted grey', { rows: FOUR, type: 'uint8', over: { photometric: 0 } }, /inverted grey/],
    ['JPEG', { rows: FOUR, type: 'uint8', over: { compression: 7 } }, /loss/],
    ['a reduced copy', { rows: FOUR, fields: [mm(254, 1)] }, /reduced copy/],
    ['two pages', { rows: FOUR, over: { morePages: 1 } }, /2 full images/],
    ['no placement', { rows: FOUR, transform: null }, /where its cells are/],
    ['rotation', { rows: FOUR, transform: [2, 0.1, 10, 0.1, -2, 24] }, /rotated/],
    ['rows from the south', { rows: FOUR, transform: [2, 0, 10, 0, 2, 20] }, /mirrored/],
    ['oblong cells', { rows: FOUR, transform: [2, 0, 10, 0, -3, 26] }, /Square cells/],
    ['a NoData text that is no number', { rows: FOUR, noData: 'none' }, /"none" is not a number/],
    ['64-bit samples', { rows: FOUR, over: { bits: 64 } }, /samples OLV does not read/],
    ['two scales', { rows: FOUR, items: '<Item name="SCALE" sample="0" role="scale">2</Item><Item name="SCALE" sample="0" role="scale">3</Item>' }, /two values for the scale/],
    ['a scale of zero', { rows: FOUR, items: '<Item name="SCALE" sample="0" role="scale">0</Item>' }, /scale "0" cannot be applied/],
    ['an offset that is no number', { rows: FOUR, items: '<Item name="OFFSET" sample="0" role="offset">x</Item>' }, /offset "x" cannot be applied/],
    ['a scale of another band', { rows: FOUR, items: '<Item name="SCALE" sample="1" role="scale">2</Item>' }, /not the scale of the one band/],
    ['a band unit that is no length', { rows: FOUR, items: '<Item name="UNITTYPE" sample="0" role="unittype">degree</Item>' }, /"degree" is not a length/],
    ['a band unit against the vertical system', { rows: FOUR, items: '<Item name="UNITTYPE" sample="0" role="unittype">foot</Item>' }, /in another unit/],
    ['an unknown surface policy', { rows: FOUR, items: '<Item name="SURFACE_POLICY">some</Item>' }, /surface policy "some"/],
  ];
  it.each(cases)('%s', async (_what, spec, message) => {
    await expect(probeTiff(spec)).rejects.toMatchObject({ name: 'ReferenceGridError', code: 'schema.unsupported', message: expect.stringMatching(message) });
  });

  describe('height terms of the georeferencing', () => {
    const doubles = (v: number[]) => new Uint8Array(Float64Array.from(v).buffer);
    const placed = (scale: number, offset: number, k = 0): ElevationTiffSpec => ({
      rows: FOUR, transform: null, fields: [[33550, 12, doubles([2, 2, scale]), 3], [33922, 12, doubles([0, 0, k, 10, 24, offset]), 6]],
    });
    const items = '<Item name="SCALE" sample="0" role="scale">0.25</Item><Item name="OFFSET" sample="0" role="offset">-100</Item>';
    it('are applied where the file has a vertical system', async () => {
      const want = [-99.75, -99.5, -99.25, -99];
      expect([...(await load(probeTiff(placed(0.25, -100)))).heights]).toEqual(want);
      expect([...(await load(probeTiff({ ...placed(0.25, -100), items }))).heights]).toEqual(want);
      expect([...(await load(probeTiff(placed(0.25, -99, 4)))).heights]).toEqual(want);
      expect([...(await load(probeTiff({ rows: FOUR, transform: null, fields: [[34264, 12, doubles([2, 0, 0, 10, 0, -2, 0, 24, 0, 0, 0.25, -100, 0, 0, 0, 1]), 16]] }))).heights]).toEqual(want);
    });
    it('of zero, or of one and zero, change nothing', async () => {
      for (const scale of [0, 1]) for (const vertical of [5703, null]) expect([...(await load(probeTiff({ ...placed(scale, 0), vertical }))).heights]).toEqual([1, 2, 3, 4]);
      expect((await probeTiff({ ...placed(1, 0), vertical: null, items })).scale).toBe(0.25);
      expect((await probeTiff({ ...placed(0, 0), items })).scale).toBe(0.25);
    });
    it.each([
      ['against the band metadata', { ...placed(0.5, -100), items }, /band metadata gives 0.25 and -100/],
      ['of one against the band metadata', { ...placed(1, 0), items }, /band metadata gives/],
      ['with no vertical system', { ...placed(0.25, -100), vertical: null }, /states no vertical coordinate system/],
      ['with an offset and no scale', placed(0, 5), /cannot be applied/],
      ['below zero', placed(-1, 0), /cannot be applied/],
      ['that depend on the position', { rows: FOUR, transform: null, fields: [[34264, 12, doubles([2, 0, 0, 10, 0, -2, 0, 24, 0.1, 0, 1, 0, 0, 0, 0, 1]), 16]] }, /cannot be applied/],
    ] as Array<[string, ElevationTiffSpec, RegExp]>)('%s are refused', async (_what, spec, message) => {
      await expect(probeTiff(spec)).rejects.toMatchObject({ code: 'schema.unsupported', message: expect.stringMatching(message) });
    });
  });

  it('metadata that cannot be read', () => {
    expect(() => bandItems('<GDALMetadata><Item name="SCALE"')).toThrow(/cannot be ruled out/);
    expect(bandItems('<GDALMetadata></GDALMetadata>')).toEqual({ scale: null, offset: null, unit: null, policy: null });
  });

  it('reads an item in any plain form and refuses one it would have to skip', () => {
    const scaleOf = (item: string): number | null => bandItems(`<GDALMetadata>${item}</GDALMetadata>`).scale;
    expect(scaleOf('<Item name="SCALE" sample="0" role="scale">0.1</Item >')).toBe(0.1);
    expect(scaleOf('<Item name="AREA" /><Item name="SCALE" sample="0" role="scale">0.1</Item>')).toBe(0.1);
    for (const text of ['<![CDATA[0.1]]>', '0.1<!-- metres -->']) expect(() => scaleOf(`<Item name="SCALE" sample="0" role="scale">${text}</Item>`)).toThrow(/cannot be ruled out/);
  });

  it('refuses long broken metadata without a long wait', () => {
    for (const xml of [`<GDALMetadata>${'<Item '.repeat(100_000)}</GDALMetadata>`, '<GDALMetadata '.repeat(100_000)]) {
      const start = performance.now();
      expect(() => bandItems(xml)).toThrow(/cannot be ruled out/);
      expect(performance.now() - start).toBeLessThan(3000);
    }
  });

  it('takes the band unit as the height unit only when the system states none', async () => {
    const p = await probeTiff({ rows: FOUR, vertical: null, items: '<Item name="UNITTYPE" sample="0" role="unittype">US survey foot</Item>' });
    expect(p.context.verticalUnitToMetres).toBeCloseTo(1200 / 3937, 12);
    expect((await probeTiff({ rows: FOUR, vertical: null })).context.verticalScaleKnown).toBe(false);
  });

  it('reads the epoch of the coordinates', async () => {
    expect((await probeTiff({ rows: FOUR, epoch: 2020.5 })).coordinateEpoch).toBe(2020.5);
    expect((await probeTiff({ rows: FOUR })).coordinateEpoch).toBeNull();
    expect(coordinateEpochOf('COORDINATEMETADATA[GEOGCRS["x",DYNAMIC[FRAMEEPOCH[2010]]],EPOCH[2016.47]]')).toBe(2016.47);
    expect(coordinateEpochOf('GEOGCRS["EPOCH[1]",DYNAMIC[FRAMEEPOCH[2010]]]')).toBeNull();
  });
});

describe('ASCII grids', () => {
  const bad: Array<[string, string, RegExp]> = [
    ['a repeated field', asciiGrid(FOUR).replace('nrows 2', 'ncols 2\nnrows 2'), /Line 2: ncols is given twice/],
    ['a corner with a centre', asciiGrid(FOUR).replace('yllcorner', 'yllcenter'), /mixes/],
    ['a corner on one axis', asciiGrid(FOUR).replace('yllcorner 20\n', ''), /no complete lower-left position/],
    ['no cellsize', asciiGrid(FOUR).replace('cellsize 2\n', ''), /no cellsize/],
    ['a cellsize of zero', asciiGrid(FOUR, { cellsize: 0 }), /above zero/],
    ['a fraction of a column', asciiGrid(FOUR, { ncols: '2.0' }), /whole number/],
    ['a negative row count', asciiGrid(FOUR, { nrows: -2 }), /whole number/],
    ['an unknown field', asciiGrid(FOUR).replace('cellsize 2', 'cellsize 2\nbyteorder LSBFIRST'), /"byteorder" is not a field/],
    ['a field of two values', asciiGrid(FOUR).replace('cellsize 2', 'cellsize 2 3'), /needs one value/],
    ['an infinite origin', asciiGrid(FOUR, { xllcorner: 'inf' }), /not a number/],
    ['a header with no rows', asciiGrid(FOUR).split('\n').slice(0, 6).join('\n'), /ends after its header/],
  ];
  it.each(bad)('refuses %s in the header', async (_what, text, message) => {
    await expect(probeAscii(text)).rejects.toMatchObject({ code: 'schema.unsupported', message: expect.stringMatching(message) });
  });

  const badRows: Array<[string, string, RegExp]> = [
    ['a short row', asciiGrid(FOUR).replace('1 2', '1'), /Line 8: the row has 1 values and ncols is 2/],
    ['a long row', asciiGrid(FOUR).replace('3 4', '3 4 5'), /Line 7: the row has 3 values/],
    ['a row too many', `${asciiGrid(FOUR)}5 6\n`, /Line 9 holds data after the last/],
    ['a row too few', asciiGrid(FOUR, { nrows: 3 }), /ends after 2 of its 3 rows/],
    ['an empty line between rows', asciiGrid(FOUR).replace('3 4\n', '3 4\n\n'), /Line 8 is empty/],
    ['a word', asciiGrid(FOUR).replace('1 2', '1 2x'), /Line 8: value 2 is "2x"/],
    ['a decimal comma', asciiGrid(FOUR).replace('1 2', '1,5 2'), /"1,5"/],
    ['nan without a nan NODATA_value', asciiGrid(FOUR).replace('1 2', 'nan 2'), /"nan"/],
    ['a number too large', asciiGrid(FOUR).replace('1 2', '1e999 2'), /"1e999"/],
  ];
  it.each(badRows)('refuses %s', async (_what, text, message) => {
    await expect(load(probeAscii(text))).rejects.toMatchObject({ code: 'schema.unsupported', message: expect.stringMatching(message) });
  });
  it('checks the rows outside the part that is read', async () => {
    await expect(load(probeAscii(asciiGrid(FOUR).replace('1 2', '1 x')), { window: { col: 0, row: 0, width: 1, height: 1 } })).rejects.toThrow(/"x"/);
  });

  it('reads Windows line ends, tabs, exponents, blank lines at the end and a last row with no line end', async () => {
    const text = `${asciiGrid([['3e0', '+4.'], ['.1', '-2']]).trimEnd().replace(/\n/g, '\r\n').replace('.1 -2', '\t.1\t-2 ')}`;
    expect([...(await load(probeAscii(text))).heights]).toEqual([0.1, -2, 3, 4]);
    expect([...(await load(probeAscii(`${text}\r\n\r\n`))).heights]).toEqual([0.1, -2, 3, 4]);
  });

  it('keeps a valid zero and a NODATA_value of zero or nan apart', async () => {
    expect([...(await load(probeAscii(asciiGrid([[0, -9999], ['-9999.0', 2]])))).valid]).toEqual([0, 1, 1, 0]);
    expect([...(await load(probeAscii(asciiGrid([[0, -9999]], { NODATA_value: 0 })))).valid]).toEqual([0, 1]);
    expect([...(await load(probeAscii(asciiGrid([['nan', 0]], { NODATA_value: 'nan' })))).valid]).toEqual([0, 1]);
  });

  it('takes the lowest Float32 as no height however many digits the header or the cell has', async () => {
    const low = '-3.4028234663852886e+38';
    for (const [declared, cell] of [['-3.40282e+38', low], ['-3.4028235e+38', low], [low, '-3.402823e+38'], ['-3.40282346638529e+38', '-3.40282346638529e+38']]) {
      const g = await load(probeAscii(asciiGrid([[cell!, 5]], { NODATA_value: declared! })));
      expect([[...g.heights], [...g.valid]], `${declared} ${cell}`).toEqual([[NaN, 5], [0, 1]]);
    }
    // Written from Float32 with all its digits, where the header has the decimal.
    expect([...(await load(probeAscii(asciiGrid([['-9999.900390625', -9999.5]], { NODATA_value: -9999.9 })))).valid]).toEqual([0, 1]);
    // No other value is near enough.
    expect([...(await load(probeAscii(asciiGrid([['-3.3e+38', '3.4028234663852886e+38', -9999, 0]], { NODATA_value: low })))).valid]).toEqual([1, 1, 1, 1]);
  });

  it('finds the first row of a wide grid when it starts with nan', async () => {
    for (const first of ['nan', '-nan', '  NaN', '-9.5']) {
      const row = [first, ...Array.from({ length: 8999 }, (_, i) => (1000 + i / 1000).toFixed(6))].join(' ');
      const text = `ncols 9000\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value nan\n${row}\n${row}\n`;
      expect(row.length).toBeGreaterThan(64 * 1024);
      const g = await load(probeAscii(text), { window: { col: 0, row: 1, width: 2, height: 1 } });
      expect([...g.heights]).toEqual([first === '-9.5' ? -9.5 : NaN, 1000]);
    }
  });

  it('waits for the missing-value policy when the file declares none', async () => {
    const text = asciiGrid([[3, -9999], [1, 2]]).replace('NODATA_value -9999\n', '');
    const p = await probeAscii(text);
    expect(p.missing).toEqual({ declared: false, value: null, settled: false });
    expect((await importReferenceGrid(p, { readAscii })).missing.settled).toBe(false);
    const holes = await importReferenceGrid(p, { readAscii, missingValue: -9999 });
    expect([[...holes.valid], holes.missing]).toEqual([[1, 1, 1, 0], { declared: false, value: -9999, settled: true }]);
    const heights = await importReferenceGrid(p, { readAscii, missingValue: null });
    expect([[...heights.valid], heights.missing.settled]).toEqual([[1, 1, 1, 1], true]);
  });

  it('takes its coordinate system from the .prj of the same name and never from the coordinates', async () => {
    const p = await probeAscii(asciiGrid(FOUR, { xllcorner: 500000, yllcorner: 4000000 }));
    expect(p.context.kind).toBe('unknown');
    const q = await probeAscii(asciiGrid(FOUR), wktForEpsg(32610)!);
    expect([q.context.kind, q.context.epsg, q.source.prj]).toEqual(['projected', 32610, 'dem.prj']);
    await expect(probeReferenceGrid([fileOf('dem.asc', asciiGrid(FOUR)), fileOf('other.prj', 'x')])).rejects.toMatchObject({ code: 'artifact.mismatch' });
    await expect(probeReferenceGrid([fileOf('dem.prj', 'x')])).rejects.toMatchObject({ code: 'artifact.mismatch' });
    await expect(probeReferenceGrid([fileOf('dem.asc', ''), fileOf('b.asc', '')])).rejects.toMatchObject({ code: 'artifact.mismatch' });
    await expect(probeReferenceGrid([fileOf('dem.img', '')])).rejects.toMatchObject({ code: 'schema.unsupported' });
  });

  it('reads a file longer than one piece the same as in one', async () => {
    const rows = Array.from({ length: 900 }, (_, r) => Array.from({ length: 700 }, (_, c) => `${r}.${String(c).padStart(5, '0')}`));
    const text = asciiGrid(rows).replace(/\n/g, '\r\n');
    expect(text.length).toBeGreaterThan(4 * 1024 * 1024);
    const g = await load(probeAscii(text), { window: { col: 699, row: 0, width: 1, height: 900 } });
    expect(g.heights.every((h, i) => h === Number(rows[899 - i]![699]))).toBe(true);
  });
});

describe('memory', () => {
  const w = (width: number, height: number) => ({ col: 0, row: 0, width, height });
  const p = { scratchBytes: () => 0 };
  it('allows 16 million cells, offers a part above that and refuses from 268,435,456', () => {
    expect(referenceBudget(p, w(4000, 4000)).verdict).toBe('ready');
    const over = referenceBudget(p, w(4001, 4000));
    expect(over).toMatchObject({ verdict: 'crop', reason: expect.stringContaining('16,000,000 cells') });
    expect(over.crop!.width * over.crop!.height).toBeLessThanOrEqual(16_000_000);
    expect(referenceBudget(p, over.crop!).verdict).toBe('ready');
    expect(referenceBudget(p, w(16384, 16384))).toMatchObject({ verdict: 'blocked', crop: null });
    expect(referenceBudget(p, w(16384, 16383)).verdict).toBe('crop');
  });
  it('counts what is held at the same time and the scratch against 512 MiB', () => {
    const cells = 1000 * 1000;
    const room = 512 * 1024 * 1024 - cells * REFERENCE_BYTES_PER_CELL;
    expect(referenceBudget(p, w(1000, 1000), room).verdict).toBe('ready');
    expect(referenceBudget(p, w(1000, 1000), room + 1).verdict).toBe('crop');
    expect(referenceBudget({ scratchBytes: () => 1 }, w(1000, 1000), room).verdict).toBe('crop');
    expect(referenceBudget(p, w(1000, 1000), 1e12)).toMatchObject({ verdict: 'crop', crop: null });
  });
  it('gives the bytes needed and the bytes there are with the scratch on the side of the need', () => {
    const held = 512 * 1024 * 1024 - 1000;
    expect(referenceBudget({ scratchBytes: () => 2000 }, w(10, 10), held)).toMatchObject({ requiredBytes: 100 * REFERENCE_BYTES_PER_CELL + 2000, availableBytes: 1000, verdict: 'crop' });
  });
  describe('of a tiled raster 110,000 cells wide', () => {
    const [cols, rows, tile] = [110_000, 2000, 512];
    const across = Math.ceil(cols / tile);
    const wide = (): Promise<ReferenceProbe> => {
      const blocks = Array.from({ length: across * Math.ceil(rows / tile) }, () => new Uint8Array(0));
      blocks[across + 1] = new Uint8Array(Float32Array.from({ length: tile * tile }, (_, i) => i).buffer);
      return probeTiff({ rows: [[0]], place: [600000, 4000000, 1], transform: [1, 0, 600000, 0, -1, 4002000], over: { width: cols, height: rows, block: { tile }, blocks } });
    };
    it('a small part needs little memory and is read', async () => {
      const probe = await wide();
      const part = { col: 510, row: 510, width: 256, height: 256 };
      const budget = referenceBudget(probe, part);
      expect(budget).toMatchObject({ verdict: 'ready', reason: null });
      // The samples of the part and one tile, and not a row of tiles across the raster.
      expect(budget.requiredBytes).toBeLessThan(16 * 1024 * 1024);
      const g = await importReferenceGrid(probe, { window: part });
      expect(g.provenance).toMatchObject({ cellsWithHeight: 254 * 254, absentCells: 256 * 256 - 254 * 254 });
      // The north-west cell of the stored tile is file row 512, column 512.
      expect(g.heights[(255 - 2) * 256 + 2]).toBe(0);
      expect(g.heights[(255 - 3) * 256 + 5]).toBe(tile + 3);
    });
    it('the whole is refused with figures that agree, and the part offered can be read', async () => {
      const probe = await wide();
      const budget = referenceBudget(probe, wholeWindow(probe));
      expect(budget.verdict).toBe('crop');
      expect(budget.requiredBytes).toBeGreaterThan(budget.availableBytes);
      expect(budget.availableBytes).toBe(512 * 1024 * 1024);
      expect(referenceBudget(probe, budget.crop!)).toMatchObject({ verdict: 'ready' });
      expect(budget.crop!.width * budget.crop!.height).toBeGreaterThan(8_000_000);
    });
  });
  it('refuses before a cell is read', async () => {
    const read = vi.fn();
    const probe = await probeAscii(asciiGrid(FOUR, { ncols: 5000, nrows: 5000 }));
    await expect(importReferenceGrid(probe, { readAscii: read })).rejects.toMatchObject({ code: 'budget.exceeded' });
    await expect(importReferenceGrid(probe, { readAscii: read, window: { col: 0, row: 0, width: 5001, height: 1 } })).rejects.toMatchObject({ code: 'window.invalid' });
    expect(read).not.toHaveBeenCalled();
  });
  it('finds the cells that meet a box', async () => {
    const probe = await probeAscii(asciiGrid(Array.from({ length: 5 }, () => [1, 2, 3, 4, 5])));
    expect(windowOver(probe, { minX: 12, minY: 24, maxX: 16, maxY: 26 })).toEqual({ col: 1, row: 2, width: 2, height: 1 });
    expect(windowOver(probe, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })).toEqual(wholeWindow(probe));
    expect(windowOver(probe, { minX: 20, minY: 20, maxX: 30, maxY: 30 })).toBeNull();
  });
});

describe('cancelling', () => {
  it('ends a probe and a read with the abort reason', async () => {
    const stop = new AbortController();
    const pending = probeReferenceGrid([fileOf('dem.tif', elevationTiff({ rows: FOUR }))], stop.signal);
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    for (const probe of [await probeTiff({ rows: FOUR }), await probeAscii(asciiGrid(FOUR))]) {
      const mid = new AbortController();
      const read = importReferenceGrid(probe, { signal: mid.signal, readAscii });
      mid.abort();
      await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    }
  });
  it('a file that cannot be read says so and keeps its code', async () => {
    const probe = await probeTiff({ rows: FOUR });
    vi.spyOn(probe.file, 'slice').mockImplementation(() => { throw new Error('gone'); });
    await expect(importReferenceGrid(probe)).rejects.toMatchObject({ code: 'source.changed', message: expect.stringContaining('Choose it again') });
  });
  it('an ASCII file that changed after the probe is refused', async () => {
    const probe = await probeAscii(asciiGrid(FOUR));
    const other = new Blob([asciiGrid(FOUR, { xllcorner: 11 })]);
    await expect(importReferenceGrid(probe, { readAscii: (r, s) => readAsciiGrid({ ...r, blob: other }, s) })).rejects.toMatchObject({ code: 'source.changed' });
  });
});
