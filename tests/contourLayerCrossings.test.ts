/**
 * contourLayerCrossings.test.ts: simplified contour lines stay valid contours.
 * A small ring keeps its area, no line comes to cross itself or another, lines
 * that were fine are not changed, and a file says how many lines were
 * simplified less than its style sets.
 */
import { describe, it, expect } from 'vitest';
import { SIMPLIFIED_LESS_WARNING, applyContourShapeStyle, simplifyPolyline, styleContourLayer, type ContourShapeStyleOptions, type ContourShapeStyle } from '../src/terrain/contour/contourShapeStyle';
import { chaikinSmooth } from '../src/terrain/contour/smoothing';
import { contoursAt } from '../src/terrain/contour/contoursAt';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { contourStudioDeliverableJson } from '../src/terrain/export/contourDeliverableJson';
import { buildExportProvenance, processingManifestFromProvenance, provenanceJson, provenanceLines } from '../src/terrain/export/exportProvenance';
import { purposeAppendixContent, type MapSheetInput, type MapSheetPurpose } from '../src/render/measure/mapSheetPdf';
import { stitchContourSet, type ContourPolyline, type ContourVertex } from '../src/terrain/contour/stitchContours';
import { gradeForConfidence, type DtmGrid } from '../src/terrain/ground/cellConfidence';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import { DIR, readAsciiSouthUp } from './support/terrainField';

const v = (x: number, y: number, confidence = 90, provBits = 1): ContourVertex =>
  ({ x, y, confidence, grade: gradeForConfidence(confidence), provBits });
const line = (vertices: ContourVertex[], closed = false, value = 1): ContourPolyline => ({ value, vertices, closed });

const area = (p: ContourPolyline): number => Math.abs(p.vertices.reduce((s, a, i) => {
  const b = p.vertices[(i + 1) % p.vertices.length];
  return s + a.x * b.y - b.x * a.y;
}, 0)) / 2;

/** Pairs of lines that cross, and lines that cross themselves, from every segment pair. */
function crossingPairs(lines: ReadonlyArray<ContourPolyline>): Set<string> {
  const segs = lines.flatMap((l, li) => l.vertices.flatMap((p, i) =>
    (i === l.vertices.length - 1 && !l.closed ? [] : [{ li, p, q: l.vertices[(i + 1) % l.vertices.length] }])));
  segs.sort((a, b) => Math.min(a.p.x, a.q.x) - Math.min(b.p.x, b.q.x));
  const side = (p: ContourVertex, q: ContourVertex, r: ContourVertex) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const out = new Set<string>();
  for (let i = 0; i < segs.length; i++) {
    const { p, q, li } = segs[i];
    const right = Math.max(p.x, q.x);
    for (let j = i + 1; j < segs.length && Math.min(segs[j].p.x, segs[j].q.x) <= right; j++) {
      const b = segs[j];
      if (side(p, q, b.p) * side(p, q, b.q) < 0 && side(b.p, b.q, p) * side(b.p, b.q, q) < 0) {
        out.add(li < b.li ? `${li}-${b.li}` : `${b.li}-${li}`);
      }
    }
  }
  return out;
}

/** Every simplifying style, with the tolerances the Contour Studio purposes use. */
const SIMPLIFYING: ReadonlyArray<readonly [string, ContourShapeStyle, ContourShapeStyleOptions]> = [
  ['generalized 0.25', 'generalized', { generalizeToleranceCells: 0.25 }],
  ['generalized 0.5', 'generalized', { generalizeToleranceCells: 0.5 }],
  ['generalized 1', 'generalized', { generalizeToleranceCells: 1 }],
  ['terrain-aware 1', 'generalized', { generalizeToleranceCells: 1, generalizeMode: 'terrain-aware' }],
  ['semi-geometric', 'semi-geometric', {}],
];

