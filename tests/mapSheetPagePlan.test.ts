/**
 * mapSheetPagePlan.test.ts: where the map and its blocks go on sheet one of
 * the Light and Dark contour map sheet. The frame takes the full text width,
 * the map fills it at a scale rounded to two significant figures, and the
 * blocks go under it or beside it, whichever leaves the larger map.
 */
import { describe, it, expect } from 'vitest';
import {
  MAP_PAGE, flowBlocks, largerMapOrientation, leastColumnHeight, mapArea, planMapPage, type MapPagePlan, type PlanBlock,
} from '../src/terrain/contour/mapSheetPagePlan';
import { conventionalScaleDenominator, mapScaleRatio, ptPerWorldAtScale } from '../src/terrain/contour/mapSheetLayout';
import {
  SERIES_DEFAULT_BUDGET, estimateSeriesBytes, padExtent, planSeries, requiredDenominator,
  type SeriesItemFacts, type SeriesPlan, type SeriesPlanOutcome, type SeriesPlanSpec,
} from '../src/terrain/contour/mapSheetSeriesPlan';

const PAPER = { letter: [612, 792], a4: [595.28, 841.89], a3: [841.89, 1190.55] } as const;
const MM = 25.4 / 72;

/**
 * Blocks the size of the sheet's own: a title that wraps in a narrow column, a
 * notice, a legend of ten rows and the scale. A narrower column is taller.
 */
const BLOCKS: PlanBlock[] = [
  { id: 'header', height: (w, k) => (w < 200 ? 90 : 62) * k },
  { id: 'notice', height: (w, k) => Math.ceil(520 / w) * 11.9 * k },
  { id: 'legend', height: (w, k) => (24 + 10 * 15.3 + (w < 175 ? 21 : 0)) * k },
  { id: 'scale', height: (_w, k) => 68 * k },
];

function plan(sheet: keyof typeof PAPER, orientation: 'portrait' | 'landscape', w: number, h: number, blocks = BLOCKS, unit: number | null = 1): MapPagePlan {
  const [a, b] = PAPER[sheet];
  const [PW, PH] = orientation === 'portrait' ? [a, b] : [b, a];
  return planMapPage({ PW, PH, extent: { w, h }, blocks, worldUnitToMetres: unit });
}
const share = (p: MapPagePlan, sheet: keyof typeof PAPER): number => (p.map.w * p.map.h) / (PAPER[sheet][0] * PAPER[sheet][1]);

describe('conventional scales', () => {
  it('rounds the fit denominator up to two significant figures', () => {
    const cases: Array<[number, number]> = [
      [5528, 5600], [12967, 13000], [1080, 1100], [5389, 5400], [5000, 5000], [5000.0000001, 5000], [5001, 5100], [1, 1], [0.8, 0.8],
      [101, 110], [126, 130], [7501, 7600], [99999, 100000], [240, 240], [0.031, 0.031], [0.0312, 0.032], [1250000, 1300000], [10001, 11000],
    ];
    for (const [fit, want] of cases) expect(conventionalScaleDenominator(fit), String(fit)).toBeCloseTo(want, 9);
    for (const bad of [0, -5, Number.NaN, Infinity]) expect(conventionalScaleDenominator(bad)).toBe(0);
  });

  it('the page scale of a denominator reads back as that denominator, in metres and in feet', () => {
    for (const n of [500, 1250, 6000, 75000]) {
      for (const unit of [1, 0.3048, 1200 / 3937]) expect(mapScaleRatio(ptPerWorldAtScale(n, unit), unit)).toBeCloseTo(n, 6);
    }
    expect(ptPerWorldAtScale(0)).toBe(0);
  });
});

