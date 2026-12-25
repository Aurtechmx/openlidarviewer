/**
 * longFileText.test.ts: text from a file is matched in time proportional to its
 * length. A long run of one character in a number, a name or an address does
 * not hold the page, and what each reader accepts is the same as for short text.
 */
import { describe, expect, it } from 'vitest';
import { readLandXml, LANDXML_NS, strictDecimal } from '../src/validation/landXmlCheckpoints';
import { factLeftOut } from '../src/validation/landXmlRecord';
import { readAsciiGrid, readAsciiGridHeader } from '../src/io/asciiGridRead';
import { loadPcd } from '../src/io/loadPcd';
import { loadXyz } from '../src/io/loadXyz';
import { runProbes } from '../src/io/probe/formatProbes';
import { readTarEntries } from '../src/io/tarRead';
import { substituteTemplateUri } from '../src/io/tiles3d/implicitTiling';
import { readVerticalUnitComment } from '../src/io/textVerticalUnit';
import { isBlockedHost, sanitizeUrlForDisplay } from '../src/io/range/RangeSource';
import { canonicalSource, shortAddress } from '../src/model/sourceCredit';
import { ownName, type SourceCrs } from '../src/convert/crsStatement';
import { provenanceRows } from '../src/export/sheetKit/reportStyle';
import { epsgFromCrsLabel } from '../src/export/crsIdentifier';
import { safeEntryName } from '../src/export/safeText';
import { profileWords } from '../src/export/localizeProfile';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { crsDisplayLabel } from '../src/render/measure/profileSheetLayout';
import { PRIVATE_TEXT } from '../src/review/analysisRecords';
import { tarOf } from './helpers/tarBuild';

const N = 100_000;
const DIGITS = '7'.repeat(N);
const SPACES = ' '.repeat(N);
/** A quadratic match of N characters takes several seconds; a linear one takes a few milliseconds. */
const LIMIT_MS = 1500;
const bytes = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;

async function quick<T>(run: () => T | Promise<T>): Promise<T> {
  const t = performance.now();
  const value = await run();
  expect(performance.now() - t).toBeLessThan(LIMIT_MS);
  return value;
}

describe('numbers in a file', () => {
  it('a LandXML coordinate with a long run of digits is refused as unreadable without a stall', async () => {
    expect(await quick(() => strictDecimal(`${DIGITS}x`))).toBeNaN();
    const xml = `<?xml version="1.0"?><LandXML xmlns="${LANDXML_NS}" version="1.2" date="2026-01-01" time="00:00:00"><Units><Metric linearUnit="meter" areaUnit="squareMeter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="milliBars"/></Units><CgPoints><CgPoint name="A">1 2 ${'7'.repeat(60_000)}x</CgPoint><CgPoint name="B">1 2 3</CgPoint></CgPoints></LandXML>`;
    const read = await quick(() => readLandXml(bytes(xml), new AbortController().signal));
    expect(read.state).toBe('ready');
    if (read.state !== 'ready') return;
    expect(read.survey.points[0]!.elevation).toBeNaN();
    expect(read.survey.points[1]!.elevation).toBe(3);
  });

  it('an ASCII grid header and row with such a value are refused', async () => {
    const head = 'ncols 2\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\n';
    const long = `${'7'.repeat(60_000)}x`;
    await quick(() => expect(readAsciiGridHeader(new Blob([`ncols ${long}\n`]))).rejects.toThrow(/not a number/));
    await quick(() => expect(readAsciiGrid({ blob: new Blob([`${head}1 ${long}\n`]) })).rejects.toThrow());
    expect([...(await readAsciiGrid({ blob: new Blob([`${head}1.5 2e1\n`]) })).heights]).toEqual([1.5, 20]);
  });

  it('a PCD token of that kind leaves its point out', async () => {
    const pcd = (rows: string[]): ArrayBuffer => bytes(`# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${rows.length}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${rows.length}\nDATA ascii\n${rows.join('\n')}\n`).buffer;
    expect((await quick(() => loadPcd(pcd(['1 2 3', `1 2 ${DIGITS}x`, '4 5 6'])))).pointCount).toBe(2);
  });

  it('the format probes read a text window with one in it', async () => {
    const xyz = (first: string) => runProbes({ bytes: bytes(`${'1 2 3\n'.repeat(10)}${first}\n${'1 2 3\n'.repeat(10)}`), complete: true, ext: 'bin' }).find((r) => r.decoderId === 'xyz')?.evidence.join();
    expect(await quick(() => xyz(`1 2 ${DIGITS}x`))).not.toMatch(/numeric columns/);
    expect(xyz('1 2 3')).toMatch(/3 numeric columns/);
  });

  it('accepts the same numbers as the pattern with one form for every number', () => {
    const REFERENCE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
    const signs = ['', '-', '+', '--'];
    const bodies = ['', '0', '12', '12.', '.5', '12.50', '.', '1.2.3', '1..2', '1_0', '\u0661', ' 1', '1 ', '1,5', 'NaN', 'Infinity', '0x1'];
    const ends = ['', 'e1', 'E-2', 'e+3', 'e', 'e1.5', 'e-', 'f', '\n'];
    let accepted = 0;
    for (const s of signs) for (const b of bodies) for (const e of ends) {
      const text = s + b + e;
      const want = REFERENCE.test(text) ? Number(text) : NaN;
      if (!Number.isNaN(want)) accepted++;
      expect(strictDecimal(text), JSON.stringify(text)).toBe(want);
    }
    expect(accepted).toBe(3 * 5 * 4);
  });
});

