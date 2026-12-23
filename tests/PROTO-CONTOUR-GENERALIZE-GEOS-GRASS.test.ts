/**
 * Generalized contours against GEOS and GRASS, under
 * validation/protocols/PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.protocol.json.
 *
 * The simplified lines are compared vertex by vertex with OGR Simplify (GEOS)
 * and with v.generalize method=douglas. The exported lines go through
 * styleContourLayer, buildFeatureModel and serializeContours, and are compared
 * with v.generalize method=chaiken: the midpoint of an edge after two
 * corner-cutting passes is a point of the curve GRASS samples. The distance of
 * the exported lines from the input lines is compared with the GEOS distance.
 * That distance is computed here from the export; the app does not show one.
 *
 * The comparisons skip while every reference file is absent and fail when some are. The checks on the
 * input and the planted faults need no reference and always run. The faults use
 * throwaway lines built in this file, none of them a line of the study.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { buildFeatureModel } from '../src/terrain/contour/contourFeatureModel';
import { serializeContours } from '../src/terrain/contour/contourDownload';
import { simplifyPolyline, styleContourLayer } from '../src/terrain/contour/contourShapeStyle';
import type { ContourPolyline } from '../src/terrain/contour/stitchContours';

const ID = 'PROTO-CONTOUR-GENERALIZE-GEOS-GRASS';
const DIR = new URL(`../validation/cross-implementation/${ID}/`, import.meta.url);
const INPUT = new URL(`${ID}.input-lines.json`, DIR);
const PROTOCOL = new URL(`../validation/protocols/${ID}.protocol.json`, import.meta.url);
/** Equal parts per segment at which a distance between two lines is sampled. */
const PARTS = 16;

/**
 * Lines that would cross at the tolerance asked for and are given a lower one.
 * The protocol names them; each is compared with the reference at the lower one.
 */
const LIMITED = [{ scene: 'stream-terrain', line: 'terrain-05', asked: 0.5, given: 0.25 }];

type XY = [number, number];
interface Line { id: string; elevation: number; points: XY[] }
interface Scene { id: string; cellSize: number; origin: XY; lines: Line[] }
interface Case {
  line: string;
  geosDouglas: XY[];
  grassDouglas: XY[];
  grassChaiken: XY[];
  grassChaikenReversed: XY[];
  cornerCut: XY[];
  displacement: { finalToSource: number; sourceToFinal: number; bound: number };
}

const json = <T>(url: URL): T => JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as T;
const input = json<{ tolerancesCells: number[]; scenes: Scene[] }>(INPUT);
const { metrics } = json<{ claims: { metrics: { toleranceAbs: number; minimumComparableCells: number } }[] }>(PROTOCOL).claims[0];
const runs = input.scenes.flatMap((scene) => input.tolerancesCells.map((cells) => ({ scene, cells })));
const referenceUrl = (scene: Scene, cells: number): URL =>
  new URL(`${ID}.reference-${scene.id}-${cells.toFixed(2).replace(/0$/, '').replace('.', 'p')}.json`, DIR);
const absent = runs.filter((r) => !existsSync(fileURLToPath(referenceUrl(r.scene, r.cells))));

const limitedIn = (scene: Scene, cells: number) => LIMITED.filter((l) => l.scene === scene.id && l.asked === cells);
const givenTolerance = (scene: Scene, line: Line, cells: number): number =>
  limitedIn(scene, cells).find((l) => l.line === line.id)?.given ?? cells;

const isClosed = (p: XY[]): boolean => p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1];
const gap = (a: XY, b: XY): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The input lines in the recentred frame the application holds, all on solid ground. */
function layerOf(scene: Scene): ContourPolyline[] {
  return scene.lines.map((l) => {
    const closed = isClosed(l.points);
    return {
      value: l.elevation,
      closed,
      vertices: (closed ? l.points.slice(0, -1) : l.points).map(([x, y]) => ({
        x: x - scene.origin[0], y: y - scene.origin[1], confidence: 100, grade: 'solid' as const, provBits: 1,
      })),
    };
  });
}

/** One simplified line, as offsets from the scene origin, a ring closed. */
function simplified(line: ContourPolyline, tolerance: number): XY[] {
  const out = simplifyPolyline(line, tolerance);
  const pts = out.vertices.map((v): XY => [v.x, v.y]);
  return line.closed ? [...pts, pts[0]] : pts;
}

