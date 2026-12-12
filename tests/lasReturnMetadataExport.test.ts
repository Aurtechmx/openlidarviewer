/**
 * Return metadata through a LAS export: the header's counts by return and the
 * Global Encoding flag that declares generated return numbers. Sources are
 * built and outputs read straight from the bytes, independent of the app's
 * reader and writer.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { withNativeChannels } from '../src/convert/nativeChannels';
import { parseLasHeader } from '../src/io/lasHeader';
import { loadLas } from '../src/io/loadLas';
import { wktForEpsg } from '../src/io/epsgWkt';
import { PointCloud } from '../src/model/PointCloud';
import type { ConvertOptions } from '../src/convert/types';
import { buildReturnSource, readReturnLas, recordsWithReturn, type ReturnRead } from './helpers/returnMetadataLas';

const WKT = wktForEpsg(32613)!;
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';
const eventIds = (r: ReturnType<typeof convertCloud>): string[] => (r.report.events ?? []).map((e) => e.id);

async function full(src: Uint8Array): Promise<PointCloud> {
  return decodeFull(buf(src), 'scan.las');
}

function written(r: ReturnType<typeof convertCloud>): ReturnRead {
  expect(errorOf(r)).toBe('');
  expect(r.file).not.toBeNull();
  return readReturnLas(r.file!.bytes);
}

/** Each header count equals the records with exactly that return number. */
function expectExactBins(out: ReturnRead): void {
  if (out.version === '1.4') {
    out.extendedBins.forEach((count, k) => expect(count, `extended bin ${k + 1}`).toBe(recordsWithReturn(out, k + 1)));
    // Point formats 6 to 10 require the legacy counts to be zero (LAS 1.4 R15).
    expect(out.legacyBins).toEqual([0, 0, 0, 0, 0]);
  } else {
    out.legacyBins.forEach((count, k) => expect(count, `legacy bin ${k + 1}`).toBe(recordsWithReturn(out, k + 1)));
  }
}

