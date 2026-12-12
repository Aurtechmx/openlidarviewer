/**
 * analysisStatus.test.ts
 *
 * The Analyse home rows come from Process Studio's own verdicts: the product
 * authority (preflight where it answers, else ProcessService), the produced
 * set the terrain run writes, and the independent QA checks. A lab row with
 * no terrain run says its entry runs terrain first, and a lab row the run
 * caps never sends the reader back to Terrain.
 */

import { describe, it, expect } from 'vitest';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';
import type { CrsInfo } from '../src/io/crs';
import { ProcessService } from '../src/process/ProcessService';
import {
  analysisRows,
  contoursStatus,
  productVerdict,
  capByRun,
  PREPARE_TERRAIN,
  TERRAIN_FIRST,
  type AnalysisStatusInput,
} from '../src/process/analysisStatus';
import type { PreflightView } from '../src/app/toolPreflightRuntime';
import { FRESHNESS_STANDING } from '../src/science/analysisFreshness';
import type { ToolPreflight } from '../src/process/toolPreflight';

const metreCrs = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1, verticalDatum: 'NAVD88' } as unknown as CrsInfo;
const facts: ScanFacts = {
  kind: 'static', coverage: 'full', crs: metreCrs, pointCount: 1_000_000,
  hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
  classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
} as ScanFacts;

function input(over: Partial<AnalysisStatusInput> = {}): AnalysisStatusInput {
  return { facts, view: undefined, produced: new Set<ProductId>(), hasRange: false, hasFeatures: false, ...over };
}
const byId = (rows: ReturnType<typeof analysisRows>, id: string) => rows.find((r) => r.id === id)!;

describe('analysisRows', () => {
  it('lists the five analyses in order, plus scan-dependent entries only when present', () => {
    expect(analysisRows(input()).map((r) => r.id)).toEqual(['terrain', 'flow-pulse', 'terrain-access', 'observatory', 'objects']);
    expect(analysisRows(input({ hasFeatures: true, hasRange: true })).map((r) => r.id).slice(5)).toEqual(['features', 'range']);
  });

  it('Terrain takes the DTM verdict Process Studio shows', () => {
    const svc = ProcessService.fromFacts([facts]);
    const t = byId(analysisRows(input()), 'terrain');
    expect(t.status).toBe(svc.readiness('dtm'));
    expect(t.label).toBe('Terrain');
    expect(t.reason.length).toBeGreaterThan(0);
  });

  it('the preflight is the authority where it answers, reason and all', () => {
    const pre: ToolPreflight = {
      tool: 'terrain-dtm', status: 'blocked',
      reasons: [{ message: 'The linear unit is unknown.' } as ToolPreflight['reasons'][number]],
      remediations: [{ action: 'set-coordinate-system', label: 'Set coordinate system' }],
    };
    const view: PreflightView = { products: new Map([['dtm', pre]]), measureTools: [] };
    expect(productVerdict(facts, view, 'dtm')).toMatchObject({ status: 'blocked', reason: 'The linear unit is unknown.' });
    // The remedy is offered only when the app can carry it out.
    expect(byId(analysisRows(input({ view })), 'terrain').remedy).toBeNull();
    const t = byId(analysisRows(input({ view, canRemediate: () => true })), 'terrain');
    expect(t).toMatchObject({ status: 'blocked', reason: 'The linear unit is unknown.' });
    expect(t.remedy).toEqual({ kind: 'preflight', action: 'set-coordinate-system', tool: 'terrain-dtm', label: 'Set coordinate system' });
  });

  it('blocks both labs until a terrain run produced the DTM, and says the lab runs terrain first', () => {
    for (const id of ['flow-pulse', 'terrain-access']) {
      const r = byId(analysisRows(input()), id);
      expect(r.status).toBe('blocked');
      expect(r.needs).toBe(TERRAIN_FIRST);
      expect(r.remedy).toBeNull();
      const after = byId(analysisRows(input({ produced: new Set<ProductId>(['dtm', 'contours']) })), id);
      expect(after.status).toBe(ProcessService.fromFacts([facts]).readiness('dtm'));
      expect(after.remedy).toBeNull();
    }
  });

  it('Observatory follows the coverage check and blocks a streaming scan', () => {
    expect(byId(analysisRows(input()), 'observatory').status).toBe('ready');
    expect(byId(analysisRows(input({ facts: { ...facts, coverage: 'sampled' } })), 'observatory').status).toBe('review');
    const s = byId(analysisRows(input({ facts: { ...facts, kind: 'streaming', coverage: 'resident-only' } })), 'observatory');
    expect(s.status).toBe('blocked');
    expect(s.reason).toMatch(/resident set/);
  });

  it('Objects & Space reads review without a known linear unit', () => {
    expect(byId(analysisRows(input()), 'objects').status).toBe('ready');
    expect(byId(analysisRows(input({ facts: { ...facts, crs: null } })), 'objects').status).toBe('review');
  });

  it('a lab before a run keeps a genuine blocker on the terrain run, with its fix', () => {
    const pre: ToolPreflight = {
      tool: 'terrain-dtm', status: 'blocked',
      reasons: [{ message: 'The linear unit is unknown.' } as ToolPreflight['reasons'][number]],
      remediations: [{ action: 'set-coordinate-system', label: 'Set coordinate system' }],
    };
    const view: PreflightView = { products: new Map([['dtm', pre]]), measureTools: [] };
    for (const id of ['flow-pulse', 'terrain-access']) {
      const r = byId(analysisRows(input({ view, canRemediate: () => true })), id);
      expect(r).toMatchObject({ status: 'blocked', reason: 'The linear unit is unknown.', needs: 'Needs a projected CRS' });
      expect(r.remedy).toMatchObject({ kind: 'preflight', action: 'set-coordinate-system' });
    }
  });

  it('every row is blocked with no scan, and offers nothing', () => {
    for (const r of analysisRows(input({ facts: null }))) {
      expect(r).toMatchObject({ status: 'blocked', reason: 'Load a scan first.', remedy: null });
    }
  });

  it('a remedy is only ever offered on a blocked row without a run cap', () => {
    for (const r of analysisRows(input({ produced: new Set<ProductId>(['dtm']) }))) {
      if (r.status !== 'blocked') expect(r.remedy).toBeNull();
    }
  });

  it('Contours read blocked until produced, then take the contours verdict', () => {
    expect(contoursStatus(input())).toMatchObject({ status: 'blocked', remedy: PREPARE_TERRAIN });
    const done = contoursStatus(input({ produced: new Set<ProductId>(['dtm', 'contours']) }));
    expect(done.status).toBe(ProcessService.fromFacts([facts]).readiness('contours'));
  });

  it('Range frames states the grid is present rather than a readiness', () => {
    const r = byId(analysisRows(input({ hasRange: true })), 'range');
    expect(r.status).toBe('present');
  });
});

