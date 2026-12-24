/** What a line of sight says and draws. */
import { describe, expect, it } from 'vitest';
import {
  boundsWithSightline, clearanceText, drawSightline, MAX_INTERVAL_ROWS, sightlineHeadline, sightlineIntervalRows, sightlineLegendLines, sightlineRows, type Sightline,
} from '../src/render/measure/profileSightlineDisplay';
import { SUPPORT_MEASURED, SUPPORT_MISSING, traceVisibility, type VisibilityRequest } from '../src/terrain/profileVisibility';

function sight(z: readonly (number | null)[], over: Partial<Sightline> = {}, request: Partial<VisibilityRequest> = {}): Sightline {
  const trace = traceVisibility({
    surface: {
      cols: z.length, rows: 1, cellSize: 1, originX: 0, originY: 0, horizontalToMetres: 1, verticalToMetres: 1,
      heights: Float32Array.from(z, (v) => v ?? 0), support: Uint8Array.from(z, (v) => (v === null ? SUPPORT_MISSING : SUPPORT_MEASURED)),
    },
    start: { x: 0.5, y: 0.5, baseM: 100, offsetM: 2 }, end: { x: z.length - 0.5, y: 0.5, baseM: 100, offsetM: 2 }, ...request,
  });
  return {
    trace, horizontalToMetres: 1, verticalToMetres: 1, datum: 0, onDatum: true, cellM: 1, limit: null, endLimits: [], notes: [], obstruction: 'bare-earth',
    observer: { surface: 'bare-earth', baseM: 100, offsetM: 2 }, target: { surface: 'bare-earth', baseM: 100, offsetM: 2 }, ...over,
  };
}
const value = (s: Sightline, label: string): string | undefined => sightlineRows(s).find((r) => r.label === label)?.value;