describe('counts by return in the header', () => {
  for (const n of [3, 5, 6, 7]) {
    for (const format of ['las', 'las14'] as const) {
      // LAS 1.2 defines at most five returns per pulse; 6 and 7 are refused below.
      if (format === 'las' && n > 5) continue;
      it(`counts ${n} returns exactly in ${format === 'las' ? 'LAS 1.2' : 'LAS 1.4'}`, async () => {
        const r = convertCloud(await full(buildReturnSource({ returns: n, wkt: WKT })), { format });
        const out = written(r);
        expect(out.records.map((p) => p.returnNumber)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
        expectExactBins(out);
        if (format === 'las') expect(out.legacyBins[4]).toBe(n >= 5 ? 1 : 0);
        expect(eventIds(r)).not.toContain('return-clamp');
      });
    }
  }

  it('refuses 6, 7 and 8 returns in LAS 1.2 and counts them exactly in LAS 1.4', async () => {
    for (const n of [6, 7, 8]) {
      const cloud = await full(buildReturnSource({ returns: n, wkt: WKT }));
      const refused = convertCloud(cloud, { format: 'las' });
      expect(refused.file).toBeNull();
      expect(errorOf(refused)).toContain('LAS 1.2 was not written');
      expect(errorOf(refused)).toContain(`${n} points have a return number or number of returns above 5`);
      const out = written(convertCloud(cloud, { format: 'las14' }));
      expectExactBins(out);
      expect(out.extendedBins.slice(0, n)).toEqual(Array.from({ length: n }, () => 1));
    }
  });

  it('counts only the actual returns 1 to 5 when returns above 5 are allowed', async () => {
    const cloud = await full(buildReturnSource({ returns: 8, wkt: WKT }));
    const out = written(convertCloud(cloud, { format: 'las', allowLegacyReturnClamp: true }));
    expect(out.records.map((p) => p.returnNumber)).toEqual([1, 2, 3, 4, 5, 5, 5, 5]);
    expect(out.records.every((p) => p.returnCount === 5)).toBe(true);
    // Returns 6, 7 and 8 are written as 5 and counted in none of the five.
    expect(out.legacyBins).toEqual([1, 1, 1, 1, 1]);
    expect(out.text).toContain('returns above 5 are in no header count');
  });

  it('counts a raised return 0 where the record puts it, with the warning that names it', async () => {
    const cloud = await full(buildReturnSource({ returns: 3, wkt: WKT }));
    cloud.returnNumber![1] = 0;
    for (const format of ['las', 'las14'] as const) {
      const r = convertCloud(cloud, { format });
      const out = written(r);
      expect(out.records.map((p) => p.returnNumber)).toEqual([1, 1, 3]);
      expectExactBins(out);
      expect(eventIds(r)).toContain('return-zero-raised');
    }
  });
});

describe('the declaration that return numbers were generated', () => {
  const setBit = buildReturnSource({ returns: 3, wkt: WKT, synthetic: true });
  const clearBit = buildReturnSource({ returns: 3, wkt: WKT });

  it('is read from Global Encoding bit 3 of LAS 1.3 and 1.4 headers only', async () => {
    expect(parseLasHeader(buf(setBit)).syntheticReturnNumbers).toBe(true);
    expect(parseLasHeader(buf(clearBit)).syntheticReturnNumbers).toBe(false);
    const older = setBit.slice();
    older[25] = 2;
    expect(parseLasHeader(buf(older)).syntheticReturnNumbers).toBe(false);
    expect((await loadLas(buf(setBit), 'las', 's.las')).metadata?.syntheticReturnNumbers).toBe(true);
    expect((await loadLas(buf(clearBit), 'las', 'c.las')).metadata?.syntheticReturnNumbers).toBeUndefined();
    expect((await full(setBit)).metadata?.syntheticReturnNumbers).toBe(true);
  });

  it('keeps bit 3 on a LAS 1.4 round trip and leaves it clear for the clear source', async () => {
    const outSet = written(convertCloud(await full(setBit), { format: 'las14' }));
    const outClear = written(convertCloud(await full(clearBit), { format: 'las14' }));
    expect(outSet.globalEncoding).toBe(0x19);
    expect(outClear.globalEncoding).toBe(0x11);
    expect(outSet.records).toEqual(outClear.records);
  });

  it('keeps bit 3 through the loaded scan and its re-read', async () => {
    const loaded = await loadLas(buf(setBit), 'las', 's.las');
    const native = withNativeChannels(loaded, await full(setBit));
    expect(native).not.toBeNull();
    expect(written(convertCloud(native!, { format: 'las14' })).globalEncoding & 0x08).toBe(0x08);
  });

  it('says LAS 1.2 cannot keep the declaration, only for the source that made it', async () => {
    const rSet = convertCloud(await full(setBit), { format: 'las' });
    const rClear = convertCloud(await full(clearBit), { format: 'las' });
    const outSet = written(rSet);
    const outClear = written(rClear);
    expect(outSet.globalEncoding & 0x08).toBe(0);
    expect(outSet.records).toEqual(outClear.records);
    const notice = rSet.report.log.find((l) => l.message.includes('generated'));
    expect(notice?.level).toBe('warn');
    expect(notice?.message).toContain('LAS 1.2');
    expect(outSet.text).toContain('Conversion event synthetic-returns-dropped');
    expect(eventIds(rClear)).not.toContain('synthetic-returns-dropped');
  });

  it('declares the return numbers generated when the source had none and the writer fills them', async () => {
    const cloud = await full(clearBit);
    const noReturns = new PointCloud({ positions: cloud.positions, origin: cloud.origin, sourceFormat: 'ply', name: 'p.ply' });
    const opts: ConvertOptions = { format: 'las14', crsMode: 'assign', targetEpsg: 32613 };
    const out = written(convertCloud(noReturns, opts));
    expect(out.records.every((p) => p.returnNumber === 1 && p.returnCount === 1)).toBe(true);
    expect(out.globalEncoding & 0x08).toBe(0x08);
  });
});
