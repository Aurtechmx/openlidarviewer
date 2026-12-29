/**
 * In a PTS or PTX file with colour, RGB 0,0,0 is the format's marker for a
 * point with no colour measurement (a point the camera did not cover). The
 * point keeps its geometry and intensity; its colour is flagged unavailable,
 * shown in the neutral no-colour grey and written as missing where the export
 * can say so. Black in other formats stays black.
 */
import { describe, expect, it } from 'vitest';
import { loadPts } from '../src/io/loadPts';
import { loadPtx } from '../src/io/loadPtx';
import { loadPly } from '../src/io/loadPly';
import { convertCloud } from '../src/convert/convertCloud';
import { toPly, toXyz } from '../src/io/exporters';
import { colorForMode } from '../src/render/colorModes';
import { ATTR_COLOUR_INVALID, type PointCloud } from '../src/model/PointCloud';
import { bytesOf, ptxBlock } from './helpers/scannerTextInputs';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** Converter XYZ data rows, sorted by x. */
function xyzRows(pc: PointCloud): string[] {
  const { file, report } = convertCloud(pc, { format: 'xyz' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return text(file!.bytes).trim().split('\n').filter((l) => !l.startsWith('#')).sort();
}

const flagged = (pc: PointCloud): number[] =>
  Array.from({ length: pc.pointCount }, (_, i) => i).filter((i) => ((pc.attributeInvalid?.[i] ?? 0) & ATTR_COLOUR_INVALID) !== 0);

describe('PTS colour 0,0,0 is no colour', () => {
  const MIXED = '3\n10 2 3 7 17 83 201\n11 2 3 8 0 0 0\n12 2 3 9 255 255 255\n';

  it('the point is kept with its geometry and intensity, its colour flagged', async () => {
    const pc = await loadPts(bytesOf(MIXED), 'scan.pts');
    expect(pc.pointCount).toBe(3);
    expect(Array.from(pc.intensity!)).toEqual([7, 8, 9]);
    expect(flagged(pc)).toEqual([1]);
    expect(pc.metadata?.loadWarnings).toContain(
      '1 point has colour 0,0,0, which PTS reserves for no colour, so its colour is marked unavailable.',
    );
    expect(xyzRows(pc)).toEqual(['10.000 2.000 3.000 17 83 201', '11.000 2.000 3.000 nan nan nan', '12.000 2.000 3.000 255 255 255']);
  });

  it('the view shows the neutral no-colour grey, not black', async () => {
    const pc = await loadPts(bytesOf(MIXED), 'scan.pts');
    const shown = Array.from(colorForMode('rgb', pc).subarray(3, 6));
    expect(shown).not.toEqual([0, 0, 0]);
    expect(shown[0]).toBe(shown[1]);
    expect(shown[1]).toBe(shown[2]);
  });

  it('exports without a null colour say how many points are affected', async () => {
    const pc = await loadPts(bytesOf(MIXED), 'scan.pts');
    expect(toPly(pc)).toContain('colour omitted: 1 point is flagged invalid by the source and PLY colour has no null value');
    const las = convertCloud(pc, { format: 'las' });
    expect(JSON.stringify(las.report.log)).toContain('The source flags colour (1 point) as invalid and LAS has no null value');
  });

  it('a file whose every colour is 0,0,0 has no colour', async () => {
    const pc = await loadPts(bytesOf('10 2 3 7 0 0 0\n11 2 3 8 0 0 0\n'), 'scan.pts');
    expect(pc.colors).toBeUndefined();
    expect(pc.attributeInvalid).toBeUndefined();
    expect(pc.metadata?.loadWarnings).toContain(
      'Every point has colour 0,0,0, which PTS reserves for no colour, so the file is read without colour.',
    );
  });

  it('a 0,0,0 record takes no part in choosing the colour scale', async () => {
    const pc = await loadPts(bytesOf('10 2 3 1 0 1\n11 2 3 0.0 0.0 0.0\n'), 'scan.pts');
    expect(xyzRows(pc)).toEqual(['10.000 2.000 3.000 1 0 1', '11.000 2.000 3.000 nan nan nan']);
  });
});

describe('PTX colour 0,0,0 is no colour', () => {
  it('a mixed file flags the 0,0,0 point and keeps the rest', async () => {
    const pc = await loadPtx(bytesOf(ptxBlock(10, '17 83 201') + ptxBlock(11, '0 0 0') + ptxBlock(12, '1 2 3')), 'scan.ptx');
    expect(pc.pointCount).toBe(3);
    expect(flagged(pc).map((i) => pc.origin[0] + pc.positions[i * 3])).toEqual([11]);
    expect(pc.metadata?.loadWarnings).toContain(
      '1 point has colour 0,0,0, which PTX reserves for no colour, so its colour is marked unavailable.',
    );
    expect(xyzRows(pc)).toEqual(['10.000 2.000 3.000 17 83 201', '11.000 2.000 3.000 nan nan nan', '12.000 2.000 3.000 1 2 3']);
  });

  it('0,0,0 next to a record without colour columns: both flagged, each counted', async () => {
    const pc = await loadPtx(bytesOf(ptxBlock(10, '17 83 201') + ptxBlock(11, '0 0 0') + ptxBlock(12)), 'scan.ptx');
    expect(flagged(pc)).toHaveLength(2);
    expect(pc.metadata?.loadWarnings).toEqual(expect.arrayContaining([
      '1 point has no colour columns or a colour that is not a number, so its colour is marked unavailable.',
      '1 point has colour 0,0,0, which PTX reserves for no colour, so its colour is marked unavailable.',
    ]));
  });

  it('a file whose every colour is 0,0,0 has no colour', async () => {
    const pc = await loadPtx(bytesOf(ptxBlock(10, '0 0 0') + ptxBlock(11, '0 0 0')), 'scan.ptx');
    expect(pc.pointCount).toBe(2);
    expect(pc.colors).toBeUndefined();
    expect(pc.attributeInvalid).toBeUndefined();
    expect(pc.metadata?.loadWarnings).toContain(
      'Every point with colour columns has colour 0,0,0, which PTX reserves for no colour, so the file is read without colour.',
    );
  });

  it('a file without colour columns is unaffected', async () => {
    const pc = await loadPtx(bytesOf(ptxBlock(10) + ptxBlock(11)), 'scan.ptx');
    expect(pc.colors).toBeUndefined();
    expect(pc.attributeInvalid).toBeUndefined();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });
});

describe('black in other formats stays black', () => {
  it('a PLY black point keeps its colour', async () => {
    const ply = 'ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\n' +
      'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n10 2 3 0 0 0\n11 2 3 17 83 201\n';
    const pc = await loadPly(new TextEncoder().encode(ply).buffer as ArrayBuffer, 'scan.ply');
    expect(pc.attributeInvalid).toBeUndefined();
    expect(Array.from(pc.colors!.subarray(0, 3))).toEqual([0, 0, 0]);
    expect(toXyz(pc)).toContain('10.000 2.000 3.000 0 0 0');
  });
});
