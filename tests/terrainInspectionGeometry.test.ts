/**
 * Inspected cells in the scene: they lie on the contours of the same terrain in
 * Z-up and Y-up scans, keep the grid's heights, and leave nothing behind.
 */
import { describe, expect, it } from 'vitest';
import type * as THREE from 'three/webgpu';
import { overlayBufferParamsFor, overlayScenePosition } from '../src/render/contourOverlayPlacement';
import { TerrainInspectionOverlay } from '../src/render/TerrainInspectionOverlay';
import { cellBuffers, cellsBox, FILLED_CELLS_MAX, groupBuffers, inspectionFrame, stepBuffers, surveyPosition } from '../src/render/terrainInspectionGeometry';
import { buildContourOverlayBuffers } from '../src/terrain/contour/contourOverlayGeometry';
import { groupAt } from '../src/terrain/inspection/attentionGroups';
import { cellAtMap, LEVEL_COLOR, levelMap } from '../src/terrain/inspection/levelMap';
import { flaggedTerrain } from './helpers/inspectedTerrain';
import { inspectionOf } from './helpers/terrainInspection';

const terrain = flaggedTerrain();
const { dtm } = terrain;
const inspection = inspectionOf(terrain, { worldOrigin: { x: 0, y: 0 }, linearUnit: 'metre' });
const drawnGroup = (k: number) => {
  const g = groupAt(inspection.table, k);
  return { g, d: { label: k + 1, bounds: g.bounds, cells: g.cells, focus: g.focus } };
};
const triples = (a: ArrayLike<number>) => Array.from({ length: a.length / 3 }, (_, k) => [a[k * 3]!, a[k * 3 + 1]!, a[k * 3 + 2]!]);
const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, k) => expect(v).toBeCloseTo(b[k]!, 3));

describe('placement', () => {
  for (const up of ['z', 'y'] as const) {
    it(`puts a cell where the contours draw the same ground point, ${up}-up`, () => {
      const east = dtm.originH1 + 5.5 * dtm.cellSizeM;
      const north = dtm.originH2 + 3.5 * dtm.cellSizeM;
      const model = { features: [{ value: 12.5, coordinates: [[east, north], [east + 1, north + 1]], grade: 'measured', index: false, closed: false }] };
      const { positions } = buildContourOverlayBuffers(model as unknown as Parameters<typeof buildContourOverlayBuffers>[0], overlayBufferParamsFor(up));
      const origin = [7, -3, 2] as const;
      const offset = overlayScenePosition(origin);
      near(inspectionFrame(dtm, up, origin)(5, 3, 12.5), [0, 1, 2].map((k) => positions[k]! + offset[k]!));
    });
  }

  it('adds the world origin once, in the axes the scan was stored in', () => {
    const origin = { x: 500_000, y: 4_000_000, z: 200 };
    const local = (up: 'z' | 'y') => inspectionFrame(dtm, up)(0, 0, 11);
    expect(surveyPosition(local('z'), origin, 'z')).toEqual([500_101, 4_000_041, 211]);
    // Stored X, Y up, Z south.
    expect(surveyPosition(local('y'), origin, 'y')).toEqual([500_101, 211, -4_000_041]);
  });
});

describe('group buffers', () => {
  it('fill each cell of the group and no other, at the grid height, in the map’s colours', () => {
    for (const up of ['z', 'y'] as const) {
      const at = inspectionFrame(dtm, up);
      const { g, d } = drawnGroup(0);
      const { fill, lines } = groupBuffers(dtm, inspection.labels, inspection.level, d, at);
      expect(fill.verts).toHaveLength(g.cells * 18);
      const members = [...inspection.labels.keys()].filter((i) => inspection.labels[i] === 1);
      members.forEach((i, k) => {
        const quad = triples(fill.verts.subarray(k * 18, (k + 1) * 18));
        const centre = [0, 1, 2].map((a) => (Math.min(...quad.map((p) => p[a]!)) + Math.max(...quad.map((p) => p[a]!))) / 2);
        near(centre, at(i % dtm.cols, Math.floor(i / dtm.cols), dtm.z[i]!));
        near([...fill.colors.subarray(k * 18, k * 18 + 3)], LEVEL_COLOR[inspection.level[i]! - 1]!.map((v) => v / 255));
      });
      // The outline of a filled rectangle, and the cross.
      const [c0, r0, c1, r1] = g.bounds;
      expect(g.cells).toBe((c1 - c0 + 1) * (r1 - r0 + 1));
      expect(lines.length / 6).toBe(2 * (c1 - c0 + 1 + r1 - r0 + 1) + 2);
    }
  });

  it('follow a group that does not fill its bounds, and cross its selected cell', () => {
    const at = inspectionFrame(dtm, 'z');
    // An L of three cells: (4, 2), (5, 2) and (4, 3).
    const labels = new Int32Array(140);
    for (const i of [32, 33, 46]) labels[i] = 1;
    const { fill, lines } = groupBuffers(dtm, labels, new Uint8Array(140).fill(2), { label: 1, bounds: [4, 2, 5, 3], cells: 3, focus: 46 }, at);
    const quads = triples(fill.verts);
    expect(quads).toHaveLength(18);
    expect(quads.some((p) => p[0]! > at(5, 0, 0)[0] - 1 && p[1]! > at(0, 3, 0)[1] - 1)).toBe(false);
    expect(lines.length / 6).toBe(8 + 2);
    const cross = triples(lines.subarray(lines.length - 12));
    near([0, 1, 2].map((k) => cross.reduce((sum, p) => sum + p[k]!, 0) / 4), at(4, 3, dtm.z[46]!));
  });

  it('draw a very large group as the rectangle around it', () => {
    const { d } = drawnGroup(0);
    const { fill, lines } = groupBuffers(dtm, inspection.labels, inspection.level, { ...d, cells: FILLED_CELLS_MAX + 1 }, inspectionFrame(dtm, 'z'));
    expect(fill.verts).toHaveLength(0);
    expect(lines.length / 6).toBe(4 + 2);
  });

  it('draw both sides of a height step, and one cell as a cross', () => {
    const at = inspectionFrame(dtm, 'z');
    const run = { axis: 'east' as const, at: 2, from: 1, to: 3, edges: 3, minChangeM: 1, maxChangeM: 1 };
    const east = triples(stepBuffers(dtm, run, at).lines);
    expect(east).toHaveLength(12);
    expect(east.every((p) => p[0] === dtm.originH1 + 3 * dtm.cellSizeM)).toBe(true);
    near([...new Set(east.map((p) => p[2]!))].sort(), [dtm.z[2]!, dtm.z[3]!]);
    const north = triples(stepBuffers(dtm, { ...run, axis: 'north' }, at).lines);
    expect(north.every((p) => p[1] === dtm.originH2 + 3 * dtm.cellSizeM)).toBe(true);
    expect(cellBuffers(dtm, 20, at).lines.length / 6).toBe(2);
  });

  it('frame the cells that hold a height', () => {
    const box = cellsBox(dtm, [12, 8, 13, 9], inspectionFrame(dtm, 'y'))!;
    near(box.min, [124, dtm.z[12]!, -60]);
    near(box.max, [128, dtm.z[13]!, -56]);
    expect(cellsBox(dtm, [13, 9, 13, 9], inspectionFrame(dtm, 'z'))).toBeNull();
  });
});

