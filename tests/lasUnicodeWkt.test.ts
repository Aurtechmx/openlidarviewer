/**
 * lasUnicodeWkt.test.ts: OGC WKT names outside ASCII survive a LAS 1.4 read
 * and export, in a VLR and in an EVLR.
 *
 * The WKT record is NUL-terminated UTF-8. The source files are built by hand
 * (tests/helpers/rawLas.ts) and the exported record is read back with
 * TextDecoder, so neither end relies on the app's own LAS reader alone.
 */

import { describe, it, expect } from 'vitest';
import { buildLas } from './helpers/rawLas';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { planLas14Crs, writeLas14 } from '../src/convert/writeLas';
import { decodeLasText, resolveLasCrsFromRange, bufferRangeReader } from '../src/io/crs';
import type { GlobalPoints } from '../src/convert/globalPoints';

const wktNamed = (name: string, tail = ''): string =>
  `PROJCS["${name}",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],` +
  `PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],` +
  `PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-105],PARAMETER["scale_factor",0.9996],` +
  `PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]${tail},AUTHORITY["EPSG","32613"]]`;

const NAMES = ['México Norte', 'Québec Lambert conique', '北京 高斯克吕格'];
const utf8z = (s: string): Uint8Array => {
  const e = new TextEncoder().encode(s);
  const out = new Uint8Array(e.length + 1);
  out.set(e);
  return out;
};

/** The 2112 WKT record of a LAS 1.4 file, VLR or EVLR, as its raw payload bytes. */
function wktPayload(bytes: Uint8Array): { where: 'vlr' | 'evlr'; payload: Uint8Array } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const user = (at: number): string => new TextDecoder().decode(bytes.subarray(at, at + 16)).replace(/\0+$/, '');
  let p = dv.getUint16(94, true);
  for (let i = 0; i < dv.getUint32(100, true); i++) {
    const len = dv.getUint16(p + 20, true);
    if (user(p + 2) === 'LASF_Projection' && dv.getUint16(p + 18, true) === 2112) {
      return { where: 'vlr', payload: bytes.subarray(p + 54, p + 54 + len) };
    }
    p += 54 + len;
  }
  let e = Number(dv.getBigUint64(235, true));
  for (let i = 0; i < dv.getUint32(243, true); i++) {
    const len = Number(dv.getBigUint64(e + 20, true));
    if (user(e + 2) === 'LASF_Projection' && dv.getUint16(e + 18, true) === 2112) {
      return { where: 'evlr', payload: bytes.subarray(e + 60, e + 60 + len) };
    }
    e += 60 + len;
  }
  return null;
}

function expectWktRecord(bytes: Uint8Array, wkt: string, where: 'vlr' | 'evlr'): void {
  const rec = wktPayload(bytes);
  expect(rec?.where).toBe(where);
  const encoded = new TextEncoder().encode(wkt);
  // The record length is the encoded byte length plus the NUL.
  expect(rec!.payload.length).toBe(encoded.length + 1);
  expect(rec!.payload[encoded.length]).toBe(0);
  expect(new TextDecoder('utf-8', { fatal: true }).decode(rec!.payload.subarray(0, encoded.length))).toBe(wkt);
}

const sourcePoints = [{ cls: 2 }, { cls: 2 }, { cls: 6 }];

function source(wkt: string, where: 'vlr' | 'evlr'): ArrayBuffer {
  const record = { userId: 'LASF_Projection', recordId: 2112, data: utf8z(wkt) };
  const bytes = buildLas({
    version: '1.4', pdrf: 6, points: sourcePoints, globalEncoding: 0x11,
    ...(where === 'vlr' ? { vlrs: [record] } : { evlrs: [record] }),
  });
  return bytes.buffer as ArrayBuffer;
}

const asBuffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

