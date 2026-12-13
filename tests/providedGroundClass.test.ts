/**
 * The fitness "Classification" row and the QA "Terrain readiness" check must
 * agree on whether ground (ASPRS class 2) was provided by the file.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { providedGroundClass } from '../src/ui/AnalysePanel';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';

function plane(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
  return pts;
}

describe('providedGroundClass', () => {
  it('reports class 2 present on a file tile with classes 1 and 2 and no vegetation, buildings or noise', () => {
    const pts = plane();
    const cls = new Uint8Array(pts.length).map((_, i) => (i % 3 === 0 ? 1 : 2));
    const r = analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: cls });
    expect(r.excludedByClassification).toBe(0);
    expect(r.groundClassPresent).toBe(true);
    expect(providedGroundClass(r, true)).toBe(true);
  });

  it('does not call derived class 2 provided', () => {
    const pts = plane();
    const cls = new Uint8Array(pts.length).fill(2);
    const r = analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: cls });
    expect(providedGroundClass(r, false)).toBe(false);
  });

  it('reports no ground class when the file has codes but no class 2', () => {
    const pts = plane();
    const cls = new Uint8Array(pts.length).map((_, i) => (i % 10 === 0 ? 7 : 1));
    const r = analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: cls });
    expect(r.excludedByClassification).toBeGreaterThan(0);
    expect(r.groundClassPresent).toBe(false);
    expect(providedGroundClass(r, true)).toBe(false);
  });

  it('takes a streamed scan\'s classes as the file\'s own', () => {
    // A stream has no loaded cloud to carry a provenance, and its classes cannot
    // be edited, so the host reports them as from the source.
    const main = readFileSync('src/main.ts', 'utf8');
    expect(main).toContain("getStreamClassProvenance: (id) => (viewer.streamingCloud?.id === id ? 'source' : undefined)");
    const panel = readFileSync('src/ui/AnalysePanel.ts', 'utf8');
    expect(panel).toContain("return this._cb.getStreamClassProvenance?.(scanId) === 'source';");
    // A loaded scan's own classes count only as the producer delivered them.
    expect(panel).toContain('if (cloud) return cloud.producerClassesIntact;');
  });
});