/** The exported lines of a scene, read back from the native-frame GeoJSON. */
function exported(scene: Scene, toleranceCells: number, style: 'generalized' | 'smooth' = 'generalized'): { lines: XY[][]; simplifiedLess: number } {
  const layer = styleContourLayer(layerOf(scene), style, {
    cellSizeM: scene.cellSize,
    generalizeToleranceCells: toleranceCells,
  });
  const model = buildFeatureModel(
    layer.polylines.map((p) => ({ value: p.value, polylines: [p] })),
    [],
    { crs: null, intervalM: 1, verticalUnitToMetres: 1, contourStyle: style },
  );
  const file = serializeContours(model, 'geojson-native', { worldOrigin: { x: scene.origin[0], y: scene.origin[1] } });
  const { features } = JSON.parse(file.content) as { features: { geometry: { coordinates: number[][] } }[] };
  return {
    lines: features.map((f) => f.geometry.coordinates.map(([x, y]): XY => [x - scene.origin[0], y - scene.origin[1]])),
    simplifiedLess: layer.linesSimplifiedLess,
  };
}

/** Largest distance between two vertex lists, or Infinity when they differ in length. */
function listGap(a: XY[], b: XY[]): number {
  return a.length === b.length ? Math.max(...a.map((p, i) => gap(p, b[i]))) : Infinity;
}

/**
 * Edge midpoints of a line after two passes that lie on the curve GRASS
 * samples: all of a ring, and all but the first two and last two of an open
 * line with two corners or more. An open line with one corner has none.
 */
function curvePoints(line: XY[], closed: boolean): XY[] {
  const mid = line.slice(1).map((q, i): XY => [(line[i][0] + q[0]) / 2, (line[i][1] + q[1]) / 2]);
  if (closed) return mid;
  return mid.length < 9 ? [] : mid.slice(2, -2);
}

/** How far an exported line lies from the GRASS curve at its comparable midpoints, and from the corner rule. */
function curveGaps(line: XY[], closed: boolean, curve: XY[], rule: XY[]): { curve: number; rule: number; points: number } {
  const points = curvePoints(line, closed);
  return {
    curve: Math.max(0, ...points.map((p) => Math.min(...curve.map((q) => gap(p, q))))),
    rule: listGap(line, rule),
    points: points.length,
  };
}

function distanceTo(p: XY, line: XY[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const ux = line[i][0] - ax;
    const uy = line[i][1] - ay;
    const s = ((p[0] - ax) * ux + (p[1] - ay) * uy) / (ux * ux + uy * uy);
    const t = Math.min(1, Math.max(0, s));
    best = Math.min(best, Math.hypot(p[0] - ax - t * ux, p[1] - ay - t * uy));
  }
  return best;
}

function largestDistance(from: XY[], to: XY[]): number {
  let worst = 0;
  for (let i = 1; i < from.length; i++) {
    for (let k = 0; k <= PARTS; k++) {
      const p: XY = [
        from[i - 1][0] + ((from[i][0] - from[i - 1][0]) * k) / PARTS,
        from[i - 1][1] + ((from[i][1] - from[i - 1][1]) * k) / PARTS,
      ];
      worst = Math.max(worst, distanceTo(p, to));
    }
  }
  return worst;
}

describe('input lines of the generalized contour study', () => {
  it.each(runs)('$scene.id at $cells cell: every line gets the tolerance the protocol states and two passes', ({ scene, cells }) => {
    const out = exported(scene, cells);
    expect(out.simplifiedLess).toBe(limitedIn(scene, cells).length);
    expect(out.lines).toHaveLength(scene.lines.length);
    layerOf(scene).forEach((line, i) => {
      const tolerance = givenTolerance(scene, scene.lines[i], cells) * scene.cellSize;
      const s = simplifyPolyline(line, tolerance);
      expect(s.appliedEpsilon).toBe(tolerance);
      const n = s.vertices.length;
      expect(n).toBeGreaterThanOrEqual(3);
      expect(out.lines[i]).toHaveLength(line.closed ? 4 * n + 1 : 4 * n - 6);
    });
  });

  it('supplies the number of positions the protocol requires', () => {
    let positions = 0;
    for (const { scene, cells } of runs) {
      const { lines } = exported(scene, cells);
      layerOf(scene).forEach((line, i) => {
        // The smooth style is given the line simplified at the tolerance asked for.
        const kept = simplified(line, cells * scene.cellSize);
        const n = line.closed ? kept.length - 1 : kept.length;
        const smooth = line.closed ? 4 * n + 1 : 4 * n - 6;
        const midpoints = (vertices: number): number => (line.closed ? vertices - 1 : vertices < 10 ? 0 : vertices - 5);
        positions += 2 * kept.length + smooth + midpoints(smooth) + lines[i].length + midpoints(lines[i].length);
      });
    }
    expect(positions).toBe(metrics.minimumComparableCells);
  });
});