describe('sheet one', () => {
  const EXTENTS: Record<string, [number, number]> = { square: [1000, 1000], wide: [2000, 1000], tall: [1000, 2000] };

  it('draws the map at the rounded scale, filling a frame as wide as the text', () => {
    for (const sheet of ['letter', 'a4', 'a3'] as const) for (const orientation of ['portrait', 'landscape'] as const) {
      for (const [name, [w, h]] of Object.entries({ ...EXTENTS, long: [3000, 1000], thin: [37, 1900] })) {
        const p = plan(sheet, orientation, w, h);
        const [a, b] = PAPER[sheet];
        const [PW] = orientation === 'portrait' ? [a, b] : [b, a];
        const at = `${sheet} ${orientation} ${name}`;
        expect(p.fits, at).toBe(true);
        expect(p.denominator, at).toBe(conventionalScaleDenominator(mapScaleRatio(p.fitScale)));
        expect(mapScaleRatio(p.scale), at).toBeCloseTo(p.denominator!, 6);
        expect(p.scale, at).toBeLessThanOrEqual(p.fitScale + 1e-12);
        // The frame's left edge is the left margin; in a strip its right edge is the right margin.
        expect(p.frame.x, at).toBeCloseTo(MAP_PAGE.margin, 9);
        if (p.arrangement === 'strip') expect(p.frame.x + p.frame.w, at).toBeCloseTo(PW - MAP_PAGE.margin, 9);
        // The map window is the frame less its clear band; the data sits at the scale, centred in it.
        expect(p.frame.w - p.inner.w, at).toBeCloseTo(2 * MAP_PAGE.pad, 9);
        expect(p.frame.h - p.inner.h, at).toBeCloseTo(2 * MAP_PAGE.pad, 9);
        expect(p.map.w, at).toBeCloseTo(w * p.scale, 6);
        expect(p.map.h, at).toBeCloseTo(h * p.scale, 6);
        expect(p.map.x - p.inner.x, at).toBeCloseTo(p.inner.x + p.inner.w - (p.map.x + p.map.w), 6);
        expect(p.map.y - p.inner.y, at).toBeCloseTo(p.inner.y + p.inner.h - (p.map.y + p.map.h), 6);
        expect(p.map.x, at).toBeGreaterThanOrEqual(p.inner.x - 1e-6);
        expect(p.map.y, at).toBeGreaterThanOrEqual(p.inner.y - 1e-6);
        // The window is widened by fit over scale; across as well, or more where the height was capped.
        const wx = p.inner.w / p.map.w, wy = p.inner.h / p.map.h;
        expect(wy, at).toBeCloseTo(p.fitScale / p.scale, 6);
        expect(wx, at).toBeGreaterThanOrEqual(wy - 1e-6);
      }
    }
  });

  it('the frame is only as tall as the extent needs at the full width', () => {
    const p = plan('letter', 'portrait', 2000, 1000);
    expect(p.inner.h / p.inner.w).toBeCloseTo(1000 / 2000, 6);
  });

  it('a square extent takes at least 40% of a Letter or A4 portrait page, 150 mm or more on a side', () => {
    for (const sheet of ['letter', 'a4'] as const) {
      const p = plan(sheet, 'portrait', 1000, 1000);
      expect(p.denominator! / 100).toBe(Math.round(p.denominator! / 100));
      expect(share(p, sheet)).toBeGreaterThanOrEqual(0.4);
      expect(Math.min(p.inner.w, p.inner.h) * MM).toBeGreaterThanOrEqual(150);
    }
  });

  it('the map is the largest element: larger than any block for an extent up to twice as long as wide, and larger than all blocks together in the better orientation', () => {
    const blockAreas = (p: MapPagePlan): number[] => p.placed.map((b) => b.panel.w * BLOCKS.find((x) => x.id === b.id)!.height(b.panel.w, p.k));
    const mapArea = (p: MapPagePlan): number => p.map.w * p.map.h;
    for (const sheet of ['letter', 'a4', 'a3'] as const) {
      for (const [w, h] of [...Object.values(EXTENTS), [3000, 1000], [1000, 3000], [37, 1900], [87.3, 61.2]] as Array<[number, number]>) {
        const both = (['portrait', 'landscape'] as const).map((o) => plan(sheet, o, w, h));
        for (const p of both) {
          expect(p.fits).toBe(true);
          if (Math.max(w, h) / Math.min(w, h) <= 2) expect(mapArea(p), `${sheet} ${w}x${h}`).toBeGreaterThan(Math.max(...blockAreas(p)));
        }
        const best = both[largerMapOrientation(both[0]!, both[1]!) === 'portrait' ? 0 : 1]!;
        if (Math.max(w, h) / Math.min(w, h) <= 3) expect(mapArea(best), `${sheet} ${w}x${h} auto`).toBeGreaterThan(blockAreas(best).reduce((a, x) => a + x, 0));
      }
    }
  });

  it('puts the blocks under a wide map and beside a tall one', () => {
    expect(plan('letter', 'portrait', 2000, 1000).arrangement).toBe('strip');
    expect(plan('letter', 'portrait', 1000, 2000).arrangement).toBe('column');
    expect(plan('letter', 'landscape', 1000, 1000).arrangement).toBe('column');
    expect(plan('letter', 'portrait', 1000, 1000).arrangement).toBe('strip');
  });

  it('places every block once, inside the page and clear of the map and of each other', () => {
    for (const sheet of ['letter', 'a4', 'a3'] as const) for (const orientation of ['portrait', 'landscape'] as const) {
      for (const [w, h] of Object.values(EXTENTS)) {
        const [a, b] = PAPER[sheet];
        const [PW, PH] = orientation === 'portrait' ? [a, b] : [b, a];
        const p = plan(sheet, orientation, w, h);
        expect(p.placed.map((x) => x.id).sort()).toEqual(['header', 'legend', 'notice', 'scale']);
        const rects = p.placed.map((x) => {
          const hgt = BLOCKS.find((q) => q.id === x.id)!.height(x.panel.w, p.k);
          return { id: x.id, x0: x.panel.x, x1: x.panel.x + x.panel.w, y0: x.y - hgt, y1: x.y };
        });
        const at = `${sheet} ${orientation} ${w}x${h}`;
        for (const r of rects) {
          expect(r.x0, at).toBeGreaterThanOrEqual(MAP_PAGE.margin - 1e-6);
          expect(r.x1, at).toBeLessThanOrEqual(PW - MAP_PAGE.margin + 1e-6);
          expect(r.y0, at).toBeGreaterThanOrEqual(MAP_PAGE.margin + MAP_PAGE.footer - 1e-6);
          expect(r.y1, at).toBeLessThanOrEqual(PH - MAP_PAGE.margin + 1e-6);
          // Clear of the frame; its coordinate labels are inside it.
          const f = { x0: p.frame.x, x1: p.frame.x + p.frame.w, y0: p.frame.y, y1: p.frame.y + p.frame.h };
          expect(r.x1 <= f.x0 || r.x0 >= f.x1 || r.y1 <= f.y0 || r.y0 >= f.y1, `${at} ${r.id} over the map`).toBe(true);
        }
        for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
          const r = rects[i]!, q = rects[j]!;
          expect(r.x1 <= q.x0 || q.x1 <= r.x0 || r.y1 <= q.y0 + 1e-6 || q.y1 <= r.y0 + 1e-6, `${at} ${r.id} over ${q.id}`).toBe(true);
        }
        // The frame starts on the left margin and stays on the page.
        expect(p.frame.x).toBeCloseTo(MAP_PAGE.margin, 9);
        expect(p.frame.x + p.frame.w).toBeLessThanOrEqual(PW - MAP_PAGE.margin + 1e-6);
        expect(p.frame.y + p.frame.h).toBeCloseTo(PH - MAP_PAGE.margin, 6);
        // The blocks span the text width: the first column on the left margin or one gutter right of the frame,
        // the last ending on the right margin, with equal gutters.
        const xs = [...new Set(p.placed.map((x) => x.panel.x))].sort((m, n) => m - n);
        const panelW = p.placed[0]!.panel.w;
        expect(xs[xs.length - 1]! + panelW, at).toBeCloseTo(PW - MAP_PAGE.margin, 9);
        if (p.arrangement === 'strip') {
          expect(xs[0], at).toBeCloseTo(MAP_PAGE.margin, 9);
          for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]! - panelW, at).toBeCloseTo(MAP_PAGE.gutter, 9);
        } else {
          expect(xs[0]! - (p.frame.x + p.frame.w), at).toBeCloseTo(MAP_PAGE.gutter, 9);
        }
      }
    }
  });

  it('a strip breaks its columns evenly instead of filling the first one', () => {
    const p = plan('letter', 'portrait', 2000, 1000);
    expect(p.columns).toBeGreaterThan(1);
    expect(new Set(p.placed.map((x) => x.panel.x)).size).toBe(p.columns);
  });

  it('an optional block that would shrink the map can be told apart: the plan with it has a smaller map', () => {
    const tall: PlanBlock = { id: 'ramp', height: () => 400 };
    const without = plan('letter', 'portrait', 1000, 1000);
    const withIt = plan('letter', 'portrait', 1000, 1000, [...BLOCKS, tall]);
    expect(withIt.map.w * withIt.map.h).toBeLessThan(without.map.w * without.map.h);
    const small: PlanBlock = { id: 'ramp', height: () => 20 };
    const same = plan('letter', 'portrait', 1000, 1000, [...BLOCKS, small]);
    expect(same.map.w).toBeCloseTo(without.map.w, 6);
  });

  it('with no known unit the map fills its space and states no denominator', () => {
    const p = plan('letter', 'portrait', 1000, 1000, BLOCKS, null);
    expect(p.denominator).toBeNull();
    expect(p.scale).toBe(p.fitScale);
    expect(p.map.w).toBeGreaterThan(plan('letter', 'portrait', 1000, 1000).map.w);
    expect(p.map.w).toBeCloseTo(Math.min(p.inner.w, p.inner.h), 6);
  });

  it('with no extent the frame takes the space, and blocks that fit nowhere are still all placed', () => {
    const none = planMapPage({ PW: 612, PH: 792, extent: null, blocks: BLOCKS, worldUnitToMetres: 1 });
    expect(none.scale).toBe(0);
    expect(none.fits).toBe(true);
    const huge: PlanBlock[] = BLOCKS.map((b) => ({ id: b.id, height: () => 900 }));
    const over = plan('letter', 'portrait', 1000, 1000, huge);
    expect(over.fits).toBe(false);
    expect(over.placed.map((x) => x.id)).toEqual(['header', 'notice', 'legend', 'scale']);
    expect(over.inner.w).toBeGreaterThan(72);
  });

  it('what the rounded scale costs against fit-to-frame is at most an eleventh of the side', () => {
    let worst = 1;
    for (let side = 40; side < 60000; side *= 1.037) {
      const p = plan('a4', 'portrait', side, side);
      worst = Math.min(worst, p.scale / p.fitScale);
      expect(p.scale / p.fitScale, String(side)).toBeGreaterThanOrEqual(10 / 11 - 1e-9);
      expect(p.scale / p.fitScale).toBeLessThanOrEqual(1 + 1e-12);
    }
    expect(worst).toBeLessThan(0.92);
  });
});