/** A ring of 24 vertices, 11 long and 1 wide. */
const thinRing = line([
  ...Array.from({ length: 12 }, (_, i) => v(i, 0)),
  ...Array.from({ length: 12 }, (_, i) => v(11 - i, 1)),
], true);

describe('a small closed ring', () => {
  it('keeps its area when its width is within the tolerance', () => {
    for (const epsilon of [0.5, 1, 1.75, 50]) {
      const out = simplifyPolyline(thinRing, epsilon);
      expect(out.closed).toBe(true);
      expect(out.vertices.length, `epsilon ${epsilon}`).toBeGreaterThanOrEqual(3);
      expect(area(out), `epsilon ${epsilon}`).toBeGreaterThan(1);
    }
    for (const [name, style, opts] of SIMPLIFYING) {
      const [out] = applyContourShapeStyle([thinRing], style, opts);
      expect(area(out), name).toBeGreaterThan(1);
    }
  });

  it('keeps its area when the vertices left would all lie on one line', () => {
    // The weak vertex at (5, 0) and its neighbours are never removed, and they
    // lie on the bottom edge with the two ends.
    const ring = line([
      ...Array.from({ length: 11 }, (_, i) => v(i, 0, i === 5 ? 40 : 90)),
      ...Array.from({ length: 9 }, (_, i) => v(9 - i, 0.4)),
    ], true);
    const out = simplifyPolyline(ring, 0.5);
    expect(area(out)).toBeGreaterThan(1);
    expect(out.vertices.some((p) => p.x === 5 && p.y === 0 && p.confidence === 40)).toBe(true);
  });

  it('is returned as traced when no lower tolerance leaves an area', () => {
    const flat = line([v(0, 0), v(1, 0), v(2, 0), v(1, 0)], true);
    const out = simplifyPolyline(flat, 0.5);
    expect(out.vertices).toEqual(flat.vertices);
    expect(out.retainedIndices).toEqual([0, 1, 2, 3]);
  });

  it('is counted as simplified less only when its shape differs', () => {
    const style = SIMPLIFYING[2];
    // Weak vertices are never removed, and this ring encloses no area.
    const weak = line([v(0, 0, 40), v(1, 0, 40), v(2, 0, 40)], true);
    expect(styleContourLayer([weak], style[1], style[2]).linesSimplifiedLess).toBe(0);
    expect(styleContourLayer([thinRing], style[1], style[2]).linesSimplifiedLess).toBe(1);
  });

  it('names the source vertices it kept, in order', () => {
    const out = simplifyPolyline(thinRing, 0.5);
    expect(out.retainedIndices).toHaveLength(out.vertices.length);
    expect([...out.retainedIndices].sort((a, b) => a - b)).toEqual(out.retainedIndices);
    out.retainedIndices.forEach((idx, k) => {
      expect([out.vertices[k].x, out.vertices[k].y]).toEqual([thinRing.vertices[idx].x, thinRing.vertices[idx].y]);
    });
  });

  it('is simplified at the full tolerance when that leaves an area', () => {
    const square = line([v(0, 0), v(1, 0.1), v(4, 0), v(4, 4), v(2, 4.1), v(0, 4)], true);
    const out = simplifyPolyline(square, 0.5);
    expect(out.vertices.map((p) => [p.x, p.y])).toEqual([[0, 0], [4, 0], [4, 4], [0, 4]]);
    expect(out.appliedEpsilon).toBe(0.5);
  });
});

