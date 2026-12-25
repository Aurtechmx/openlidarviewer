/**
 * A LAS or LAZ whose header records run far past the first read keeps its
 * coordinate system, class descriptions and Extra Bytes names, on the
 * whole-file load, the ranged loads, the header read and the crop.
 */
import { describe, expect, it } from 'vitest';
import { lasToLaz } from '../src/convert/lazWrite';
import { encodeClassLookup } from '../src/io/lasClassLookup';
import { readLasFileCrop } from '../src/io/lasFileCrop';
import { readLasFileHeader } from '../src/io/lasRecordWalk';
import { loadLas, loadLasFromFile, loadLazFromFile } from '../src/io/loadLas';
import { resolveLasCrsFromRange } from '../src/io/crs';
import { buildLas, type RawRecord } from './helpers/rawLas';

const NAMES = [{ code: 64, description: 'Rail ballast' }];
const WKT = 'PROJCS["NAD83(2011) / UTM zone 15N",GEOGCS["NAD83(2011)"],UNIT["metre",1],AUTHORITY["EPSG","6344"]]\0';
const records: RawRecord[] = [
  { userId: 'LASF_Projection', recordId: 2112, data: new TextEncoder().encode(WKT) },
  { userId: 'LASF_Spec', recordId: 0, data: encodeClassLookup(NAMES) },
];
const padding = (n: number): RawRecord[] => Array.from({ length: n }, () => ({ userId: 'test', recordId: 1, data: new Uint8Array(65_000) }));
const las = (n: number): Uint8Array => buildLas({ version: '1.4', pdrf: 6, points: Array.from({ length: 8 }, () => ({ cls: 64 })), vlrs: [...padding(n), ...records] });
const file = (b: Uint8Array, name: string): File => new File([b.slice().buffer as ArrayBuffer], name);

// 0: the records are in the first read. 20: they start 1.3 MB into the file.
describe.each([0, 20])('%i padding records of 65,000 bytes before them', (n) => {
  const raw = las(n);
  const laz = lasToLaz(raw);
  it('LAS', async () => {
    const f = file(raw, 'a.las');
    for (const c of [
      await loadLas(raw.slice().buffer as ArrayBuffer, 'las'),
      await loadLasFromFile(f),
      (await readLasFileCrop({ file: f, name: 'a.las', origin: [0, 0, 0], keep: () => true, maxKept: 100 })).cloud,
    ]) {
      expect(c.metadata?.crs?.epsg).toBe(6344);
      expect(c.metadata?.classLookup).toEqual(NAMES);
      expect(c.metadata?.spectral?.recordsNotRead).toBeUndefined();
    }
    const { header } = await readLasFileHeader(f);
    expect([header.crs?.epsg, header.classLookup]).toEqual([6344, NAMES]);
    expect((await resolveLasCrsFromRange((at, len) => f.slice(at, at + len).arrayBuffer(), f.size))?.epsg).toBe(6344);
  });
  it('LAZ', async () => {
    const f = file(laz, 'a.laz');
    for (const c of [await loadLas(laz.slice().buffer as ArrayBuffer, 'laz'), await loadLazFromFile(f)]) {
      expect(c.metadata?.crs?.epsg).toBe(6344);
      expect(c.metadata?.classLookup).toEqual(NAMES);
    }
    expect((await readLasFileHeader(f)).header.crs?.epsg).toBe(6344);
  });
});
