/**
 * profileFileReadSeam.test.ts: a corridor read from the file, held by the
 * profile seam, feeds the series, the section and the return readers alike,
 * and only for the line, width, axis and source it was read for.
 */
import { describe, expect, it } from 'vitest';
import {
  createProfileSectionSeam, type HeldFileRead, type ProfileSeamLayer,
} from '../src/render/measure/profileSectionSeam';
import { describeFileRead, type ProfileFileRead } from '../src/science/profileFileRead';
import type { Vec3 } from '../src/render/measure/types';

const A: Vec3 = [0, 0, 0], B: Vec3 = [100, 0, 0];
const node = (key: string, z: number, xs: readonly number[]): HeldFileRead['nodes'][number] => ({
  key,
  positions: Float32Array.from(xs.flatMap((x) => [x, 0, z])),
  channels: { classification: new Uint8Array(xs.length).fill(2), classificationFlags: new Uint8Array(xs.length) },
});
const RECORD: ProfileFileRead = { readAt: '2026-01-02T03:04:05.000Z', sourceName: 's.copc.laz', nodes: 3, tested: 5000, inCorridor: 9, withheld: 2 };

function rig() {
  const state = {
    layers: [] as ProfileSeamLayer[],
    resident: [node('0-0-0-0', 10, [5, 50, 95])],
    current: true,
  };
  const seam = createProfileSectionSeam({
    layers: () => state.layers,
    residentNodes: () => state.resident,
    streamingMayCombine: () => true,
    worldUp: () => [0, 0, 1],
    streamingCoverage: () => ({ knownNodeCount: 3, residentNodeCount: state.resident.length, hierarchyComplete: true }),
    streamingSourceId: () => 'streaming:s.copc.laz',
  });
  const held = (over: Partial<HeldFileRead> = {}): HeldFileRead => ({
    a: A, b: B, up: [0, 0, 1], halfWidth: 2, record: RECORD, current: () => state.current,
    nodes: [node('1-1-0-0', 30, [60, 70, 80]), node('0-0-0-0', 20, [10, 20, 30, 40])], ...over,
  });
  const heights = (width = 2, b: Vec3 = B): number[] => [...new Set(
    seam.sampleSeries(A, b, { corridorWidth: width })!.samples.map((s) => s.height).filter(Number.isFinite),
  )].sort((p, q) => p - q);
  return { seam, state, held, heights };
}

describe('a corridor read from the file, held for one profile', () => {
  it('feeds the series and the section from the same returns, with the counts of the read', () => {
    const { seam, held, heights } = rig();
    expect(heights()).toEqual([10]);
    seam.holdFileRead(held());
    const series = seam.sampleSeries(A, B, { corridorWidth: 2 })!;
    expect(heights().every((h) => h >= 20)).toBe(true);
    expect(series.residentOnly).toBe(false);
    expect(series.withheld).toMatchObject({ sourcePoints: 9, analysedPoints: 7, withheldExcluded: 2 });
    expect(series.provenanceInput!.fileRead).toBe(RECORD);
    expect(series.provenanceInput!.sources).toHaveLength(1);
    const section = seam.section({ a: A, b: B, corridorWidth: 2 })!;
    expect(section.points.count).toBe(7);
    expect(section.fileRead).toBe(RECORD);
    expect(section.scope).toBe('file-corridor');
    expect(section.scopeLabel).toBe(describeFileRead(RECORD));
    expect(section.withheld).toMatchObject({ sourcePoints: 9, analysedPoints: 7, withheldExcluded: 2 });
    expect(section.sources.map((s) => [s.kind, s.id])).toEqual([['file', '0-0-0-0'], ['file', '1-1-0-0']]);
    // A width that went through metres and back is the same width.
    expect(seam.section({ a: A, b: B, corridorWidth: 2 * 0.3048 / 0.3048 * (1 + 1e-13), independent: true })!.fileRead).toBe(RECORD);
  });

  it('does not change with the nodes that are loaded, and reads its returns after they are evicted', () => {
    const { seam, state, held } = rig();
    seam.holdFileRead(held());
    const at = () => JSON.stringify([seam.sampleSeries(A, B, { corridorWidth: 2 })!.samples, [...seam.section({ a: A, b: B, corridorWidth: 2 })!.points.height]]);
    const before = at();
    state.resident = [node('0-0-0-0', -50, [5, 50, 95]), node('2-0-0-0', -60, [15])];
    expect(at()).toBe(before);
    state.resident = [];
    expect(at()).toBe(before);
    const out = new Float64Array(3);
    expect(seam.locateReturn({ kind: 'file', id: '1-1-0-0', pointIndex: 1 }, out)).toBe('linked');
    expect([...out]).toEqual([70, 0, 30]);
    expect(seam.locateReturn({ kind: 'resident', id: '1-1-0-0', pointIndex: 1 }, out)).toBe('evicted');
  });

  it('leaves another line, another width and a request for loaded points on the loaded points', () => {
    const { seam, held, heights } = rig();
    seam.holdFileRead(held());
    expect(heights(3)).toEqual([10]);
    expect(heights(2, [99, 0, 0])).toEqual([10]);
    const loaded = seam.sampleSeries(A, B, { corridorWidth: 2, loadedOnly: true })!;
    expect(loaded.provenanceInput!.fileRead).toBeUndefined();
    expect(seam.section({ a: A, b: B, corridorWidth: 2, up: [0, 1, 0] })!.fileRead).toBeUndefined();
    expect(seam.fileRead()?.record).toBe(RECORD);
  });

  it('lets go when its source stops being current, when another layer is read, and when dropped', () => {
    const one = rig();
    one.seam.holdFileRead(one.held());
    one.state.current = false;
    expect(one.heights()).toEqual([10]);
    one.state.current = true;
    expect(one.seam.fileRead()).toBeNull();
    const out = new Float64Array(3);
    expect(one.seam.locateReturn({ kind: 'file', id: '1-1-0-0', pointIndex: 1 }, out)).toBe('unavailable');

    const two = rig();
    two.seam.holdFileRead(two.held());
    two.state.layers = [{
      mesh: { visible: true }, locked: false, id: 'l', positions: Float32Array.from([50, 0, 5]), channels: null, bounds: null,
    } as unknown as ProfileSeamLayer];
    expect(two.seam.fileRead()).toBeNull();

    const three = rig();
    three.seam.holdFileRead(three.held());
    three.seam.dropFileRead();
    expect(three.heights()).toEqual([10]);
  });
});
