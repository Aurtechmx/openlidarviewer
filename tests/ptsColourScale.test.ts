/**
 * PTS colour scale is decided by how the values are written, not only by
 * their maximum: whole numbers are 0-255 bytes, values with a decimal point
 * or an exponent at or below 1 are 0-1 colour. Where the file could mean
 * either, the load says which reading was used.
 */

import { describe, expect, it } from 'vitest';
import { loadPts } from '../src/io/loadPts';
import { convertCloud } from '../src/convert/convertCloud';
import type { PointCloud } from '../src/model/PointCloud';
import { PTS_INPUTS, bytesOf } from './helpers/scannerTextInputs';

const load = (text: string): Promise<PointCloud> => loadPts(bytesOf(text), 'scan.pts');

/** Data rows of the Export panel XYZ. */
function rowsOf(pc: PointCloud): string[] {
  const { file } = convertCloud(pc, { format: 'xyz' });
  return new TextDecoder().decode(file!.bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
}

const BYTE_ROWS = ['10.000 2.000 3.000 1 0 1', '11.000 2.000 3.000 0 1 0'];
const BYTE_WARNING =
  'Every colour value is a whole number no higher than 1, so colour was read as 0 to 255, not as 0 to 1.';

describe('PTS whole-number colour is read as 0-255', () => {
  for (const [dark, reference] of [['pts-dark', 'pts-byte-reference'], ['pts-dark-seven', 'pts-byte-reference-seven']]) {
    it(`${dark}: the same rows alone and next to a brighter point`, async () => {
      const alone = rowsOf(await load(PTS_INPUTS[dark]!));
      const withRef = rowsOf(await load(PTS_INPUTS[reference]!));
      expect(alone).toEqual(BYTE_ROWS);
      expect(withRef.slice(0, 2)).toEqual(BYTE_ROWS);
      expect(withRef[2]).toBe('12.000 2.000 3.000 2 5 4');
    });

    it(`${dark}: the load says how the 0 and 1 values were read`, async () => {
      expect((await load(PTS_INPUTS[dark]!)).metadata?.loadWarnings).toContain(BYTE_WARNING);
      expect((await load(PTS_INPUTS[reference]!)).metadata?.loadWarnings ?? []).not.toContain(BYTE_WARNING);
    });
  }
});

describe('PTS fractional colour is read as 0-1', () => {
  it('a fractional control scales to 0-255 with no warning', async () => {
    const pc = await load('2\n10 2 3 0.2 0.4 1\n11 2 3 0 0.5 0\n');
    expect(rowsOf(pc)).toEqual(['10.000 2.000 3.000 51 102 255', '11.000 2.000 3.000 0 128 0']);
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });

  it('the seven-column layout reads the same', async () => {
    const pc = await load('2\n10 2 3 30 0.2 0.4 1\n11 2 3 30 0 0.5 0\n');
    expect(rowsOf(pc)).toEqual(['10.000 2.000 3.000 51 102 255', '11.000 2.000 3.000 0 128 0']);
  });

  it('a decimal point or an exponent marks a value as 0-1', async () => {
    expect(rowsOf(await load('10 2 3 1.0 0 1\n'))).toEqual(['10.000 2.000 3.000 255 0 255']);
    expect(rowsOf(await load('10 2 3 1e0 0 0\n'))).toEqual(['10.000 2.000 3.000 255 0 0']);
  });

  it('whole-number records next to fractional ones are read as 0-1, with a warning', async () => {
    const pc = await load('10 2 3 0.2 0.4 1\n11 2 3 1 1 1\n12 2 3 0 0 0\n');
    // 0 0 0 is the format's no-colour marker, so it is not counted here.
    expect(rowsOf(pc)).toEqual(['10.000 2.000 3.000 51 102 255', '11.000 2.000 3.000 255 255 255', '12.000 2.000 3.000 nan nan nan']);
    expect(pc.metadata?.loadWarnings).toContain(
      '1 point has whole-number colour values no higher than 1 in a file whose other colour values are fractional, so it was read as 0 to 1 like the rest.',
    );
  });

  it('values above 1 are 0-255 whatever their form', async () => {
    const pc = await load('10 2 3 12.6 0 255\n');
    expect(rowsOf(pc)).toEqual(['10.000 2.000 3.000 13 0 255']);
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });
});