describe('the text', () => {
  it('states each result', () => {
    expect(sightlineHeadline(sight([100, 100, 100]))).toBe('Clear. Every cell on the line is measured and below the ray. The lowest clearance is +2.0000 m.');
    expect(sightlineHeadline(sight([100, 103, 100]))).toBe('Blocked. The first cell above the ray is entered 50.000 cm from the start, with a clearance of −1.0000 m.');
    expect(sightlineHeadline(sight([100, 102, 100]))).toBe('Grazing. The ray touches the surface and no cell rises above it.');
    expect(sightlineHeadline(sight([100, null, 100]))).toBe('Unknown. No measured cell is above the ray, but part of the line has no measured height.');
    expect(sightlineHeadline(sight([100, 100, 100], { limit: 'the file is truncated, so returns are missing' }, { surfaceLimited: true })))
      .toBe('Unknown. No cell read is above the ray, but the file is truncated, so returns are missing.');
    expect(sightlineHeadline(sight([100, 100, 100], {}, { cellCap: 2 }))).toMatch(/^Unknown\. The line crosses more than 1,000,000 cells/);
    expect(sightlineHeadline(sight([100, 103, 100], {}, { cellCap: 2 }))).toMatch(/Only the first 1,000,000 cells were read\.$/);
    const start = { x: 0.5, y: 0.5, baseM: null, offsetM: 2 };
    expect(sightlineHeadline(sight([100, 100], {}, { start }))).toBe('Unknown. There is no measured bare earth height under the start of the line.');
    expect(sightlineHeadline(sight([100, 100], { target: { surface: 'top', baseM: null, offsetM: 2 } }, { end: { ...start, x: 1.5 } })))
      .toBe('Unknown. There is no measured top surface height under the end of the line.');
  });

  it('names a blocker the first confirmed one when a cell before it was not measured', () => {
    // Ten cells at 100 m, the fourth not measured and the eighth at 103 m.
    const z = [100, 100, 100, null, 100, 100, 100, 103, 100, 100];
    const s = sight(z);
    expect(sightlineHeadline(s)).toBe('Blocked. The first confirmed cell above the ray is entered 6.5000 m from the start, with a clearance of −1.0000 m. Part of the line has no measured height.');
    expect(value(s, 'First confirmed blocker')).toMatch(/^cell from 6\.5000 m to 7\.5000 m/);
    expect(value(s, 'First blocker')).toBeUndefined();
    // Past the blocker, an unmeasured cell leaves it the first one.
    const after = sight([...z].reverse());
    expect(sightlineHeadline(after)).toBe('Blocked. The first cell above the ray is entered 1.5000 m from the start, with a clearance of −1.0000 m. Part of the line has no measured height.');
    expect(value(after, 'First blocker')).toMatch(/^cell from 1\.5000 m to 2\.5000 m/);
  });

  it('every result states which returns the grid leaves out, in the panel and in the image', () => {
    const limit = 'the terrain was analysed under a clip box, which leaves returns out';
    const said = 'The terrain was analysed under a clip box, which leaves returns out.';
    const limited = { surfaceLimited: true };
    const noBase = { x: 0.5, y: 0.5, baseM: null, offsetM: 2 };
    const results = [
      sight([100, 103, 100], { limit }, limited), sight([100, null, 100], { limit }, limited),
      sight([100, 100, 100], { limit }, { ...limited, start: noBase }), sight([100, 100, 100], { limit }, { ...limited, cellCap: 2 }),
    ];
    expect(results.map((s) => [s.trace.status, s.trace.reason])).toEqual([['blocked', null], ['unknown', 'gap'], ['unknown', 'start-base'], ['unknown', 'cap']]);
    for (const s of results) {
      expect(sightlineHeadline(s).endsWith(` ${said}`)).toBe(true);
      expect(sightlineLegendLines(s)[0]).toContain(said);
    }
    expect(sightlineHeadline(results[0]!)).toMatch(/^Blocked\. The first confirmed cell above the ray/);
    // The result that is unknown for this reason says it once.
    expect(sightlineHeadline(sight([100, 100, 100], { limit }, limited))).toBe(`Unknown. No cell read is above the ray, but ${limit}.`);
  });

  it('a ray that may start too low is not called blocked, and the text says why', () => {
    const endLimits = ['the top surface was built from a sample of the points, so a higher return may be missing'];
    const tail = ' but an end of the line stands on the top surface, so the ray may be too low. The top surface was built from a sample of the points, so a higher return may be missing.';
    const blocked = sight([100, 103, 100], { endLimits }, { baseMayBeLow: true });
    expect(sightlineHeadline(blocked)).toBe(`Unknown. A cell read is above the ray,${tail}`);
    expect(value(blocked, 'First cell above the ray')).toMatch(/clearance −1\.0000 m$/);
    expect(sightlineHeadline(sight([100, 102, 100], { endLimits }, { baseMayBeLow: true }))).toBe(`Unknown. The ray touches the surface,${tail}`);
    expect(sightlineHeadline(sight([100, 100, 100], { endLimits }, { baseMayBeLow: true })))
      .toBe('Clear. Every cell on the line is measured and below the ray. The lowest clearance is +2.0000 m. The top surface was built from a sample of the points, so a higher return may be missing.');
  });

  it('a true tie that 32-bit heights cannot hold is said to be a possible tie', () => {
    const seen = new Set<string>();
    for (let k = 0; k < 1000; k++) {
      const ground = 100 + k / 100;
      const z = Float32Array.of(ground, ground + 1.7, ground);
      const end = (x: number) => ({ x, y: 0.5, baseM: z[0]!, offsetM: 1.7 });
      const s = sight([...z], {}, { start: end(0.5), end: end(2.5) });
      const text = sightlineHeadline({ ...s, observer: { ...s.observer, baseM: z[0]! }, target: { ...s.target, baseM: z[0]! } });
      seen.add(s.trace.status);
      if (s.trace.status !== 'grazing') expect(text, `${ground}`).toContain('That is within the step the grid’s heights are stored in, so it may be a tie.');
    }
    expect([...seen].sort()).toEqual(['blocked', 'clear']);
    expect(sightlineHeadline(sight([100, 101.9999, 100]))).not.toContain('may be a tie');
  });

  it('lists every interval with its distances, state and lowest clearance', () => {
    expect(sightlineIntervalRows(sight([100, 100, null, 103, 100, 100]))).toEqual([
      { label: '0.0000 m to 1.5000 m', value: 'Clear, lowest clearance +2.0000 m' },
      { label: '1.5000 m to 2.5000 m', value: 'Unknown: no measured height' },
      { label: '2.5000 m to 3.5000 m', value: 'Blocked, lowest clearance −1.0000 m' },
      { label: '3.5000 m to 5.0000 m', value: 'Clear, lowest clearance +2.0000 m' },
    ]);
  });

  it('counts the intervals past the limit', () => {
    const rows = sightlineIntervalRows(sight(Array.from({ length: 241 }, (_, i) => (i % 2 === 1 ? 103 : 100))));
    expect(rows).toHaveLength(MAX_INTERVAL_ROWS + 1);
    expect(rows.at(-1)).toEqual({ label: 'More intervals', value: '141 not listed' });
  });

  it('names both ends, the surface of each, the cell size and what is left out', () => {
    const s = sight([100, 103, 100], { datum: 7, obstruction: 'top', target: { surface: 'top', baseM: 100, offsetM: 2 }, notes: ['n'] });
    expect(value(s, 'Observer, start of the line')).toBe('2.0000 m above bare earth at 107.00 m');
    expect(value(s, 'Target, end of the line')).toBe('2.0000 m above top surface at 107.00 m');
    expect(value(s, 'Obstruction surface')).toBe('top surface, highest return of each cell');
    expect(value(s, 'First blocker')).toBe('cell from 0.5000 m to 1.5000 m, height 110.00 m, clearance −1.0000 m');
    expect(value(s, 'Line')).toBe('2.0000 m, 3 cells read');
    expect(value(s, 'Surface')).toBe('n');
    expect(value(s, 'Model')).toBe('straight line, one height per 1.0000 m grid cell. Earth curvature, refraction and detail smaller than a cell are left out');
    expect(value(s, 'Status')).toMatch(/^Experimental\./);
    expect(value(s, 'Elevations')).toBeUndefined();
    expect(value({ ...s, onDatum: false }, 'Elevations')).toMatch(/scene’s own frame/);
    expect(value(sight([100, 100], { observer: { surface: 'bare-earth', baseM: null, offsetM: 2 } }), 'Observer, start of the line')).toBe('no measured bare earth height here');
  });

  it('prints feet for an imperial reader', () => {
    expect(clearanceText(-1, { system: 'imperial', foot: 'us' })).toBe('−3.2808 US ft');
    expect(clearanceText(0)).toBe('0.0 cm');
  });

  it('the image legend names it experimental and carries the same rows', () => {
    const s = sight([100, 103, 100]);
    const lines = sightlineLegendLines(s);
    expect(lines[0]).toMatch(/^Line of sight \(experimental\): Blocked\./);
    expect(lines.join('\n')).toContain('Blocked, lowest clearance −1.0000 m');
    expect(lines.join('\n')).toContain('Earth curvature, refraction and detail smaller than a cell are left out');
  });
});

