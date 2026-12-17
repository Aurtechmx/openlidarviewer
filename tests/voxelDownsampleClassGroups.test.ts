/**
 * Within one voxel, noise (class 7 or 18), Withheld and other points each make
 * their own centroid, so a noise or Withheld return is not averaged into
 * ground. The output has no flags channel.
 */
import { describe, expect, it } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { countVoxels, voxelDownsample } from '../src/process/voxelDownsample';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { voxelDownsampleReference } from './helpers/voxelDownsampleReference';

const WITHHELD = encodeExtendedClassificationFlags({ withheld: true });
const OVERLAP = encodeExtendedClassificationFlags({ overlap: true });

function cloudOf(positions: number[], classification?: number[], flags?: number[]): PointCloud {
  return new PointCloud({
    positions: Float32Array.from(positions),
    classification: classification ? Uint8Array.from(classification) : undefined,
    classificationFlags: flags ? Uint8Array.from(flags) : undefined,
    origin: [0, 0, 0], sourceFormat: 'las', name: 'g.las',
  });
}

describe('voxelDownsample: noise and Withheld groups', () => {
  it('a ground point and a class 7 point 50 m above give two centroids, the ground one on the ground', () => {
    const cloud = cloudOf([0, 0, 0, 1, 1, 50], [2, 7]);
    const out = voxelDownsample(cloud, 100);
    expect(out.pointCount).toBe(2);
    expect(countVoxels(cloud, 100)).toBe(2);
    expect(Array.from(out.classification!)).toEqual([2, 7]);
    expect(Array.from(out.positions.subarray(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(out.positions.subarray(3, 6))).toEqual([1, 1, 50]);
  });

  it('class 18 is kept apart from ground the same way', () => {
    const out = voxelDownsample(cloudOf([0, 0, 1, 0.2, 0, 1, 0.1, 0.1, 80], [2, 2, 18]), 100);
    expect(out.pointCount).toBe(2);
    expect(out.positions[2]).toBe(1);
    expect(Array.from(out.classification!)).toEqual([2, 18]);
  });

  it('a Withheld-only voxel gives its own centroid, and the output has no flags channel', () => {
    const cloud = cloudOf([0, 0, 0, 0.1, 0, 0, 5, 5, 5], [2, 2, 2], [WITHHELD, WITHHELD, 0]);
    const out = voxelDownsample(cloud, 1);
    expect(out.pointCount).toBe(2);
    expect(countVoxels(cloud, 1)).toBe(2);
    expect(out.positions[0]).toBeCloseTo(0.05, 6);
    expect(Array.from(out.positions.subarray(3, 6))).toEqual([5, 5, 5]);
    expect(out.classificationFlags).toBeUndefined();
  });

  it('Withheld and ordinary points in one voxel give two centroids, the ordinary one on the ground', () => {
    const cloud = cloudOf([0, 0, 0, 0.5, 0.5, 30, 0.2, 0, 0], [2, 2, 2], [0, WITHHELD, OVERLAP]);
    const out = voxelDownsample(cloud, 100);
    expect(out.pointCount).toBe(2);
    expect(countVoxels(cloud, 100)).toBe(2);
    expect(out.positions[2]).toBe(0);
    expect(out.positions[5]).toBe(30);
    expect(out.classificationFlags).toBeUndefined();
  });

  it('a Withheld noise point goes with the Withheld group', () => {
    const cloud = cloudOf([0, 0, 0, 0, 0, 40, 0, 0, 60], [2, 7, 7], [0, WITHHELD, 0]);
    const out = voxelDownsample(cloud, 100);
    expect(out.pointCount).toBe(3);
    expect(countVoxels(cloud, 100)).toBe(3);
    expect(Array.from(out.classification!)).toEqual([2, 7, 7]);
    expect(Array.from(out.positions.filter((_, k) => k % 3 === 2))).toEqual([0, 40, 60]);
  });

  it('a cloud without flags gets no flags channel', () => {
    const out = voxelDownsample(cloudOf([0, 0, 0, 0, 0, 9], [2, 7]), 100);
    expect(out.classificationFlags).toBeUndefined();
  });

  it('a cloud without classes or flags collapses each voxel to one centroid, as before', () => {
    const cloud = cloudOf([0, 0, 0, 0, 0, 50, 0.5, 0.5, 10]);
    const out = voxelDownsample(cloud, 100);
    expect(out.pointCount).toBe(1);
    expect(countVoxels(cloud, 100)).toBe(1);
    expect(out.positions[2]).toBe(20);
    expect(out.classification).toBeUndefined();
    expect(out.classificationFlags).toBeUndefined();
  });

  it('matches the single-group pass byte for byte on clouds with no classes and no flags', () => {
    let seed = 3;
    const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0xffffffff);
    for (const n of [500, 20_000]) {
      const positions = new Float32Array(n * 3).map(() => rnd() * 50);
      const colors = new Uint8Array(n * 3).map(() => Math.floor(rnd() * 256));
      const cloud = new PointCloud({ positions, colors, origin: [0, 0, 0], sourceFormat: 'las', name: 'p.las' });
      for (const size of [0.5, 2, 9]) {
        const live = voxelDownsample(cloud, size);
        const old = voxelDownsampleReference(cloud, size, false);
        expect(live.pointCount).toBe(old.pointCount);
        expect(Buffer.from(live.positions.buffer).equals(Buffer.from(old.positions.buffer))).toBe(true);
        expect(Buffer.from(live.colors!.buffer).equals(Buffer.from(old.colors!.buffer))).toBe(true);
      }
    }
  });

  it('matches the grouped reference with classes and flags', () => {
    let seed = 9;
    const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0xffffffff);
    const n = 20_000;
    const cloud = new PointCloud({
      positions: new Float32Array(n * 3).map(() => rnd() * 40),
      classification: new Uint8Array(n).map(() => [1, 2, 7, 18][Math.floor(rnd() * 4)]),
      classificationFlags: new Uint8Array(n).map(() => (rnd() < 0.2 ? WITHHELD : rnd() < 0.2 ? OVERLAP : 0)),
      origin: [0, 0, 0], sourceFormat: 'las', name: 'f.las',
    });
    for (const size of [1, 4]) {
      const live = voxelDownsample(cloud, size);
      const ref = voxelDownsampleReference(cloud, size);
      expect(countVoxels(cloud, size)).toBe(live.pointCount);
      expect(live.pointCount).toBe(ref.pointCount);
      expect(Buffer.from(live.positions.buffer).equals(Buffer.from(ref.positions.buffer))).toBe(true);
      expect(Array.from(live.classification!)).toEqual(Array.from(ref.classification!));
      expect(live.classificationFlags).toBeUndefined();
    }
  });
});