describe('Auto orientation', () => {
  it('turns the page to the larger map, and stays portrait on a tie', () => {
    const pick = (w: number, h: number) => largerMapOrientation(plan('letter', 'portrait', w, h), plan('letter', 'landscape', w, h));
    expect(pick(2000, 1000)).toBe('landscape');
    expect(pick(1000, 2000)).toBe('portrait');
    const [p, l] = [plan('letter', 'portrait', 1000, 1000), plan('letter', 'landscape', 1000, 1000)];
    expect(pick(1000, 1000)).toBe(mapArea(l) > mapArea(p) + 0.5 ? 'landscape' : 'portrait');
    expect(largerMapOrientation(p, p)).toBe('portrait');
  });
});

describe('column flow', () => {
  const b = (id: string, h: number): PlanBlock => ({ id, height: () => h });
  it('the least height is the shortest at which every block has a place', () => {
    const blocks = [b('a', 100), b('b', 40), b('c', 40), b('d', 90)];
    expect(leastColumnHeight(blocks, 1, 200, 1)).toBe(100 + 40 + 40 + 90 + 3 * MAP_PAGE.gap);
    expect(leastColumnHeight(blocks, 2, 200, 1)).toBe(100 + 40 + MAP_PAGE.gap);
    expect(leastColumnHeight(blocks, 4, 200, 1)).toBe(100);
    const h = leastColumnHeight(blocks, 2, 200, 1);
    expect(flowBlocks(blocks, [{ x: 0, y: 0, w: 200, h }, { x: 220, y: 0, w: 200, h }], 1)).not.toBeNull();
    expect(flowBlocks(blocks, [{ x: 0, y: 0, w: 200, h: h - 1 }, { x: 220, y: 0, w: 200, h: h - 1 }], 1)).toBeNull();
  });
});