describe('the drawing', () => {
  function recorder() {
    const log = { moves: [] as [number, number][], lines: [] as [number, number][], strokes: [] as string[], dashes: [] as number[][], texts: [] as string[] };
    const ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 0, globalAlpha: 1, font: '', textAlign: '', textBaseline: '',
      setTransform: () => {}, clearRect: () => {}, fillRect: () => {}, beginPath: () => {},
      moveTo: (x: number, y: number) => { log.moves.push([x, y]); }, lineTo: (x: number, y: number) => { log.lines.push([x, y]); },
      stroke: () => { log.strokes.push(ctx.strokeStyle); }, setLineDash: (d: number[]) => { log.dashes.push(d); },
      fillText: (t: string) => { log.texts.push(t); }, measureText: (t: string) => ({ width: t.length * 6 }),
    };
    return { log, ctx };
  }
  const viewport = { width: 500, height: 200, devicePixelRatio: 1 };
  /** 100 px per unit of distance, 10 px per unit of height, height 100 at the foot. */
  const view = { centreChainage: 2.5, centreHeight: 110, pxPerChainage: 100, pxPerHeight: 10 };

  it('draws the surface steps, then the ray with a style and a name per interval', () => {
    const { log, ctx } = recorder();
    drawSightline(ctx as never, sight([100, 100, null, 103, 100, 100]), view, viewport);
    expect(log.texts).toEqual(['Clear', 'Unknown', 'Blocked', 'Clear']);
    expect(log.strokes).toHaveLength(5);
    expect(new Set(log.strokes.slice(1)).size).toBe(3);
    // The surface starts at height 100; the ray at 102, 20 px above it.
    expect(log.moves[0]).toEqual([0, 200]);
    expect(log.moves).toContainEqual([0, 180]);
    expect(log.lines.at(-1)).toEqual([500, 180]);
    expect(log.dashes).toContainEqual([8, 5]);
  });

  it('leaves a gap in the surface where nothing was measured', () => {
    const { log, ctx } = recorder();
    drawSightline(ctx as never, sight([100, null, 100]), view, viewport);
    const surfaceEnds = log.lines.slice(0, 2).map((p) => p[0]);
    expect(surfaceEnds).toEqual([50, 200]);
  });

  it('draws no ray when an end has no base, and no labels without a text context', () => {
    const { log, ctx } = recorder();
    drawSightline(ctx as never, sight([100, 100], {}, { start: { x: 0.5, y: 0.5, baseM: null, offsetM: 2 } }), view, viewport);
    expect(log.strokes).toHaveLength(1);
    const plain = recorder();
    drawSightline({ ...plain.ctx, fillText: undefined } as never, sight([100, 100]), view, viewport);
    expect(plain.log.texts).toEqual([]);
  });

  it('the plot extent holds the ray and the surface, and is unchanged without one', () => {
    const b = { minChainage: 1, maxChainage: 2, minHeight: 100, maxHeight: 101 };
    expect(boundsWithSightline(b, null)).toBe(b);
    expect(boundsWithSightline(b, sight([100, 100, 104, 100], { datum: 5 }))).toEqual({ minChainage: 0, maxChainage: 3, minHeight: 100, maxHeight: 109 });
  });
});