describe('LAS 1.4 Unicode WKT read and export', () => {
  for (const name of NAMES) {
    for (const where of ['vlr', 'evlr'] as const) {
      it(`keeps "${name}" from a source ${where.toUpperCase()}`, async () => {
        const wkt = wktNamed(name);
        const src = source(wkt, where);
        const crs = await resolveLasCrsFromRange(bufferRangeReader(src), src.byteLength);
        expect(crs?.wkt).toBe(wkt);
        expect(crs?.name).toContain(name);

        const cloud = await loadLas(src, 'las', 'unicode.las');
        expect(cloud.metadata?.crs?.wkt).toBe(wkt);
        const { file } = convertCloud(cloud, { format: 'las14', crsMode: 'keep' });
        expect(file).not.toBeNull();
        // A WKT this size fits a VLR, wherever the source kept it.
        expectWktRecord(file!.bytes, wkt, 'vlr');
        const back = await loadLas(asBuffer(file!.bytes), 'las', 'back.las');
        expect(back.metadata?.crs?.name).toContain(name);
        expect(back.metadata?.crs?.wkt).toBe(wkt);
      });
    }

    it(`writes "${name}" into an EVLR when the encoded WKT exceeds a VLR`, async () => {
      const wkt = wktNamed(name, `,EXTENSION["note","${'x'.repeat(66_000)}"]`);
      const g = {
        count: 1, x: Float64Array.of(500000), y: Float64Array.of(4000000), z: Float64Array.of(1),
      } as unknown as GlobalPoints;
      const bytes = writeLas14(g, { epsg: 32613, wkt });
      expectWktRecord(bytes, wkt, 'evlr');
      const buf = asBuffer(bytes);
      const crs = await resolveLasCrsFromRange(bufferRangeReader(buf), buf.byteLength);
      expect(crs?.name).toContain(name);
      expect(crs?.wkt).toBe(wkt);
    });
  }

  it('sizes the record by encoded bytes: fewer than 65,535 characters but more bytes goes to an EVLR', () => {
    const wkt = wktNamed('北'.repeat(30_000));
    expect(wkt.length + 1).toBeLessThan(0xffff);
    expect(new TextEncoder().encode(wkt).length + 1).toBeGreaterThan(0xffff);
    const plan = planLas14Crs({ epsg: 32613, wkt });
    expect(plan.ok && plan.evlr).toBe(true);
    const g = { count: 1, x: Float64Array.of(500000), y: Float64Array.of(4000000), z: Float64Array.of(1) } as unknown as GlobalPoints;
    expectWktRecord(writeLas14(g, { epsg: 32613, wkt }), wkt, 'evlr');
  });

  it('ASCII control: an ASCII WKT is written byte for byte as before', async () => {
    const wkt = wktNamed('WGS 84 / UTM zone 13N');
    const src = source(wkt, 'vlr');
    const cloud = await loadLas(src, 'las', 'ascii.las');
    const { file } = convertCloud(cloud, { format: 'las14', crsMode: 'keep' });
    const rec = wktPayload(file!.bytes)!;
    expect(Array.from(rec.payload)).toEqual([...wkt].map((c) => c.charCodeAt(0)).concat(0));
    expect(rec.where).toBe('vlr');
  });

  it('ASCII control: a large ASCII WKT still goes to an EVLR at the same size', () => {
    const wkt = wktNamed('WGS 84 / UTM zone 13N', `,EXTENSION["note","${'x'.repeat(66_000)}"]`);
    const g = { count: 1, x: Float64Array.of(500000), y: Float64Array.of(4000000), z: Float64Array.of(1) } as unknown as GlobalPoints;
    expectWktRecord(writeLas14(g, { epsg: 32613, wkt }), wkt, 'evlr');
  });

  it('reads a payload that is not valid UTF-8 one byte per character', () => {
    // 0xE9 alone is Latin-1 "é" and not a UTF-8 sequence.
    expect(decodeLasText(Uint8Array.of(0x4d, 0xe9, 0x78, 0, 0x41))).toBe('Méx');
    expect(decodeLasText(utf8z('México'))).toBe('México');
  });
});
