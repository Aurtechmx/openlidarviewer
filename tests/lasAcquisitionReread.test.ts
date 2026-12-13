/**
 * Acquisition fields (scan angle, scanner channel, edge of flight line, user
 * data, scan direction) through a LAS export of a loaded scan, for a source
 * without colour and a matched source with stored RGB. Sources are built and
 * outputs read straight from the bytes, independent of the app's reader and
 * writer.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { needsNativeChannels, withNativeChannels } from '../src/convert/nativeChannels';
import { loadLas } from '../src/io/loadLas';
import { wktForEpsg } from '../src/io/epsgWkt';
import type { PointCloud } from '../src/model/PointCloud';
import { buildReturnSource, readReturnLas, sourceRgb, type ReturnRead } from './helpers/returnMetadataLas';

const WKT = wktForEpsg(32613)!;
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';
const eventIds = (r: ReturnType<typeof convertCloud>): string[] => (r.report.events ?? []).map((e) => e.id);
const INSTRUMENT = { scanAngle: [1000, -2000, 3000], channel: [1, 2, 3], edge: [1, 0, 1] };

async function full(src: Uint8Array): Promise<PointCloud> {
  return decodeFull(buf(src), 'scan.las');
}

function written(r: ReturnType<typeof convertCloud>): ReturnRead {
  expect(errorOf(r)).toBe('');
  expect(r.file).not.toBeNull();
  return readReturnLas(r.file!.bytes);
}

describe('acquisition fields of a source without colour', () => {
  const sources = [
    { name: 'format 6 without RGB', pdrf: 6 as const },
    { name: 'format 7 with RGB', pdrf: 7 as const },
  ];

  for (const s of sources) {
    it(`keeps all five fields of the ${s.name} source in LAS 1.4 through the loaded scan`, async () => {
      const src = buildReturnSource({ returns: 3, wkt: WKT, pdrf: s.pdrf, instrument: INSTRUMENT });
      const loaded = await loadLas(buf(src), 'las', 'scan.las');
      // The display load does not decode these fields, so the export reads them again.
      expect(loaded.scanAngle).toBeUndefined();
      expect(needsNativeChannels(loaded, 'las14')).toBe(true);
      expect(needsNativeChannels(loaded, 'las')).toBe(true);
      expect(needsNativeChannels(loaded, 'xyz')).toBe(false);
      const native = withNativeChannels(loaded, await full(src));
      expect(native).not.toBeNull();
      const out = written(convertCloud(native!, { format: 'las14' }));
      expect(out.pdrf).toBe(s.pdrf);
      expect(out.records.map((p) => p.scanAngle)).toEqual([1000, -2000, 3000]);
      expect(out.records.map((p) => p.channel)).toEqual([1, 2, 3]);
      expect(out.records.map((p) => p.edge)).toEqual([1, 0, 1]);
      expect(out.records.map((p) => p.userData)).toEqual([10, 11, 12]);
      expect(out.records.map((p) => p.scanDirection)).toEqual([0, 1, 0]);
    });
  }

  it('runs the LAS 1.2 guards on the values read again', async () => {
    const src = buildReturnSource({ returns: 3, wkt: WKT, instrument: INSTRUMENT });
    const loaded = await loadLas(buf(src), 'las', 'scan.las');
    const native = withNativeChannels(loaded, await full(src))!;
    const refused = convertCloud(native, { format: 'las' });
    expect(refused.file).toBeNull();
    expect(errorOf(refused)).toContain('scanner channel');
    const out = written(convertCloud(native, { format: 'las', allowLegacyAcquisitionLoss: true }));
    expect(out.records.map((p) => p.scanAngle)).toEqual([6, -12, 18]);
    expect(out.records.map((p) => p.userData)).toEqual([10, 11, 12]);
    expect(out.records.map((p) => p.edge)).toEqual([1, 0, 1]);
    expect(out.records.map((p) => p.scanDirection)).toEqual([0, 1, 0]);
  });

  it('keeps live class edits beside the fields read again', async () => {
    const src = buildReturnSource({ returns: 3, wkt: WKT, instrument: INSTRUMENT });
    const loaded = await loadLas(buf(src), 'las', 'scan.las');
    loaded.classification![1] = 6;
    const native = withNativeChannels(loaded, await full(src))!;
    const out = written(convertCloud(native, { format: 'las14' }));
    expect(out.records.map((p) => p.userData)).toEqual([10, 11, 12]);
    expect(native.classification![1]).toBe(6);
  });

  it('names the fields written as 0 when the points do not hold them, in the notice and the file', async () => {
    const src = buildReturnSource({ returns: 3, wkt: WKT, instrument: INSTRUMENT });
    const loaded = await loadLas(buf(src), 'las', 'scan.las');
    const r = convertCloud(loaded, { format: 'las14' });
    const out = written(r);
    expect(out.records.map((p) => p.userData)).toEqual([0, 0, 0]);
    const notice = r.report.log.find((l) => l.message.includes('written as 0'));
    expect(notice?.level).toBe('warn');
    expect(notice?.message).toContain('Scan angle, user data, scanner channel, scan direction and edge of flight line are written as 0');
    expect(out.text).toContain('Conversion event acquisition-not-read: Scan angle, user data, scanner channel, scan direction and edge of flight line are written as 0');
    // LAS 1.2 has no scanner channel field, so it is not named there.
    const legacy = convertCloud(loaded, { format: 'las' });
    expect(legacy.report.log.some((l) => l.message.startsWith('Scan angle, user data, scan direction and edge of flight line are written as 0'))).toBe(true);
    // Nothing is named once the fields are held.
    const native = withNativeChannels(loaded, await full(src))!;
    expect(eventIds(convertCloud(native, { format: 'las14' }))).not.toContain('acquisition-not-read');
  });

  it('names the fields in the reduced copy row once a re-read gave nothing', async () => {
    const { spectralLosses, spectralLossSentence } = await import('../src/convert/spectralLoss');
    const { acquisitionMissing } = await import('../src/convert/acquisitionFields');
    const loaded = await loadLas(buf(buildReturnSource({ returns: 3, wkt: WKT, instrument: INSTRUMENT })), 'las', 'scan.las');
    expect(spectralLossSentence(spectralLosses(loaded.metadata?.spectral, {}, 'las14', acquisitionMissing(loaded, 'las14'))))
      .toBe('Scan angle, user data, scanner channel, scan direction and edge of flight line are written as 0.');
    expect(acquisitionMissing(loaded, 'xyz')).toEqual([]);
  });

  it('keeps the stored RGB of the format 7 source with the fields', async () => {
    const src = buildReturnSource({ returns: 3, wkt: WKT, pdrf: 7, instrument: INSTRUMENT });
    const native = withNativeChannels(await loadLas(buf(src), 'las', 'scan.las'), await full(src))!;
    const r = convertCloud(native, { format: 'las14' });
    const bytes = r.file!.bytes;
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    const at = dv.getUint32(96, true);
    for (let i = 0; i < 3; i++) {
      expect([0, 1, 2].map((c) => dv.getUint16(at + i * 36 + 30 + c * 2, true))).toEqual(sourceRgb(i));
    }
  });
});