describe('Terrain status: the more restrictive of Process Studio and the run', () => {
  const V = 'Run verdict.';
  const cases: Array<[string, 'Good' | 'Preview' | 'Limited' | 'Blocked', string, boolean]> = [
    ['ready', 'Good', 'ready', false],
    ['ready', 'Preview', 'review', true],
    ['ready', 'Limited', 'review', true],
    ['ready', 'Blocked', 'blocked', true],
    ['review', 'Good', 'review', false],
    ['review', 'Limited', 'review', true],
    ['review', 'Blocked', 'blocked', true],
    ['blocked', 'Good', 'blocked', false],
    ['blocked', 'Limited', 'blocked', false],
    ['blocked', 'Blocked', 'blocked', true],
  ];
  for (const [ps, tier, want, byRun] of cases) {
    it(`Process Studio ${ps} + run ${tier} reads ${want}`, () => {
      const out = capByRun({ status: ps as 'ready', reason: 'Studio reason.' }, { tier, verdict: V });
      expect(out.status).toBe(want);
      expect(out.reason).toBe(byRun ? V : 'Studio reason.');
    });
  }

  it('no run: Process Studio alone, and a run is ignored until a DTM is produced', () => {
    expect(capByRun({ status: 'ready', reason: 'x' }, null)).toMatchObject({ status: 'ready', reason: 'x' });
    const run = { tier: 'Blocked' as const, verdict: 'Not usable for terrain products as-is.' };
    expect(byId(analysisRows(input({ terrainRun: run })), 'terrain').status).toBe(ProcessService.fromFacts([facts]).readiness('dtm'));
    const after = byId(analysisRows(input({ terrainRun: run, produced: new Set<ProductId>(['dtm', 'contours']) })), 'terrain');
    expect(after).toMatchObject({ status: 'blocked', reason: 'Not usable for terrain products as-is.', remedy: null });
    expect(contoursStatus(input({ terrainRun: run, produced: new Set<ProductId>(['dtm', 'contours']) })).status).toBe('blocked');
  });

  const produced = new Set<ProductId>(['dtm', 'contours']);
  for (const id of ['flow-pulse', 'terrain-access']) {
    for (const [tier, want] of [['Good', null], ['Preview', 'review'], ['Limited', 'review'], ['Blocked', 'blocked']] as const) {
      it(`${id} after a ${tier} run reads ${want ?? 'as Process Studio says'}`, () => {
        const r = byId(analysisRows(input({ produced, terrainRun: { tier, verdict: 'V.' } })), id);
        const ps = ProcessService.fromFacts([facts]).readiness('dtm');
        if (want === null) {
          expect(r.status).toBe(ps);
          expect(r.reason.startsWith('Terrain run:')).toBe(false);
        } else {
          expect(r.status).toBe(want);
          expect(r.reason).toBe('Terrain run: V.');
          // Running terrain again would not change the run, so no Prepare terrain.
          expect(r.remedy).toBeNull();
        }
        // Never better-looking than Terrain itself.
        const t = byId(analysisRows(input({ produced, terrainRun: { tier, verdict: 'V.' } })), 'terrain');
        const rank = { ready: 0, review: 1, blocked: 2 } as const;
        expect(rank[r.status as 'ready']).toBeGreaterThanOrEqual(rank[t.status as 'ready']);
      });
    }
  }
});

