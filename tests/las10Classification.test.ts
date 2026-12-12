/**
 * las10Classification.test.ts: the classification byte of a LAS 1.0 record is
 * the class code itself.
 *
 * LAS 1.0 defines the byte as one unsigned class value. LAS 1.1 split it into
 * a 5-bit class with Synthetic, Key-Point and Withheld in bits 5 to 7. The
 * same record bytes therefore read differently by version: the 1.0 file keeps
 * six class codes and no flags, the 1.1 and 1.2 controls keep their split.
 */

import { describe, it, expect } from 'vitest';
import { buildLas, readLas } from './helpers/rawLas';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { classificationMaskFor } from '../src/io/lasDecodeShared';
import type { PointCloud } from '../src/model/PointCloud';

/** Six class bytes, four of which have bits 5 to 7 set. */
const BYTES = [2, 6, 130, 200, 66, 41];
const WITHHELD = 0x4;

/** 24 points: each byte four times. */
const points = Array.from({ length: 24 }, (_, i) => ({ cls: 0, classByte: BYTES[i % BYTES.length] }));

async function decode(version: '1.0' | '1.1' | '1.2'): Promise<PointCloud> {
  const bytes = buildLas({ version, pdrf: 0, points });
  return loadLas(bytes.buffer as ArrayBuffer, 'las', `classes-${version}.las`, 1, undefined, true);
}

const withheld = (flags: Uint8Array | undefined): number => (flags ? flags.filter((f) => (f & WITHHELD) !== 0).length : 0);

describe('LAS 1.0 classification byte', () => {
  it('keeps the whole byte as the class and derives no flags', async () => {
    const cloud = await decode('1.0');
    expect(Array.from(cloud.classification!)).toEqual(points.map((p) => p.classByte));
    expect(new Set(cloud.classification).size).toBe(6);
    expect(withheld(cloud.classificationFlags)).toBe(0);
    expect(cloud.classificationFlags!.every((f) => f === 0)).toBe(true);
  });

  for (const version of ['1.1', '1.2'] as const) {
    it(`LAS ${version} control: the same bytes split into a 5-bit class and flags`, async () => {
      const cloud = await decode(version);
      expect(Array.from(cloud.classification!)).toEqual(points.map((p) => p.classByte & 0x1f));
      // Bytes 130 and 200 have bit 7 (Withheld) set: 8 of the 24 points.
      expect(withheld(cloud.classificationFlags)).toBe(8);
    });
  }

  it('the class mask follows the version for legacy formats only', () => {
    expect(classificationMaskFor(0, 0)).toBe(0xff);
    expect(classificationMaskFor(1, 0)).toBe(0xff);
    expect(classificationMaskFor(0, 1)).toBe(0x1f);
    expect(classificationMaskFor(3, 2)).toBe(0x1f);
    expect(classificationMaskFor(0)).toBe(0x1f);
    expect(classificationMaskFor(6, 4)).toBe(0xff);
  });

  it('LAS 1.4 export writes the six codes unchanged with no withheld flag', async () => {
    const cloud = await decode('1.0');
    const { file } = convertCloud(cloud, { format: 'las14', crsMode: 'keep' });
    expect(file).not.toBeNull();
    const back = readLas(file!.bytes);
    expect(back.cls).toEqual(points.map((p) => p.classByte));
    expect(back.flags.every((f) => (f & WITHHELD) === 0)).toBe(true);
  });

  it('LAS 1.2 export refuses classes above 31 rather than masking them', async () => {
    const cloud = await decode('1.0');
    const refused = convertCloud(cloud, { format: 'las', crsMode: 'keep' });
    expect(refused.file).toBeNull();
    const allowed = convertCloud(cloud, {
      format: 'las', crsMode: 'keep',
      allowLegacyClassWrap: true, allowLegacyClassReinterpretation: true,
      allowLegacyReturnClamp: true, allowLegacyAcquisitionLoss: true,
    });
    expect(allowed.file).not.toBeNull();
    expect(allowed.report.events?.some((e) => e.id === 'class-wrap')).toBe(true);
  });
});
