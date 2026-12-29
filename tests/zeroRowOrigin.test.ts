/**
 * zeroRowOrigin.test.ts: a point list with rows 0 0 0 beside points at
 * projected coordinates.
 *
 * The readers that take their origin from the points floor the lowest
 * coordinate of each axis. A row 0 0 0 would make that zero, where the Float32
 * step is 0.03 m at a UTM easting and 0.5 m at a northing. The origin then
 * comes from the other points, and the row keeps its coordinates.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { sanitizeAndRecenter } from '../src/io/sanitizeCloud';
import { toXyz } from '../src/io/exporters';
import { buildE57 } from './helpers/e57Writer';
import { gltfFile, globalPoints, objBytes, pcdBytes, plyBinaryBytes, type Pt } from './helpers/meshFileBytes';

const ZERO: Pt = [0, 0, 0];
/** A 10 by 6 grid in UTM zone 12, in whole millimetres. */
const SITE: Pt[] = Array.from({ length: 60 }, (_, i) => [
  Number((457632.986 + (i % 10) * 1.013).toFixed(3)), Number((4483374.791 + Math.floor(i / 10) * 1.017).toFixed(3)), Number((1500.25 + i * 0.011).toFixed(3)),
]);
const SITE_ORIGIN = [457632, 4483374, 1500];
/** Beside a row 0 0 0: Float32 holds an elevation of 1500 about zero to 0.1 mm, so that axis keeps zero. */
const WITH_ZERO_ORIGIN = [457632, 4483374, 0];

const text = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
const rows = (points: readonly Pt[], sep: string): string => points.map((p) => p.map((v) => v.toFixed(3)).join(sep)).join('\n') + '\n';
const axis = (points: readonly Pt[], a: number) => ({ name: `cartesian${'XYZ'[a]}`, type: 'float' as const, values: points.map((p) => p[a]!) });

/** The formats whose reader takes the origin from the points. */
const FILES: readonly (readonly [name: string, file: string, bytes: (points: readonly Pt[]) => ArrayBuffer])[] = [
  ['XYZ', 'a.xyz', (p) => text(rows(p, ' '))],
  ['CSV', 'a.csv', (p) => text(`x,y,z\n${rows(p, ',')}`)],
  ['PTS', 'a.pts', (p) => text(`${p.length}\n${rows(p, ' ')}`)],
  ['ASCII PCD', 'a.pcd', (p) => text(`# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${p.length}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${p.length}\nDATA ascii\n${rows(p, ' ')}`)],
  ['binary PCD', 'a.pcd', (p) => pcdBytes(p, [8, 8, 8], 'binary')],
  ['ASCII PLY', 'a.ply', (p) => text(`ply\nformat ascii 1.0\nelement vertex ${p.length}\nproperty double x\nproperty double y\nproperty double z\nend_header\n${rows(p, ' ')}`)],
  ['binary PLY', 'a.ply', (p) => plyBinaryBytes(p, ['double', 'double', 'double'], true)],
  ['OBJ', 'a.obj', (p) => objBytes(p)],
  ['E57', 'a.e57', (p) => buildE57({ scans: [{ name: 's', fields: [axis(p, 0), axis(p, 1), axis(p, 2)] }] }) as unknown as ArrayBuffer],
];

/** The x y z of the rows of an XYZ export, as written. */
const written = (xyz: string): string[] => xyz.split('\n').filter((l) => l !== '' && !l.startsWith('#')).map((l) => l.split(/\s+/).slice(0, 3).join(' '));

describe.each(FILES)('%s with a row 0 0 0', (_format, file, bytes) => {
  it.each([
    ['first', [ZERO, ...SITE]],
    ['last', [...SITE, ZERO]],
  ] as const)('keeps the coordinates of every point, the row being the %s', async (_place, points) => {
    const cloud = await decodeFull(bytes(points), file);
    expect(written(toXyz(cloud))).toEqual(points.map((p) => p.map((v) => v.toFixed(3)).join(' ')));
    globalPoints(cloud).forEach((p, i) => p.forEach((v, a) => expect(Math.abs(v - points[i]![a]!), `point ${i} axis ${a}`).toBeLessThan(0.0001)));
    expect(cloud.origin).toEqual(WITH_ZERO_ORIGIN);
  });

  it('has the origin of the points alone when there is none', async () => {
    expect((await decodeFull(bytes(SITE), file)).origin).toEqual(SITE_ORIGIN);
  });
});