describe('routine prerequisites read as what the step needs', () => {
  it('names the missing scan, terrain or stations, with the verdict unchanged', () => {
    for (const r of analysisRows(input({ facts: null }))) expect(r).toMatchObject({ status: 'blocked', needs: 'Needs a loaded scan' });
    const rows = analysisRows(input({ hasStations: false }));
    expect(byId(rows, 'flow-pulse')).toMatchObject({ status: 'blocked', needs: TERRAIN_FIRST, remedy: null });
    expect(byId(rows, 'terrain-access')).toMatchObject({ status: 'blocked', needs: TERRAIN_FIRST });
    expect(byId(rows, 'observatory')).toMatchObject({ status: 'blocked', needs: 'Needs scanner stations' });
    expect(contoursStatus(input())).toMatchObject({ status: 'blocked', needs: 'Needs terrain' });
    const streaming = byId(analysisRows(input({ facts: { ...facts, kind: 'streaming', coverage: 'resident-only' } })), 'observatory');
    expect(streaming).toMatchObject({ status: 'blocked', needs: 'Needs a local scan' });
  });

  it('keeps Blocked for a run that is not usable', () => {
    const produced = new Set<ProductId>(['dtm', 'contours']);
    const run = { tier: 'Blocked' as const, verdict: 'Not usable for terrain products as-is.' };
    for (const r of analysisRows(input({ produced, terrainRun: run })).filter((x) => x.status === 'blocked')) {
      expect(r.needs).toBeUndefined();
    }
    expect(contoursStatus(input({ produced, terrainRun: run })).needs).toBeUndefined();
  });

  it('never adds a need to a row that is not blocked', () => {
    for (const r of analysisRows(input({ produced: new Set<ProductId>(['dtm', 'contours']) }))) {
      if (r.status !== 'blocked') expect(r.needs).toBeUndefined();
    }
  });
});

describe('a stale run caps the live verdict', () => {
  const REVIEW = { readiness: 'review' as const, reason: "Ground is not confirmed as the producer's class 2 as delivered." };
  const produced = new Set<ProductId>(['dtm', 'contours']);
  const cleared = { ...facts, classification: 'none', classificationProvenance: 'none', groundClassified: false } as ScanFacts;

  it('a stale Review run is not raised to Ready by the live scan', () => {
    // The live producer facts read Ready; the run that built the DTM rated it Review.
    const i = input({ produced, runCapabilities: { dtm: REVIEW, contours: REVIEW, stale: true } });
    const t = byId(analysisRows(i), 'terrain');
    expect(t.status).toBe('review');
    expect(t.reason).toBe(REVIEW.reason);
    expect(contoursStatus(i).status).toBe('review');
  });

  it('a stale Ready run drops with the live scan', () => {
    const i = input({ facts: cleared, produced, runCapabilities: { dtm: { readiness: 'ready', reason: 'r' }, contours: { readiness: 'ready', reason: 'r' }, stale: true } });
    expect(byId(analysisRows(i), 'terrain').status).not.toBe('ready');
    expect(byId(analysisRows(i), 'terrain').reason).not.toBe('The latest run produced a DTM.');
  });

  it('a current run still reads its own verdict over the live scan', () => {
    const i = input({ facts: cleared, produced, runCapabilities: { dtm: { readiness: 'ready', reason: 'r' } } });
    expect(byId(analysisRows(i), 'terrain').status).toBe('ready');
  });
});