describe('names, addresses and comments in a file', () => {
  it('a vertical unit line', async () => {
    expect(await quick(() => readVerticalUnitComment(`# vertical-unit: a${SPACES}x`))).toBeNaN();
    expect(await quick(() => readVerticalUnitComment(`# vertical-unit:${SPACES}a\u2028x`))).toBeUndefined();
    expect(readVerticalUnitComment('#  vertical-unit:  EPSG:9001 metre  ')).toBe(1);
    expect(readVerticalUnitComment('# vertical-unit:')).toBeNaN();
    expect(readVerticalUnitComment('# units: metre')).toBeUndefined();
  });

  it('a columns line', async () => {
    const xyz = (columns: string) => loadXyz(bytes(`# columns:${columns}\n${'1 2 3\n4 5 6\n'.repeat(4)}`).buffer, 'a.xyz');
    expect((await quick(() => xyz(`${SPACES}a\u2028x`))).pointCount).toBe(8);
    expect((await xyz('  x y z')).pointCount).toBe(8);
  });

  it('a folder name in a tar archive', async () => {
    const slashes = '/'.repeat(60_000);
    const list = async (longName: string) => {
      const out: string[] = [];
      for (const e of await readTarEntries(new Blob([tarOf([{ name: 'd', type: '5', longName }, { name: 'a.las', data: bytes('x') }]) as BlobPart]))) out.push(e.name);
      return out;
    };
    await quick(() => expect(list(`a${slashes}b`)).rejects.toThrow(/unsafe name/));
    expect(await list('survey//')).toEqual(['survey', 'a.las']);
  });

  it('a subtree template address', async () => {
    const at = { level: 1, x: 2, y: 3 };
    const long = '{'.repeat(N);
    expect(await quick(() => substituteTemplateUri(`{level}/{x}/{y}${long}`, 'QUADTREE', at))).toBe(`1/2/3${long}`);
    expect(() => substituteTemplateUri('{level}/{x}/{y}/{{w}', 'QUADTREE', at)).toThrow('"{{w}"');
  });

  it('hosts and addresses', async () => {
    expect(await quick(() => isBlockedHost(`${'.'.repeat(N)}example.com`))).toBe(false);
    expect(isBlockedHost('localhost..')).toBe(true);
    expect(await quick(() => sanitizeUrlForDisplay(`no url ${'?'.repeat(N)}\n`))).toBe('no url ?…');
    expect(await quick(() => canonicalSource(`a:${'/'.repeat(N)}[`))).toBe(`a:${'/'.repeat(N)}[`);
    expect(canonicalSource('http://user:pw@[x/a.laz?sig=1')).toBe('http://[x/a.laz');
    expect(await quick(() => shortAddress(`https://a.org${'/'.repeat(N)}b`))).toBe(`a.org${'/'.repeat(N)}b`);
    expect(shortAddress('https://www.a.org/b//')).toBe('a.org/b');
  });

  it('a private address in a declared text', async () => {
    expect(await quick(() => factLeftOut('desc', 'http://'.repeat(N / 4)))).toBe(false);
    for (const t of ['see https://a.org/x?sig=1', 'http://a.org/http://u:p@b.example.org']) expect(PRIVATE_TEXT.some((p) => p.test(t))).toBe(true);
    for (const t of ['https://a.org/x', 'http://a.org me@b.example.org', 'http://a.org/" ?']) expect(PRIVATE_TEXT.some((p) => p.test(t))).toBe(false);
  });

  it('a coordinate system name', async () => {
    const crs = (name: string) => ({ source: 'wkt', name, linearUnit: 'metre' }) as unknown as SourceCrs;
    const long = `Site${SPACES}grid`;
    expect(await quick(() => ownName(crs(long)))).toBe(long);
    expect(await quick(() => ownName(crs(`epsg:${DIGITS}\nx`)))).toBe(`epsg:${DIGITS}\nx`);
    expect(ownName(crs('Site grid (EPSG:26913)'))).toBe('Site grid');
    expect(ownName(crs('EPSG:26913 grid'))).toBeNull();
    expect(await quick(() => epsgFromCrsLabel(`EPSG:26913${SPACES}x`))).toBeNull();
    expect(epsgFromCrsLabel('NAD83 / UTM zone 13N ( EPSG : 26913 ) ')).toBe(26913);
    expect(await quick(() => crsDisplayLabel(`EPSG:26913 - a${SPACES}b`))).toBe(`a${SPACES}b (EPSG:26913)`);
    expect(crsDisplayLabel(' EPSG:26913 - NAD83 / UTM zone 13N (EPSG:26913) ')).toBe('NAD83 / UTM zone 13N (EPSG:26913)');
    const words = mapSheetWords({ lang: 'es', numberStyle: 'comma' });
    expect(await quick(() => words.value(long))).toBe(long);
    expect(words.value('a  ·  b · c')).toBe('a  ·  b · c');
  });

  it('a list of names on a sheet in another language', async () => {
    const words = profileWords({ lang: 'es', numberStyle: 'comma' });
    const names = Array.from({ length: 40 }, (_, i) => `Block ${i + 1} survey 2019 (part ${i}).`).join(', ');
    expect(await quick(() => words.translate(names))).toBe(names);
    expect(words.translate('Provenance: Full static source, complete read, classification on every source')).not.toMatch(/Provenance|complete read/);
  });

  it('a provenance line of a report', async () => {
    const kit = { fonts: { sans: { widthOfTextAtSize: (s: string) => s.length } } } as unknown as Parameters<typeof provenanceRows>[2];
    const rows = (line: string) => provenanceRows([line], 5000, kit)[0]!;
    expect((await quick(() => rows(`CRS  a${' '.repeat(3000)}\nb`))).key).toEqual([]);
    expect(rows('CRS    NAD83 / UTM zone 13N')).toEqual({ key: ['CRS'], value: ['NAD83 / UTM zone 13N'] });
    expect(rows('One space only').key).toEqual([]);
  });

  it('a file name', async () => {
    expect(await quick(() => safeEntryName(`a${'. '.repeat(N / 2)}b.las`))).toMatch(/^a[. ]+\.las$/);
    expect(safeEntryName('scan.las. . ')).toBe('scan.las');
  });
});