describe('the scene objects', () => {
  function host() {
    const objects: THREE.Object3D[] = [];
    return { objects, add: (o: THREE.Object3D) => { objects.push(o); }, remove: (o: THREE.Object3D) => { const i = objects.indexOf(o); if (i >= 0) objects.splice(i, 1); }, requestFrame: () => {} };
  }

  it('are taken out by clear and dispose, through two rounds', () => {
    const h = host();
    const at = inspectionFrame(dtm, 'z');
    for (let round = 0; round < 2; round++) {
      const o = new TerrainInspectionOverlay(h);
      expect(h.objects).toHaveLength(0);
      o.show(groupBuffers(dtm, inspection.labels, inspection.level, drawnGroup(0).d, at));
      expect(h.objects).toHaveLength(2);
      const freed: string[] = [];
      for (const x of h.objects as THREE.Mesh[]) x.geometry.addEventListener('dispose', () => freed.push(x.uuid));
      o.show(cellBuffers(dtm, 20, at));
      expect(h.objects).toHaveLength(1);
      o.clear();
      expect(h.objects).toHaveLength(0);
      o.show(groupBuffers(dtm, inspection.labels, inspection.level, drawnGroup(1).d, at));
      expect(h.objects).toHaveLength(2);
      o.dispose();
      o.dispose();
      expect(h.objects).toHaveLength(0);
      expect(freed.length).toBeGreaterThan(0);
    }
  });
});

describe('the map', () => {
  const pixel = (m: ReturnType<typeof levelMap>, x: number, y: number) => [...m.rgba.subarray((y * m.width + x) * 4, (y * m.width + x) * 4 + 3)];

  it('is drawn north up, and a place on it names the cell under it', () => {
    const m = levelMap(inspection, 'level', 512);
    expect([m.width, m.height, m.block]).toEqual([14, 10, 1]);
    const { g } = drawnGroup(0);
    const col = g.focus % dtm.cols;
    const row = Math.floor(g.focus / dtm.cols);
    expect(pixel(m, col, 9 - row)).toEqual([...LEVEL_COLOR[g.peak - 1]!]);
    expect(cellAtMap(m, inspection, (col + 0.5) / 14, (9 - row + 0.5) / 10)).toBe(g.focus);
  });

  it('keeps a cell with no height apart from level 0', () => {
    const m = levelMap(inspection, 'level', 512);
    expect(inspection.mask[13 + 9 * 14]).toBe(0);
    expect(inspection.level[0]).toBe(0);
    expect(pixel(m, 13, 0)).not.toEqual(pixel(m, 0, 9));
  });

  it('keeps a single flagged cell when the grid is reduced', () => {
    const cols = 1000;
    const rows = 700;
    const level = new Uint8Array(cols * rows);
    level[123 * cols + 456] = 3;
    const small = levelMap({ ...inspection, cols, rows, level, reason: level, mask: new Uint8Array(cols * rows).fill(1) }, 'level', 100);
    expect([small.width, small.height]).toEqual([100, 70]);
    const red = Array.from({ length: 7000 }, (_, k) => k).filter((k) => small.rgba[k * 4] === LEVEL_COLOR[2]![0]);
    expect(red).toEqual([(69 - 12) * 100 + 45]);
  });
});
