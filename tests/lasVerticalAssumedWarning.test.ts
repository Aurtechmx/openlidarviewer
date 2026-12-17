/**
 * lasVerticalAssumedWarning.test.ts: a LAS export that writes a height unit
 * the source never declared says so, in the conversion log and in the file's
 * own Text Area, the way an XYZ/ASC export's `# vertical-unit:` line already
 * marks an assumed unit.
 */

import { describe, it, expect } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import type { CrsInfo } from '../src/io/crs';

function utmCloud(crs?: CrsInfo | null): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin: [500000, 4000000, 100],
    sourceFormat: 'las',
    name: 'survey.las',
    metadata: crs !== undefined ? { crs } : undefined,
  });
}

/** A CRS with a known horizontal unit and no vertical unit declared at all. */
const noVerticalUnitCrs: CrsInfo = {
  source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false,
} as unknown as CrsInfo;

/** The LASF_Spec Text Area Description (record 3) payload of a LAS 1.2/1.4 file. */
function textArea(las: Uint8Array): string | null {
  const view = new DataView(las.buffer, las.byteOffset, las.byteLength);
  const headerSize = view.getUint16(94, true);
  const n = view.getUint32(100, true);
  const str = (off: number, len: number): string => {
    let out = '';
    for (let i = 0; i < len && las[off + i] !== 0; i++) out += String.fromCharCode(las[off + i]);
    return out;
  };
  let p = headerSize;
  for (let i = 0; i < n; i++) {
    const recLen = view.getUint16(p + 20, true);
    if (str(p + 2, 16) === 'LASF_Spec' && view.getUint16(p + 18, true) === 3) return str(p + 54, recLen);
    p += 54 + recLen;
  }
  return null;
}

describe('LAS vertical unit assumed from the horizontal unit', () => {
  it.each([['las'], ['las14']] as const)('%s: Assign states the assumed unit in the log and the file text area', (format) => {
    const { file, report } = convertCloud(utmCloud(noVerticalUnitCrs), {
      format, crsMode: 'assign', targetEpsg: 32612,
    });
    expect(report.ok).toBe(true);
    expect(report.log.some((l) => /assumed from the horizontal unit/.test(l.message))).toBe(true);
    expect(textArea(file!.bytes)).toMatch(/assumed from the horizontal unit/);
  });

  it.each([['las'], ['las14']] as const)('%s: Reproject states the assumed unit in the log and the file text area', (format) => {
    const { file, report } = convertCloud(utmCloud(noVerticalUnitCrs), {
      format, crsMode: 'reproject', targetEpsg: 4326,
    });
    expect(report.ok).toBe(true);
    expect(report.log.some((l) => /assumed from the horizontal unit/.test(l.message))).toBe(true);
    expect(textArea(file!.bytes)).toMatch(/assumed from the horizontal unit/);
  });

  it('Keep mode writes no vertical unit, and no assumed-unit note', () => {
    const { file, report } = convertCloud(utmCloud(noVerticalUnitCrs), { format: 'las', crsMode: 'keep' });
    expect(report.ok).toBe(true);
    expect(report.log.some((l) => /assumed from the horizontal unit/.test(l.message))).toBe(false);
    expect(textArea(file!.bytes) ?? '').not.toMatch(/assumed from the horizontal unit/);
  });

  it('a source with a declared vertical unit writes no assumed-unit note', () => {
    const declared: CrsInfo = {
      ...noVerticalUnitCrs,
      verticalLinearUnit: 'metre', verticalUnitToMetres: 1, verticalScaleKnown: true,
    } as unknown as CrsInfo;
    const { file, report } = convertCloud(utmCloud(declared), { format: 'las', crsMode: 'assign', targetEpsg: 32612 });
    expect(report.ok).toBe(true);
    expect(report.log.some((l) => /assumed from the horizontal unit/.test(l.message))).toBe(false);
    expect(textArea(file!.bytes) ?? '').not.toMatch(/assumed from the horizontal unit/);
  });
});