describe('lines that would cross after simplification', () => {
  // Simplified alone, the arch becomes its chord, which runs over the end of
  // the post. The arch has a weak-provenance vertex next to its top.
  const arch = line([v(0, 0), v(2, 1.9), v(2.5, 2, 80, 2), v(3, 2.1), v(6, 0)], false, 10);
  const post = line([v(2.6, -3), v(2.6, 1)], false, 11);
  const opts = { cellSizeM: 1, generalizeToleranceCells: 2.5 };

  it('are simplified less, so they do not cross', () => {
    expect(crossingPairs([arch, post]).size).toBe(0);
    for (const generalizeMode of ['uniform', 'terrain-aware'] as const) {
      const out = applyContourShapeStyle([arch, post], 'generalized', { ...opts, generalizeMode });
      expect([...crossingPairs(out)], generalizeMode).toEqual([]);
      expect(out.map((p) => p.value)).toEqual([10, 11]);
    }
  });

  it('keep the confidence, grade and provenance of the lower tolerance', () => {
    const [out] = applyContourShapeStyle([arch, post], 'generalized', opts);
    const [half] = applyContourShapeStyle([arch], 'generalized', { ...opts, generalizeToleranceCells: 1.25 });
    expect(out).toEqual(half);
    expect(out.vertices.every((p) => p.grade === gradeForConfidence(p.confidence))).toBe(true);
    expect(out.vertices.some((p) => p.provBits === 3 && p.confidence === 80)).toBe(true);
  });

  it('take the full tolerance when nothing is in the way', () => {
    const far = line([v(2.6, -30), v(2.6, -20)], false, 11);
    expect(applyContourShapeStyle([arch, far], 'generalized', opts))
      .toEqual([...applyContourShapeStyle([arch], 'generalized', opts), chaikinSmooth(far)]);
    expect(applyContourShapeStyle([arch], 'generalized', opts)[0].vertices).toHaveLength(2);
  });

  it('do not depend on the order of the lines', () => {
    const out = applyContourShapeStyle([arch, post], 'generalized', opts);
    expect(applyContourShapeStyle([post, arch], 'generalized', opts)).toEqual([out[1], out[0]]);
  });

  it('take the full tolerance when they already cross in the source', () => {
    const through = line([v(2.6, -3), v(2.6, 5)], false, 11);
    expect(crossingPairs([arch, through]).size).toBe(1);
    expect(applyContourShapeStyle([arch, through], 'generalized', opts)[0])
      .toEqual(applyContourShapeStyle([arch], 'generalized', opts)[0]);
  });

  it('are simplified less when a line would cross itself', () => {
    // The end of the line comes back under its own arch.
    const hook = line([v(0, 0), v(2, 2), v(4, 2), v(6, 0), v(6, -10), v(3, -10), v(3, 1)]);
    expect(crossingPairs([hook]).size).toBe(0);
    const out = applyContourShapeStyle([hook], 'generalized', opts);
    expect(crossingPairs(out).size).toBe(0);
  });
});

/** The stitched contours of a committed terrain model, at full confidence. */
function committedContours(file: string, intervalM: number): ContourPolyline[] {
  const g = readAsciiSouthUp(`${DIR}/references/${file}`);
  const n = g.z.length;
  const z = Float32Array.from(g.z, (h) => (h === g.nodata ? Number.NaN : h));
  const dtm: DtmGrid = {
    z, cols: g.cols, rows: g.rows, cellSizeM: 1, originH1: 0, originH2: 0,
    confidence: new Float32Array(n).fill(100),
    coverage: Uint8Array.from(z, (h) => (Number.isFinite(h) ? 2 : 0)),
    counts: new Uint32Array(n), interpDistanceCells: new Float32Array(n),
    crs: null, verticalDatum: null, coverageMode: 'full', sourcePointCount: n, analyzedPointCount: n,
  } as unknown as DtmGrid;
  return stitchContourSet(contoursAt(dtm, { intervalM }), 1).flatMap((l) => l.polylines);
}

describe('contours of committed terrain models', () => {
  for (const [file, intervalM] of [['sl-field__published-dtm.asc', 0.1], ['coconino-slope__bincell-dtm.asc', 0.25]] as const) {
    it(`${file} at ${intervalM} m do not cross in any style that simplifies`, () => {
      const source = committedContours(file, intervalM);
      expect(crossingPairs(source).size).toBe(0);
      for (const [name, style, opts] of SIMPLIFYING) {
        const out = applyContourShapeStyle(source, style, { ...opts, cellSizeM: 1 });
        expect(out).toHaveLength(source.length);
        expect([...crossingPairs(out)], name).toEqual([]);
        expect(out.filter((p) => p.closed && !(area(p) > 0)), name).toEqual([]);
      }
    });
  }
});

