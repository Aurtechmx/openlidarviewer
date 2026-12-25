/**
 * loadXyzIdOrColour.test.ts
 *
 * A point list with no header whose x values are 0, 1, 2, ... and whose
 * columns 4 to 6 hold a colour on every row is x y z r g b. The first column
 * is a point id when columns 4 to 6 do not hold a colour, or when columns 5
 * to 7 hold one as well (id x y z r g b).
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

async function load(rows: string[]) {
  const u = new TextEncoder().encode(rows.join('\n'));
  const cloud = await loadXyz(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength));
  const points = Array.from({ length: cloud.pointCount }, (_, i) =>
    [0, 1, 2].map((a) => Math.round((cloud.origin[a]! + cloud.positions[i * 3 + a]!) * 1000) / 1000));
  return {
    points,
    colors: cloud.colors ? Array.from(cloud.colors) : null,
    asId: (cloud.metadata?.loadWarnings ?? []).some((w) => w.includes('was read as a point id')),
    asColour: (cloud.metadata?.loadWarnings ?? []).some((w) => w.includes('was read as x, y, z, red, green, blue')),
  };
}

const XYZ = [[0, 0, 3], [1, 2, 3.1], [2, 4, 3.2]];

describe('first column that counts up beside a colour', () => {
  it.each([[' '], ['\t'], [','], [', '], [';']])('reads x y z r g b with x stations 0, 1, 2 (separator %j)', async (s) => {
    const { points, colors, asId } = await load(['0 0 3.00 10 20 30', '1 2 3.10 40 50 60', '2 4 3.20 70 80 255'].map((r) => r.replaceAll(' ', s)));
    expect(points).toEqual(XYZ);
    expect(colors).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 255]);
    expect(asId).toBe(false);
  });

  it('reads x y z r g b with 0 to 1 colour', async () => {
    const { points, colors, asId } = await load(['0 0 3.00 0.2 0.4 1.0', '1 2 3.10 0.2 0.4 1.0', '2 4 3.20 0.2 0.4 1.0']);
    expect(points).toEqual(XYZ);
    expect(colors?.slice(0, 3)).toEqual([51, 102, 255]);
    expect(asId).toBe(false);
  });

  it('reads x y z r g b when a seventh column is not a colour value', async () => {
    const { points, colors, asId, asColour } = await load(['0 0 3.00 10 20 30 900', '1 2 3.10 10 20 30 200', '2 4 3.20 10 20 30 1200']);
    expect(asColour).toBe(true);
    expect(points).toEqual(XYZ);
    expect(colors?.slice(0, 3)).toEqual([10, 20, 30]);
    expect(asId).toBe(false);
  });

  it('reads id x y z r g b as an id when z is a whole number from 0 to 255', async () => {
    const { points, colors, asId } = await load(['1 10.5 20.5 3 255 0 10', '2 11.5 21.5 4 0 255 20', '3 12.5 22.5 5 0 0 255']);
    expect(points).toEqual([[10.5, 20.5, 3], [11.5, 21.5, 4], [12.5, 22.5, 5]]);
    expect(colors?.slice(0, 3)).toEqual([255, 0, 10]);
    expect(asId).toBe(true);
  });

  it.each([
    ['a fraction', '3.5'],
    ['a value above 255', '256'],
    ['a negative value', '-3'],
  ])('reads an id from six columns when one row holds %s in column 4', async (_, z) => {
    const { points, colors, asId } = await load(['1 10.5 20.5 3 4 5', '2 11.5 21.5 4 4 5', `3 12.5 22.5 ${z} 4 5`]);
    expect(points[2]).toEqual([12.5, 22.5, Number(z)]);
    expect(colors).toBeNull();
    expect(asId).toBe(true);
  });

  it('reads an id from six columns when a row has only four', async () => {
    const { points, asId } = await load(['1 10.5 20.5 3 4 5', '2 11.5 21.5 4', '3 12.5 22.5 5 4 5']);
    expect(points[1]).toEqual([11.5, 21.5, 4]);
    expect(asId).toBe(true);
  });
});
