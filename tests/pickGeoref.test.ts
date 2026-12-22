/**
 * pickGeoref.test.ts — an annotation's stored CRS label must be the RESOLVED
 * per-cloud CRS, not the file's declared one. After a user override (source A →
 * resolved B) a new annotation would otherwise carry label A while the report
 * says the dataset is B, contaminating the PDF's annotation section.
 */
import { describe, it, expect } from 'vitest';
import { annotationGeorefFor } from '../src/render/annotate/pickGeoref';

const pick = (declaredName?: string) => ({
  cloud: {
    name: 'scan',
    metadata: declaredName ? { crs: { name: declaredName } } : undefined,
    worldXYZ: (_i: number): [number, number, number] => [1, 2, 3],
  },
  index: 0,
});

describe('annotationGeorefFor: resolved per-cloud CRS label', () => {
  it('stores the resolved label B, not the file-declared A', () => {
    expect(annotationGeorefFor(pick('CRS-A'), 'CRS-B')?.crs).toBe('CRS-B');
  });

  it('a resolved null (Local / no-CRS) stores no label and never resurrects A', () => {
    expect(annotationGeorefFor(pick('CRS-A'), null)?.crs).toBeUndefined();
  });

  it('no resolved label falls back to the file declaration (pure caller)', () => {
    expect(annotationGeorefFor(pick('CRS-A'))?.crs).toBe('CRS-A');
  });
});

describe('a pin placed on a streamed scan', () => {
  it('takes its survey coordinate from the stream origin and the resolved CRS', async () => {
    const { streamedAnnotationGeoref } = await import('../src/render/annotate/pickGeoref');
    const stream = { name: 'tile.copc.laz', renderOrigin: [500000, 4100000, 200] as const };
    const g = streamedAnnotationGeoref({ x: 1.5, y: -2, z: 3 }, stream, 'WGS 84 / UTM zone 13N')!;
    expect(g).toEqual({ worldPosition: { x: 500001.5, y: 4099998, z: 203 }, layerId: 'tile.copc.laz', crs: 'WGS 84 / UTM zone 13N', pickedStream: stream });
    expect(g.pickedStream).toBe(stream);
  });

  it('stores no CRS label when none is resolved, and nothing without a stream', async () => {
    const { streamedAnnotationGeoref } = await import('../src/render/annotate/pickGeoref');
    const g = streamedAnnotationGeoref({ x: 0, y: 0, z: 0 }, { name: 's', renderOrigin: [1, 2, 3] }, null)!;
    expect([g.worldPosition, g.layerId, 'crs' in g]).toEqual([{ x: 1, y: 2, z: 3 }, 's', false]);
    expect(streamedAnnotationGeoref({ x: 0, y: 0, z: 0 }, null, 'X')).toBeUndefined();
  });

  it('is what the scene passes for a streamed hit', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/render/Viewer.ts', 'utf8');
    expect(src).toContain('streamedAnnotationGeoref(hit, this._streaming?.cloud, this._resolvedActiveCrs?.().name)');
    // A measurement point picked on the stream names it too.
    expect(src).toContain('layer: hit?.cloud ?? (st ? this.streamingCloud : undefined)');
  });
});