describe('an analysis with lines simplified less than its style sets', () => {
  const points: Array<{ x: number; y: number; z: number }> = [];
  for (let j = 0; j < 160; j++) {
    for (let i = 0; i < 160; i++) {
      const x = i / 4;
      const y = j / 4;
      points.push({ x, y, z: 6 * Math.sin(x * 0.25) * Math.cos(y * 0.2) + 1.6 * Math.sin(x * 0.6 + y * 0.45) + 0.4 * x });
    }
  }
  const core = computeTerrainCore(points, { cellSizeM: 1, crs: 'EPSG:32610' });
  const steep = contoursFromCore(core, { intervalM: 0.25, shapeStyle: 'generalized', generalizeToleranceCells: 1 });
  const provenance = buildExportProvenance(steep, { generatedAt: new Date(0), verticalUnitToMetres: 1 } as never);
  const steepMethod = methodTag(methodRef('olv.contour.generalize'));

  it('has no crossing between lines of different levels', () => {
    const source = contoursFromCore(core, { intervalM: 0.25, shapeStyle: 'crisp' }).stitched.flatMap((l) => l.polylines);
    const before = crossingPairs(source);
    expect([...crossingPairs(steep.stitched.flatMap((l) => l.polylines))].filter((p) => !before.has(p))).toEqual([]);
    expect(steep.stitched.every((l) => l.polylines.every((p) => p.value === l.value))).toBe(true);
  });

  it('states how many beside the tolerance and the style', () => {
    const total = steep.stitched.reduce((s, l) => s + l.polylines.length, 0);
    const count = steep.generationParams.contourLinesSimplifiedLess!;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(total);
    expect(steep.warnings).toContain(
      `${SIMPLIFIED_LESS_WARNING}: ${count} of ${total}. `
      + 'At full strength a small ring would lose its area, or a line would cross itself or another line.',
    );
    expect(provenanceLines(provenance).some((l) => /^Lines simplified less\s+/.test(l) && l.endsWith(String(count)))).toBe(true);
    expect(provenanceJson(provenance).contourLinesSimplifiedLess).toBe(count);
    const op = processingManifestFromProvenance({ ...provenance, contourMethod: steepMethod }).ops.at(-1)!;
    expect(op.params).toMatchObject({ generalizeToleranceCells: 1, linesSimplifiedLess: count });
    expect(contourStudioDeliverableJson(steep.generationParams, {} as never)).toMatchObject({
      generalizeToleranceCells: 1, contourLinesSimplifiedLess: count,
    });
    const sheet = purposeAppendixContent(
      { generalizeToleranceCells: 1, indexEvery: 5 } as MapSheetPurpose,
      { model: steep.model, provenance } as MapSheetInput,
    );
    expect(sheet.settings.find(([k]) => k === 'Generalization')![1])
      .toBe(`tolerance 1 x cell (Douglas-Peucker); lines simplified less: ${count}`);
  });

  it('says nothing when every line has the strength its style sets', () => {
    for (const shapeStyle of ['smooth', 'crisp'] as const) {
      const r = contoursFromCore(core, { intervalM: 0.25, shapeStyle });
      expect('contourLinesSimplifiedLess' in r.generationParams).toBe(false);
      expect(r.warnings.join(' ')).not.toMatch(/simplified less/);
      const p = buildExportProvenance(r, { generatedAt: new Date(0), verticalUnitToMetres: 1 } as never);
      expect('contourLinesSimplifiedLess' in provenanceJson(p)).toBe(false);
      expect(provenanceLines(p).join(' ')).not.toMatch(/simplified less/);
    }
  });
});
