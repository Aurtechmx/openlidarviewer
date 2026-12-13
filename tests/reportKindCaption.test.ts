/**
 * reportKindCaption.test.ts
 *
 * The note under a space or object report gives the classifier's reason only
 * when its verdict is the kind the report is shown as. A clip re-measure can
 * reclassify the clipped sample (a floor slab reads as terrain, a sofa as an
 * object) while the report keeps its kind, and a "Treat scan as" pick shows a
 * kind the classifier did not choose. Neither may print a contradicting reason.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl } from './support/objectPanelDom';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { objectMetrics } from '../src/terrain/objectMetrics';
import { reportKindCaption } from '../src/ui/ObjectPanel';
import { classifyScanShape, type ScanShape } from '../src/terrain/scanShape';

/** A closed 10 x 8 x 3 m room: floor, ceiling and four walls. */
function room(W = 10, D = 8, H = 3, step = 0.25): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) {
    for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
    for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  }
  return Float32Array.from(t);
}

/** The floor slab alone, as a keep-inside clip around the floor would keep it. */
function floorOnly(W = 10, D = 8, step = 0.25): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0);
  return Float32Array.from(t);
}

const NEUTRAL_TAIL = 'Terrain analysis (contours, slope, DTM) is for ground scans.';

describe('the note under a space or object report', () => {
  it('gives the interior reason when the sample reads as an interior', () => {
    const shape = classifyScanShape(room());
    expect(shape.spaceKind).toBe('interior');
    const note = reportKindCaption('interior', shape);
    expect(note).toBe(`This looks like a ${shape.reasons[0].replace(/\.$/, '')}. Terrain analysis (contours, slope, DTM) is for ground scans and would be misleading here.`);
  });

  it('does not cite a terrain verdict under a space report after a clip keeps only the floor', () => {
    const shape = classifyScanShape(floorOnly());
    expect(shape.nonTerrain).toBe(false);
    const note = reportKindCaption('interior', shape);
    expect(note).toBe(`This scan is measured as an interior space. ${NEUTRAL_TAIL}`);
    expect(note).not.toContain(shape.reasons[0].replace(/\.$/, ''));
    expect(note).not.toMatch(/misleading/);
    // The same floor shown as an object report reads the same way.
    expect(reportKindCaption('object', shape)).toBe(`This scan is measured as an object. ${NEUTRAL_TAIL}`);
  });

  it('does not give an object reason under a space report, or an interior reason under an object report', () => {
    const object: ScanShape = { ...classifyScanShape(room()), nonTerrain: true, spaceKind: 'object', reasons: ['Compact 3-D object: terrain analysis does not apply.'] };
    expect(reportKindCaption('interior', object)).toBe(`This scan is measured as an interior space. ${NEUTRAL_TAIL}`);
    expect(reportKindCaption('object', object)).toBe('This looks like an object (Compact 3-D object: terrain analysis does not apply). Terrain analysis (contours, slope, DTM) is for ground scans and would be misleading here.');
    const interior = classifyScanShape(room());
    expect(reportKindCaption('object', interior)).toBe(`This scan is measured as an object. ${NEUTRAL_TAIL}`);
  });

  it('uses the neutral note when there is no classification', () => {
    expect(reportKindCaption('interior', null)).toBe(`This scan is measured as an interior space. ${NEUTRAL_TAIL}`);
    expect(reportKindCaption('object', null)).toBe(`This scan is measured as an object. ${NEUTRAL_TAIL}`);
  });
});

describe('the Space and Object panels after a clip re-measure', () => {
  beforeAll(() => {
    (globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => new FakeEl(tag) };
  });

  it('keep the report kind and drop the terrain reason of the clipped sample', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const pos = floorOnly();
    const shape = classifyScanShape(pos);
    expect(shape.nonTerrain).toBe(false);
    const terrainReason = shape.reasons[0].replace(/\.$/, '');
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior' });

    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    let text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('Space scan');
    expect(text).toContain('This scan is measured as an interior space.');
    expect(text).not.toContain(terrainReason);

    panel.showObject(objectMetrics(pos), space, shape);
    text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('Object scan');
    expect(text).toContain('This scan is measured as an object.');
    expect(text).not.toContain(terrainReason);
  });
});
