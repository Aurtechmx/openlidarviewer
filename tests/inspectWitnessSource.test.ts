/**
 * Photometric witness source for a picked point.
 *
 * A streaming pick's index is local to its own node, so the witness must find
 * that node in the joined resident buffers and offset the index into it. A
 * static pick is found by layer id, never by display name, so two layers that
 * share a file name do not swap patches.
 */

import { describe, it, expect } from 'vitest';
import { resolveWitnessSource } from '../src/render/InspectTool';
import { makePointInfo } from '../src/render/pointInfo';
import { PointCloud } from '../src/model/PointCloud';
import { sourcePositions } from '../src/model/pointFrames';

const origin: [number, number, number] = [1000, 2000, 0];

function node(points: number[][], shade: number): { positions: Float32Array; rgb: Uint8Array } {
  return {
    positions: new Float32Array(points.flat()),
    rgb: new Uint8Array(points.flatMap(() => [shade, shade, shade])),
  };
}

function streamingInfo(local: number[], index: number) {
  return makePointInfo({
    layer: 'scan.copc.laz', index, local: local as [number, number, number], origin,
    distance: 1, intensity: null, classification: null, rgb: [9, 9, 9],
  });
}

function cloud(xyz: number[], rgb: number[], origin: [number, number, number] = [0, 0, 0]): PointCloud {
  return new PointCloud({
    positions: new Float32Array(xyz), colors: new Uint8Array(rgb), origin, sourceFormat: 'las', name: 'tile.laz',
  });
}

describe('resolveWitnessSource', () => {
  it('offsets a streaming node-local index into the joined buffers', () => {
    const a = node([[0, 0, 0], [1, 1, 1]], 10);
    const b = node([[5.25, 6.5, 7.125], [8, 8, 8]], 200);
    // Picked point is index 0 of node b.
    const src = resolveWitnessSource(streamingInfo([5.25, 6.5, 7.125], 0), () => undefined, [a, b], origin);
    expect(src).not.toBeNull();
    expect(src!.pointIndex).toBe(2);
    const i = src!.pointIndex * 3;
    expect([src!.positions[i], src!.positions[i + 1], src!.positions[i + 2]]).toEqual([5.25, 6.5, 7.125]);
    expect(src!.colorsU8[i]).toBe(200);
  });

  it('returns null when no resident node holds the picked point', () => {
    const a = node([[0, 0, 0]], 10);
    expect(resolveWitnessSource(streamingInfo([50, 50, 50], 0), () => undefined, [a], origin)).toBeNull();
  });

  it('finds a static layer by id, not by its display name', () => {
    const first = cloud([0, 0, 0], [1, 1, 1]);
    const second = cloud([3, 3, 3], [2, 2, 2]);
    const byId = (id: string) => (id === 'layer-1' ? first : id === 'layer-2' ? second : undefined);
    const info = makePointInfo({
      layer: 'tile.laz', layerId: 'layer-2', index: 0, local: [3, 3, 3], origin: [0, 0, 0],
      distance: 1, intensity: null, classification: null, rgb: [2, 2, 2],
    });
    const src = resolveWitnessSource(info, byId, [], undefined);
    expect(src?.positions).toBe(second.positions);
    expect(src?.colorsU8).toBe(second.colors);
    expect(src?.pointIndex).toBe(0);
  });

  it('returns null for a static layer with no colours', () => {
    const info = makePointInfo({
      layer: 'tile.laz', layerId: 'layer-1', index: 0, local: [0, 0, 0], origin: [0, 0, 0],
      distance: 1, intensity: null, classification: null, rgb: [2, 2, 2],
    });
    const byId = () => new PointCloud({ positions: new Float32Array([0, 0, 0]), origin: [0, 0, 0], sourceFormat: 'las', name: 'tile.laz' });
    expect(resolveWitnessSource(info, byId, [], undefined)).toBeNull();
  });

  it('gives a static pick its source-local buffer, with the index on the picked point', () => {
    // Far from zero on purpose: the world point is source-local plus the origin.
    const origin: [number, number, number] = [500000, 4000000, 100];
    const layer = cloud([0, 0, 0, 1.5, -2, 0.25], [1, 1, 1, 7, 7, 7], origin);
    const info = makePointInfo({
      layer: 'tile.laz', layerId: 'layer-1', index: 1, local: layer.worldXYZ(1), origin: [0, 0, 0],
      distance: 1, intensity: null, classification: null, rgb: [7, 7, 7],
    });
    const src = resolveWitnessSource(info, () => layer, [], undefined);
    expect(src?.positions).toBe(sourcePositions(layer));
    const i = src!.pointIndex * 3;
    expect([src!.positions[i], src!.positions[i + 1], src!.positions[i + 2]]).toEqual([1.5, -2, 0.25]);
    expect(src!.colorsU8[i]).toBe(7);
  });
});