describe('the point converter', () => {
  it.each(['xyz', 'las'] as const)('writes a point list with a row 0 0 0 as %s with every other point in its place', async (format) => {
    const cloud = await decodeFull(text(rows([...SITE, ZERO], ' ')), 'a.xyz');
    const { file } = convertCloud(cloud, { format, crsMode: 'assign', targetEpsg: 32612 });
    const got = globalPoints(await decodeFull(Uint8Array.from(file!.bytes).buffer, file!.filename));
    expect(got).toHaveLength(SITE.length + 1);
    // The integer grid of a LAS from 0 to 4,483,380 has a step of 2.2 mm.
    [...SITE, ZERO].forEach((p, i) => p.forEach((v, a) => expect(Math.abs(got[i]![a]! - v), `point ${i} axis ${a}`).toBeLessThan(format === 'las' ? 0.0012 : 0.0001)));
  });
});

describe('a glTF with one vertex left at the origin of the scene', () => {
  it('keeps the place of the nodes at projected coordinates', async () => {
    const nodes = [{ mesh: 0 }, ...SITE.slice(0, 5).map((p) => ({ mesh: 0, translation: [...p] }))];
    const cloud = await decodeFull(gltfFile({ positions: [0, 0, 0], mode: 0, nodes, scenes: [{ nodes: nodes.map((_, i) => i) }] }, 'glb'), 'a.glb');
    globalPoints(cloud).forEach((p, i) => p.forEach((v, a) => expect(Math.abs(v - (i === 0 ? 0 : SITE[i - 1]![a]!)), `point ${i} axis ${a}`).toBeLessThan(0.0001)));
    expect(cloud.origin).toEqual(WITH_ZERO_ORIGIN);
  });
});

describe('sanitizeAndRecenter: the origin of an axis whose lowest coordinate is zero', () => {
  const originOf = (points: readonly Pt[]) => sanitizeAndRecenter(Float64Array.from(points.flat()), {}).origin;

  it('does not depend on where the rows 0 0 0 stand or on how many there are', () => {
    const many = Array.from({ length: 500 }, () => ZERO);
    for (const points of [[ZERO, ...SITE], [...SITE.slice(0, 30), ZERO, ...SITE.slice(30)], [...SITE, ...many], [...many, ...[...SITE].reverse()]]) {
      expect(originOf(points)).toEqual(WITH_ZERO_ORIGIN);
    }
  });

  it('is the lowest of the points far out when a few others lie near zero', () => {
    expect(originOf([ZERO, [1, 1, 1], [2.5, 0, 3], ...SITE])).toEqual(WITH_ZERO_ORIGIN);
  });

  it('stays zero, with the same positions, for points near zero', () => {
    const near: Pt[] = [ZERO, [0.125, 3.3, 9.7], [16383.9, 12.34, 16383.9], [812.5, 16383.9, 0]];
    const { origin, positions } = sanitizeAndRecenter(Float64Array.from(near.flat()), {});
    expect(origin).toEqual([0, 0, 0]);
    expect(positions).toEqual(Float32Array.from(near.flat()));
  });

  it('stays zero when as many points lie near zero as far out', () => {
    const near: Pt[] = SITE.map((_, i) => [i * 0.7, i * 0.3, 12]);
    expect(originOf([ZERO, ...near, ...SITE])).toEqual([0, 0, 0]);
    // A wall at x = 0 with one point far out keeps its x.
    expect(originOf([...SITE.map((p) => [0, p[1], p[2]] as Pt), [90_000, 4483380, 1500]])).toEqual([0, 4483374, 1500]);
  });

  it('holds a zero as zero beside eastings with the zone number in front', () => {
    const zone = SITE.map((p) => [32_000_000 + p[0] + 1, p[1], p[2]] as Pt);
    const cloud = sanitizeAndRecenter(Float64Array.from([...zone, ZERO].flat()), {});
    const at = (i: number): number[] => [0, 1, 2].map((a) => cloud.positions[i * 3 + a]! + cloud.origin[a]!);
    expect(at(zone.length)).toEqual([0, 0, 0]);
    zone.forEach((p, i) => at(i).forEach((v, a) => expect(Math.abs(v - p[a]!)).toBeLessThan(0.0001)));
  });
});
