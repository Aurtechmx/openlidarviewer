/**
 * A profile's accepted-return total uses the same class rule as its stations:
 * returns in the excluded classes (vegetation, building, noise) feed no
 * station, so they are not counted as accepted. The total then equals the sum
 * of the per-station counts and the CSV points column.
 */
import { describe, it, expect } from 'vitest';
import { createProfileSectionSeam } from '../src/render/measure/profileSectionSeam';
import { buildProfileProvenance, describeProfileProvenance } from '../src/render/measure/profileProvenance';

describe('profile accepted returns and the class rule', () => {
  it('counts only the returns the stations use', () => {
    // Ten returns between the line ends. Classes 5 and 6 (high vegetation,
    // building) and 7 (noise) are excluded; 2 (ground) and 1 (unclassified) are used.
    const xs = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5];
    const classes = [2, 5, 2, 6, 1, 7, 2, 5, 2, 2];
    const seam = createProfileSectionSeam({
      layers: () => [{
        id: 'scan', displayName: 'scan.las', mesh: { visible: true }, locked: false, mounted: true, compatibility: null,
        positions: Float32Array.from(xs.flatMap((x) => [x, 0, 1])),
        channels: { classification: Uint8Array.from(classes) },
        bounds: null, placement: null,
      }] as never,
      residentNodes: () => [], streamingMayCombine: () => false,
      worldUp: () => [0, 0, 1], streamingCoverage: () => null,
    });
    const series = seam.sampleSeries([0, 0, 0], [10, 0, 0], { corridorWidth: 1 })!;
    const stationSum = series.samples.reduce((s, x) => s + (x.count ?? 0), 0);
    expect(stationSum).toBe(6);
    const record = buildProfileProvenance({ ...series.provenanceInput!, capturedAt: '2026-12-09T00:00:00Z' });
    expect(record.acceptedCount).toBe(stationSum);
    expect(record.sources[0]!.acceptedCount).toBe(6);
    expect(record.classPolicy.excludedClasses).toEqual(expect.arrayContaining([5, 6, 7]));
  });

  it('a source whose corridor returns are all excluded feeds no station and is not listed as used', () => {
    const layer = (id: string, cls: number) => ({
      id, displayName: `${id}.las`, mesh: { visible: true }, locked: false, mounted: true, compatibility: null,
      positions: Float32Array.from([2, 0, 1, 5, 0, 1, 8, 0, 1]),
      channels: { classification: Uint8Array.from([cls, cls, cls]) },
      bounds: null, placement: null,
    });
    const seam = createProfileSectionSeam({
      layers: () => [layer('ground', 2), layer('roofs', 6)] as never,
      residentNodes: () => [], streamingMayCombine: () => false,
      worldUp: () => [0, 0, 1], streamingCoverage: () => null,
    });
    const input = seam.sampleSeries([0, 0, 0], [10, 0, 0], { corridorWidth: 1 })!.provenanceInput!;
    const record = buildProfileProvenance({ ...input, capturedAt: '2026-12-09T00:00:00Z' });
    expect(record.sources.map((s) => [s.layerId, s.acceptedCount, s.contributed])).toEqual([['ground', 3, true], ['roofs', 0, false]]);
    expect(record.acceptedCount).toBe(3);
  });

  it('a classified scan whose corridor returns are all excluded reads as read and classified, not as "No source read"', () => {
    // A short profile across one roof: three class-6 returns, all in the corridor.
    const seam = createProfileSectionSeam({
      layers: () => [{
        id: 'roof', displayName: 'roof.las', mesh: { visible: true }, locked: false, mounted: true, compatibility: null,
        positions: Float32Array.from([2, 0, 1, 5, 0, 1, 8, 0, 1]),
        channels: { classification: Uint8Array.from([6, 6, 6]) },
        bounds: null, placement: null,
      }] as never,
      residentNodes: () => [], streamingMayCombine: () => false,
      worldUp: () => [0, 0, 1], streamingCoverage: () => null,
    });
    const input = seam.sampleSeries([0, 0, 0], [10, 0, 0], { corridorWidth: 1 })!.provenanceInput!;
    const record = buildProfileProvenance({ ...input, capturedAt: '2026-12-09T00:00:00Z' });
    expect(record.acceptedCount).toBe(0);
    expect(record.sources.map((s) => [s.layerId, s.classification, s.contributed])).toEqual([['roof', 'producer', false]]);
    expect(record.classPolicy.availableOnEverySource).toBe(true);
    const text = describeProfileProvenance(record);
    expect(text).toBe('Sources read; no return fed a station (all in excluded classes or none in the corridor)');
    expect(text).not.toMatch(/No source read|classification missing/);
  });

  it('a read with no corridor return at all still asserts no classification', () => {
    const seam = createProfileSectionSeam({
      layers: () => [{
        id: 'far', displayName: 'far.las', mesh: { visible: true }, locked: false, mounted: true, compatibility: null,
        positions: Float32Array.from([2, 50, 1, 5, 50, 1]),
        channels: { classification: Uint8Array.from([2, 2]) },
        bounds: null, placement: null,
      }] as never,
      residentNodes: () => [], streamingMayCombine: () => false,
      worldUp: () => [0, 0, 1], streamingCoverage: () => null,
    });
    const input = seam.sampleSeries([0, 0, 0], [10, 0, 0], { corridorWidth: 1 })!.provenanceInput!;
    const record = buildProfileProvenance({ ...input, capturedAt: '2026-12-09T00:00:00Z' });
    expect(record.scope).toBe('empty');
    expect(record.classPolicy.availableOnEverySource).toBe(false);
  });
});