describe('planted faults fail the gate on throwaway lines', () => {
  /** An oval and a wave at a 0.25 m cell. Neither is a line of the study. */
  const throwaway: Scene = {
    id: 'throwaway', cellSize: 0.25, origin: [1000, 2000],
    lines: [
      { id: 'oval', elevation: 1, points: Array.from({ length: 91 }, (_, i): XY => {
        const t = (2 * Math.PI * (i % 90)) / 90;
        return [1012 + 9 * Math.cos(t + 0.2), 2010 + 5 * Math.sin(t + 0.2) + 0.7 * Math.sin(2 * t)];
      }) },
      { id: 'wave', elevation: 2, points: Array.from({ length: 80 }, (_, i): XY => [1030 + 0.31 * i, 2010 + 2.1 * Math.sin(0.21 * i + 0.3)]) },
    ],
  };
  const CELLS = 0.25;
  const TOL = metrics.toleranceAbs;
  const closed = throwaway.lines.map((l) => isClosed(l.points));
  const kept = layerOf(throwaway).map((l) => simplified(l, CELLS * throwaway.cellSize));

  /** Corner cutting written out here, so that one part of it can be made wrong. */
  function cut(line: XY[], ring: boolean, { part = 0.25, passes = 2 } = {}): XY[] {
    let pts = line;
    for (let pass = 0; pass < passes; pass++) {
      const v = ring ? pts.slice(0, -1) : pts;
      const toward = (a: XY, b: XY): XY => [a[0] + part * (b[0] - a[0]), a[1] + part * (b[1] - a[1])];
      const out: XY[] = ring ? [] : [v[0]];
      v.forEach((c, i) => {
        if (!ring && (i === 0 || i === v.length - 1)) return;
        out.push(toward(c, v[(i + v.length - 1) % v.length]), toward(c, v[(i + 1) % v.length]));
      });
      pts = [...out, ring ? out[0] : v[v.length - 1]];
    }
    return pts;
  }

  /**
   * The curve points of one GRASS run, from the formula: one quadratic arc per
   * corner at 0, 1/4, 1/2 and 1. The first arc of an open line starts at the end
   * point, every other arc at the midpoint of its segment.
   */
  function arcs(line: XY[], ring: boolean): XY[] {
    const v = ring ? line.slice(0, -1) : line;
    const n = v.length;
    const mid = (a: XY, b: XY): XY => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return v.flatMap((c, i) => {
      if (!ring && (i === 0 || i === n - 1)) return [];
      const a = !ring && i === 1 ? v[0] : mid(v[(i + n - 1) % n], c);
      const b = mid(c, v[(i + 1) % n]);
      return [0, 0.25, 0.5, 1].map((t): XY => [0, 1].map((k) =>
        (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * c[k] + t ** 2 * b[k]) as XY);
    });
  }
  /** Both runs of the study: the line in its own vertex order and in reverse. */
  const curveOf = (line: XY[], ring: boolean): XY[] => [...arcs(line, ring), ...arcs([...line].reverse(), ring)];

  const gapsOf = (lines: XY[][]) => lines.map((line, i) => curveGaps(line, closed[i], curveOf(kept[i], closed[i]), cut(kept[i], closed[i])));

  it('the right export passes', () => {
    const { lines, simplifiedLess } = exported(throwaway, CELLS);
    expect(simplifiedLess).toBe(0);
    for (const g of gapsOf(lines)) {
      expect(g.points).toBeGreaterThan(0);
      expect(g.curve).toBeLessThanOrEqual(TOL);
      expect(g.rule).toBeLessThanOrEqual(TOL);
    }
  });

  it('a cut at a third of the segment', () => {
    for (const g of gapsOf(kept.map((l, i) => cut(l, closed[i], { part: 1 / 3 })))) {
      expect(g.curve).toBeGreaterThan(2 * TOL);
      expect(g.rule).toBeGreaterThan(2 * TOL);
    }
  });

  it('one pass where two are stated, which the curve does not show and the vertex count does', () => {
    for (const g of gapsOf(kept.map((l, i) => cut(l, closed[i], { passes: 1 })))) {
      expect(g.points).toBeGreaterThan(0);
      expect(g.curve).toBeLessThanOrEqual(TOL);
      expect(g.rule).toBe(Infinity);
    }
  });

  it('the tolerance taken in metres where it is stated in cells', () => {
    layerOf(throwaway).forEach((line, i) => {
      expect(listGap(simplified(line, CELLS), kept[i])).toBeGreaterThan(2 * TOL);
    });
    for (const g of gapsOf(exported(throwaway, CELLS / throwaway.cellSize).lines)) {
      expect(g.curve).toBeGreaterThan(2 * TOL);
      expect(g.rule).toBeGreaterThan(2 * TOL);
    }
  });

  it('the first vertex of a ring left uncut', () => {
    const ring = closed.indexOf(true);
    const g = curveGaps(cut(kept[ring], false), true, curveOf(kept[ring], true), cut(kept[ring], true));
    expect(g.curve).toBeGreaterThan(2 * TOL);
    expect(g.rule).toBeGreaterThan(2 * TOL);
  });
});

describe('generalized contours against GEOS and GRASS', () => {
  const compare = it.skipIf(absent.length === runs.length);
  const why = absent.length === runs.length ? ` (skipped: ${absent.length} reference files absent)` : '';
  let compared = 0;

  const inputSha256 = createHash('sha256').update(readFileSync(fileURLToPath(INPUT))).digest('hex');
  const casesOf = (scene: Scene, toleranceOf: (line: Line) => number): Case[] =>
    scene.lines.map((l) => {
      const ref = json<{ frozenCommit: string | null; inputSha256: string; cases: Case[] }>(referenceUrl(scene, toleranceOf(l)));
      expect(ref.frozenCommit).toMatch(/^[0-9a-f]{40}$/);
      expect(ref.inputSha256).toBe(inputSha256);
      return ref.cases.find((c) => c.line === l.id)!;
    });

  const compareCurve = (line: XY[], closed: boolean, ref: Case): void => {
    const g = curveGaps(line, closed, [...ref.grassChaiken, ...ref.grassChaikenReversed], ref.cornerCut);
    expect(g.curve, ref.line).toBeLessThanOrEqual(metrics.toleranceAbs);
    expect(g.rule, `${ref.line} corner rule`).toBeLessThanOrEqual(metrics.toleranceAbs);
    compared += g.points + line.length;
  };

  for (const { scene, cells } of runs) {
    const name = `${scene.id} at ${cells} cell`;
    const exportedCases = (): Case[] => casesOf(scene, (l) => givenTolerance(scene, l, cells));

    compare(`${name}: simplification keeps the vertices GEOS and GRASS keep${why}`, () => {
      casesOf(scene, () => cells).forEach((ref, i) => {
        const ours = simplified(layerOf(scene)[i], cells * scene.cellSize);
        expect(listGap(ours, ref.geosDouglas), `${ref.line} GEOS`).toBeLessThanOrEqual(metrics.toleranceAbs);
        expect(listGap(ours, ref.grassDouglas), `${ref.line} GRASS`).toBeLessThanOrEqual(metrics.toleranceAbs);
        compared += 2 * ours.length;
      });
    });

    compare(`${name}: exported lines follow the GRASS chaiken curve${why}`, () => {
      const { lines } = exported(scene, cells);
      exportedCases().forEach((ref, i) => {
        compareCurve(lines[i], isClosed(scene.lines[i].points), ref);
      });
    });

    compare(`${name}: the smooth style rounds the GEOS lines the same way${why}`, () => {
      const refs = casesOf(scene, () => cells);
      const [ox, oy] = scene.origin;
      const kept = scene.lines.map((l, i) => ({ ...l, points: refs[i].geosDouglas.map(([x, y]): XY => [x + ox, y + oy]) }));
      const { lines } = exported({ ...scene, lines: kept }, cells, 'smooth');
      refs.forEach((ref, i) => {
        compareCurve(lines[i], isClosed(scene.lines[i].points), ref);
      });
    });

    compare(`${name}: displacement from the input lines matches GEOS and its bound${why}`, () => {
      const { lines } = exported(scene, cells);
      exportedCases().forEach((ref, i) => {
        const source = scene.lines[i].points.map(([x, y]): XY => [x - scene.origin[0], y - scene.origin[1]]);
        const ours = {
          finalToSource: largestDistance(lines[i], source),
          sourceToFinal: largestDistance(source, lines[i]),
        };
        for (const way of ['finalToSource', 'sourceToFinal'] as const) {
          expect(Math.abs(ours[way] - ref.displacement[way]), `${ref.line} ${way}`).toBeLessThanOrEqual(metrics.toleranceAbs);
          expect(ours[way], `${ref.line} ${way} bound`).toBeLessThanOrEqual(ref.displacement.bound + metrics.toleranceAbs);
        }
      });
    });
  }

  compare(`compares the number of positions the protocol requires${why}`, () => {
    expect(compared).toBeGreaterThanOrEqual(metrics.minimumComparableCells);
  });
});