describe('the pages of a report series', () => {
  /** A 200 mm by 100 mm printable frame, in points. */
  const FRAME = { w: (200 / 25.4) * 72, h: (100 / 25.4) * 72 };
  const facts = (id: string, over: Partial<SeriesItemFacts> = {}): SeriesItemFacts => ({
    id, title: `Finding ${id}`, display: 'plan', source: 'site.laz', frame: 'verified', extent: { w: 40, h: 20 }, coverage: 'Every point was read.', ...over,
  });
  const plan = (selected: string[], over: Partial<SeriesPlanSpec> = {}): SeriesPlanOutcome => planSeries({
    selected, held: ['a', 'b', 'c'].map((id) => facts(id)), printable: FRAME, policy: { kind: 'each' }, rasterPx: { w: 1200, h: 600 }, budgetBytes: SERIES_DEFAULT_BUDGET, annexPagesOf: () => 0, methodPages: 0, ...over,
  });
  const ok = (o: SeriesPlanOutcome): SeriesPlan => { if (!o.ok) throw new Error(o.problems.map((p) => p.message).join(' ')); return o.plan; };
  const codes = (o: SeriesPlanOutcome): string[] => (o.ok ? [] : o.problems.map((p) => `${p.id}:${p.code}`));

  it('puts three findings on three pages in the chosen order', () => {
    const p = ok(plan(['c', 'a', 'b']));
    expect(p.items.map((i) => i.id)).toEqual(['c', 'a', 'b']);
    expect(p.pages).toEqual([1, 2, 3].map((number, item) => ({ number, total: 3, kind: 'item', item, part: 1, of: 1 })));
  });

  it('adds annex pages after every item page and counts them in each total', () => {
    const p = ok(plan(['a', 'b', 'c'], { annexPagesOf: (id) => (id === 'b' ? 2 : 0), methodPages: 1 }));
    expect(p.pages.map((q) => [q.number, q.kind, q.item, q.part, q.of])).toEqual([
      [1, 'item', 0, 1, 1], [2, 'item', 1, 1, 1], [3, 'item', 2, 1, 1], [4, 'annex', 1, 1, 2], [5, 'annex', 1, 2, 2], [6, 'method', null, 1, 1],
    ]);
    expect(new Set(p.pages.map((q) => q.total))).toEqual(new Set([6]));
    expect(p.items.map((i) => i.annexPage)).toEqual([null, 4, null]);
  });

  it('needs at least 1:1,000 for 200 m by 100 m in a 200 mm by 100 mm frame', () => {
    expect(requiredDenominator({ w: 200, h: 100 }, FRAME)).toBeCloseTo(1000, 6);
    expect(ok(plan(['a'], { held: [facts('a', { extent: { w: 200, h: 100 } })] })).items[0]!.denominator).toBe(1000);
    // The larger of the two ratios rules, and the result is rounded up, never down.
    expect(requiredDenominator({ w: 100, h: 101 }, FRAME)).toBeCloseTo(1010, 6);
    expect(ok(plan(['a'], { held: [facts('a', { extent: { w: 100, h: 101 } })] })).items[0]!.denominator).toBe(1100);
  });

  it('pads an extent on every side and widens a point to the smallest window', () => {
    expect(padExtent({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, 20)).toEqual({ minX: -10, minY: -10, maxX: 110, maxY: 60 });
    expect(padExtent({ minX: 5, minY: 5, maxX: 5, maxY: 5 }, 40)).toEqual({ minX: -15, minY: -15, maxX: 25, maxY: 25 });
  });

  it('takes the largest scale any map needs as the common one', () => {
    const held = [facts('a', { extent: { w: 40, h: 20 } }), facts('b', { extent: { w: 410, h: 20 } }), facts('v', { display: 'view', extent: null, frame: 'unverified' })];
    const p = ok(plan(['a', 'b', 'v'], { held, policy: { kind: 'common' } }));
    expect(p.items.map((i) => i.denominator)).toEqual([2100, 2100, null]);
    expect(p.exceptions).toEqual([]);
  });

  it('names the maps a set scale would crop, prints them at the scale they need, and offers one that fits all', () => {
    const held = [facts('a', { extent: { w: 40, h: 20 } }), facts('b', { extent: { w: 410, h: 20 } })];
    const p = ok(plan(['a', 'b'], { held, policy: { kind: 'fixed', denominator: 500 } }));
    expect(p.items.map((i) => i.denominator)).toEqual([500, 2100]);
    expect(p.exceptions).toEqual([{ id: 'b', title: 'Finding b', denominator: 2100 }]);
    expect(p.revisedDenominator).toBe(2100);
    expect(codes(plan(['a'], { held, policy: { kind: 'fixed', denominator: Number.NaN } }))).toEqual([':scale.invalid']);
  });

  it('lists what each page must state', () => {
    const held = [facts('a', { extent: { w: 40, h: 20 } }), facts('b', { extent: { w: 410, h: 20 } }), facts('v', { display: 'view', extent: null })];
    const p = ok(plan(['a', 'b', 'v'], { held, policy: { kind: 'fixed', denominator: 500 }, annexPagesOf: (id) => (id === 'v' ? 1 : 0) }));
    expect(p.items.map((i) => i.disclosures)).toEqual([['evidence', 'coverage'], ['evidence', 'coverage', 'scale-exception'], ['evidence', 'coverage', 'unscaled', 'annex']]);
  });

  it('lists every entry that cannot have a page', () => {
    expect(codes(plan([]))).toEqual([':selection.empty']);
    expect(codes(plan(['a', 'gone', 'a']))).toEqual(['gone:item.missing', 'a:item.duplicate']);
    const held = [
      facts('t', { title: '  ' }), facts('s', { source: null }), facts('f', { frame: 'unverified' }), facts('e', { extent: null }),
      facts('n', { extent: { w: Number.NaN, h: 1 } }), facts('c', { coverage: null }),
    ];
    expect(codes(plan(['t', 's', 'f', 'e', 'n', 'c'], { held }))).toEqual([
      't:title.missing', 's:source.missing', 'f:frame.unsupported', 'e:extent.missing', 'n:extent.missing', 'c:coverage.incomplete',
    ]);
  });

  it('stops at 50 items, and sooner when the memory estimate is over the budget', () => {
    const held = Array.from({ length: 51 }, (_, i) => facts(`i${i}`));
    const ids = held.map((h) => h.id);
    expect(ok(plan(ids.slice(0, 50), { held, budgetBytes: Infinity })).items).toHaveLength(50);
    expect(codes(plan(ids, { held, budgetBytes: Infinity }))).toEqual([':budget.exceeded']);
    const o = plan(ids.slice(0, 10), { held, budgetBytes: estimateSeriesBytes(ids.slice(0, 4).map(() => 'plan'), { w: 1200, h: 600 }) });
    expect(codes(o)).toEqual([':budget.exceeded']);
    expect(o.ok ? '' : o.problems[0]!.message).toContain('Choose 4 items or fewer');
    expect(estimateSeriesBytes(['plan', 'plan'], { w: 1200, h: 600 })).toBeGreaterThan(estimateSeriesBytes(['plan'], { w: 1200, h: 600 }));
  });
});
