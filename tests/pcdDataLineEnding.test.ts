/**
 * The first payload byte of a PCD follows the whole DATA line, whatever ends
 * it: LF, CRLF, or trailing spaces before either. Every reader of the body
 * starts there, so binary and compressed points decode as stored.
 */
import { describe, expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { convertCloud } from '../src/convert/convertCloud';
import type { PointCloud } from '../src/model/PointCloud';
import { F4, F8, PCD_ENCODINGS, pcdBytes, type PcdField, type PcdOptions } from './helpers/pcdBytes';

const ROWS = [
  [1, 2, 3, 10],
  [4, 5, 6, 20],
  [7, 8, 9, 30],
];

/** Global x, y, z of point i, in f64. */
function globalOf(pc: PointCloud, i: number): number[] {
  return [0, 1, 2].map((k) => pc.origin[k] + pc.positions[i * 3 + k]);
}

const ENDINGS: readonly [string, PcdOptions][] = [
  ['LF throughout', {}],
  ['CRLF throughout', { headerEol: '\r\n', dataEol: '\r\n', bodyEol: '\r\n' }],
  ['CRLF on the DATA line only', { dataEol: '\r\n' }],
  ['CRLF before the DATA line only', { headerEol: '\r\n' }],
  ['trailing spaces and CRLF on the DATA line', { dataEol: '  \r\n' }],
  ['a trailing tab and LF on the DATA line', { dataEol: '\t\n' }],
];

const WIDTHS: readonly [string, (n: string) => PcdField][] = [['float32', F4], ['float64', F8]];

describe('every DATA line ending gives the stored points and attributes', () => {
  for (const encoding of PCD_ENCODINGS) {
    for (const [width, f] of WIDTHS) {
      for (const [label, options] of ENDINGS) {
        it(`${encoding}, ${width}, ${label}`, async () => {
          const fields = [f('x'), f('y'), f('z'), F4('intensity')];
          const pc = await loadPcd(pcdBytes(fields, ROWS, encoding, options), 'eol.pcd');
          expect(pc.pointCount).toBe(3);
          for (let i = 0; i < 3; i++) expect(globalOf(pc, i)).toEqual(ROWS[i].slice(0, 3));
          expect(Array.from(pc.intensity!)).toEqual([10, 20, 30]);
          expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
          const { file, report } = convertCloud(pc, { format: 'xyz' });
          expect(report.ok, JSON.stringify(report.log)).toBe(true);
          const rows = new TextDecoder().decode(file!.bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
          expect(rows.map((r) => r.split(' ').slice(0, 3).map(Number))).toEqual(ROWS.map((r) => r.slice(0, 3)));
        });
      }
    }
  }
});

describe('the DATA line ending is consumed once, never a payload byte', () => {
  // 0x0A and 0x0D as the first payload bytes: a reader that skips line endings
  // after the DATA line would eat them.
  const x0 = new DataView(new Uint8Array([0x0a, 0x0d, 0x0a, 0x41]).buffer).getFloat32(0, true);
  for (const encoding of ['binary', 'binary_compressed'] as const) {
    for (const dataEol of ['\n', '\r\n']) {
      it(`${encoding}, ${JSON.stringify(dataEol)}, payload starting with LF and CR bytes`, async () => {
        const rows = [[x0, 2, 3], [4, 5, 6]];
        const pc = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z')], rows, encoding, { dataEol }), 'lf.pcd');
        expect(globalOf(pc, 0)[0]).toBe(x0);
        expect(globalOf(pc, 1)).toEqual([4, 5, 6]);
      });
    }
  }
});

describe('a DATA line a reader cannot end the same way is refused', () => {
  for (const encoding of ['binary', 'binary_compressed'] as const) {
    it(`${encoding} DATA line ended by a lone CR`, async () => {
      const buf = pcdBytes([F4('x'), F4('y'), F4('z')], ROWS.map((r) => r.slice(0, 3)), encoding, { dataEol: '\r' });
      await expect(loadPcd(buf, 'cr.pcd')).rejects.toMatchObject({
        name: 'LoadError',
        category: 'malformed-file',
        message: expect.stringContaining('DATA line'),
      });
    });
  }
});

describe('positions that cannot be held are refused', () => {
  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: coordinates too far apart for the viewer are refused, not shown as infinity`, async () => {
      const buf = pcdBytes([F8('x'), F8('y'), F8('z')], [[-1e300, 2, 3], [1e300, 5, 6]], encoding);
      await expect(loadPcd(buf, 'far.pcd')).rejects.toMatchObject({
        name: 'LoadError',
        category: 'malformed-file',
        message: expect.stringContaining('not opened'),
      });
    });
  }
});
