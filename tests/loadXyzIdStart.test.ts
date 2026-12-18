/**
 * loadXyzIdStart.test.ts
 *
 * A first column read as a point id must start at 0 or 1. A transect of
 * x y z intensity with whole-number x stations that rise by 1 from any other
 * value stays read from columns 1 to 3.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function xyzBuffer(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

async function load(text: string) {
  const cloud = await loadXyz(xyzBuffer(text));
  const points = Array.from({ length: cloud.pointCount }, (_, i) =>
    [0, 1, 2].map((a) => Math.round((cloud.origin[a]! + cloud.positions[i * 3 + a]!) * 1000) / 1000));
  return { points, warnings: cloud.metadata?.loadWarnings ?? [] };
}

const isIdWarning = (w: string) => w.includes('read as a point id');

describe('point id column start value', () => {
  it('reads a transect with x stations 1000, 1001, 1002 from columns 1 to 3', async () => {
    const { points, warnings } = await load([
      '1000 4100000.5 12.5 120',
      '1001 4100000.5 12.75 130',
      '1002 4100000.5 13.0 140',
      '1003 4100000.5 13.25 150',
    ].join('\n'));
    expect(points).toEqual([
      [1000, 4100000.5, 12.5],
      [1001, 4100000.5, 12.75],
      [1002, 4100000.5, 13],
      [1003, 4100000.5, 13.25],
    ]);
    expect(warnings.some(isIdWarning)).toBe(false);
  });

  it('reads a count from 0 as a point id', async () => {
    const { points, warnings } = await load('0 10.5 20.5 3.5\n1 11.5 21.5 4.5\n2 12.5 22.5 5.5\n');
    expect(points).toEqual([[10.5, 20.5, 3.5], [11.5, 21.5, 4.5], [12.5, 22.5, 5.5]]);
    expect(warnings.some(isIdWarning)).toBe(true);
  });

  it('reads a count from 1 as a point id', async () => {
    const { points, warnings } = await load('1 10.5 20.5 3.5\n2 11.5 21.5 4.5\n3 12.5 22.5 5.5\n');
    expect(points).toEqual([[10.5, 20.5, 3.5], [11.5, 21.5, 4.5], [12.5, 22.5, 5.5]]);
    expect(warnings.some(isIdWarning)).toBe(true);
  });

  it('reads a count from 2 from columns 1 to 3', async () => {
    const { points, warnings } = await load('2 10.5 20.5 3.5\n3 11.5 21.5 4.5\n4 12.5 22.5 5.5\n');
    expect(points[0]).toEqual([2, 10.5, 20.5]);
    expect(warnings.some(isIdWarning)).toBe(false);
  });
});