describe('an out-of-date run on this scan', () => {
  const produced = new Set<ProductId>(['dtm', 'contours']);
  const READY = { readiness: 'ready' as const, reason: 'Producer ground.' };
  const good = { tier: 'Good' as const, verdict: 'Ready for terrain products.' };
  const staleReason = FRESHNESS_STANDING.clip;

  it('a Good run on an unchanged scan reads Review with the out-of-date reason, never Ready', () => {
    const fresh = input({ produced, terrainRun: good, runCapabilities: { dtm: READY, contours: READY } });
    expect(byId(analysisRows(fresh), 'terrain')).toMatchObject({ status: 'ready', reason: 'The latest run produced a DTM.' });
    expect(contoursStatus(fresh).status).toBe('ready');
    const i = input({ produced, terrainRun: good, runCapabilities: { dtm: READY, contours: READY, stale: true }, staleReason });
    const t = byId(analysisRows(i), 'terrain');
    expect(t).toMatchObject({ status: 'review', reason: staleReason, remedy: null });
    expect(t.needs).toBeUndefined();
    expect(contoursStatus(i)).toMatchObject({ status: 'review', reason: staleReason, remedy: null });
  });

  it('a stale Review run reads the out-of-date reason too', () => {
    const REVIEW = { readiness: 'review' as const, reason: 'Derived ground.' };
    const i = input({ produced, runCapabilities: { dtm: REVIEW, contours: REVIEW, stale: true }, staleReason });
    expect(byId(analysisRows(i), 'terrain')).toMatchObject({ status: 'review', reason: staleReason });
    expect(contoursStatus(i)).toMatchObject({ status: 'review', reason: staleReason });
  });

  it('a Blocked run keeps its own Blocked reason', () => {
    const run = { tier: 'Blocked' as const, verdict: 'Not usable for terrain products as-is.' };
    const i = input({ produced, terrainRun: run, runCapabilities: { dtm: READY, contours: READY, stale: true }, staleReason });
    expect(byId(analysisRows(i), 'terrain')).toMatchObject({ status: 'blocked', reason: run.verdict });
    expect(contoursStatus(i)).toMatchObject({ status: 'blocked', reason: run.verdict });
    for (const id of ['flow-pulse', 'terrain-access'] as const) {
      expect(byId(analysisRows(i), id)).toMatchObject({ status: 'blocked', reason: `Terrain run: ${run.verdict}` });
    }
  });

  it('the labs that read its DTM read Review with the out-of-date reason, never Ready', () => {
    const fresh = input({ produced, terrainRun: good, runCapabilities: { dtm: READY, contours: READY } });
    for (const id of ['flow-pulse', 'terrain-access'] as const) {
      expect(byId(analysisRows(fresh), id)).toMatchObject({ status: 'ready', reason: 'Reads the DTM from the latest terrain run.' });
    }
    const i = input({ produced, terrainRun: good, runCapabilities: { dtm: READY, contours: READY, stale: true }, staleReason });
    for (const id of ['flow-pulse', 'terrain-access'] as const) {
      const r = byId(analysisRows(i), id);
      expect(r).toMatchObject({ status: 'review', reason: `Terrain run: ${staleReason}`, remedy: null });
      expect(r.needs).toBeUndefined();
    }
    // A Review run that went out of date reads the out-of-date reason too.
    const preview = { tier: 'Preview' as const, verdict: 'Terrain was built from a sample of the points, not every point.' };
    const p = input({ produced, terrainRun: preview, runCapabilities: { dtm: READY, contours: READY, stale: true }, staleReason });
    expect(byId(analysisRows(p), 'flow-pulse')).toMatchObject({ status: 'review', reason: `Terrain run: ${staleReason}` });
  });

  it('a run that drew no lines keeps its no-lines reason on Contours', () => {
    const reason = 'The relief (0.3 m) is too small for the finest contour interval offered (0.5 m), so no contours are drawn.';
    const i = input({ produced: new Set<ProductId>(['dtm']), terrainRun: good, noContourReason: reason, runCapabilities: { dtm: READY, stale: true }, staleReason });
    expect(contoursStatus(i)).toMatchObject({ status: 'blocked', reason });
    expect(byId(analysisRows(i), 'terrain')).toMatchObject({ status: 'review', reason: staleReason });
  });

  it('with no run held the reason changes nothing', () => {
    const i = input({ staleReason });
    expect(byId(analysisRows(i), 'terrain').reason).not.toBe(staleReason);
    expect(contoursStatus(i).status).toBe('blocked');
  });
});

describe('contours after a terrain run that drew no lines', () => {
  const dtmOnly = new Set<ProductId>(['dtm']);
  const reason = 'The relief (0.3 m) is too small for the finest contour interval offered (0.5 m), so no contours are drawn.';

  it('gives the run\'s reason and never asks for terrain again', () => {
    const c = contoursStatus(input({ produced: dtmOnly, noContourReason: reason }));
    expect(c).toEqual({ status: 'blocked', reason, remedy: null });
    expect(c.reason).not.toMatch(/Run terrain analysis first/);
  });

  it('says no lines were drawn when the run gives no reason', () => {
    const c = contoursStatus(input({ produced: dtmOnly }));
    expect(c).toMatchObject({ status: 'blocked', reason: 'The latest terrain run drew no contour lines.', remedy: null });
    expect(c.needs).toBeUndefined();
    expect(c.remedy).not.toBe(PREPARE_TERRAIN);
  });

  it('still asks for a terrain run before any run', () => {
    expect(contoursStatus(input())).toMatchObject({ remedy: PREPARE_TERRAIN, needs: 'Needs terrain' });
  });
});
