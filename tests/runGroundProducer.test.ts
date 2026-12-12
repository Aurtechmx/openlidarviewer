/**
 * runGroundProducer.test.ts: a terrain run calls its DTM ground classified
 * only when the producer's class 2 as delivered built the surface. SMRF
 * ground beside producer class 2, and class 2 the gather cannot vouch for
 * (edited, derived, streamed, read from an area), are for review. The run's
 * one fact feeds the DTM verdict, the launcher, the export permit, the
 * Analyse home rows and the terrain report.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { analyseContours, type AnalyseContoursParams, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { runGroundIsProducer } from '../src/terrain/ground/terrainExecution';
import { gatherGroundFacts } from '../src/render/integrableClouds';
import { PointCloud } from '../src/model/PointCloud';
import { Viewer } from '../src/render/Viewer';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { makeClipBox } from '../src/render/clip/clipBox';
import { deriveScanFacts } from '../src/process/scanFacts';
import { ProcessService } from '../src/process/ProcessService';
import type { ClassificationProvenance, ScanFacts } from '../src/process/ProcessPlan';
import { contourStudioLaunchStateFromResult, type LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { evaluateContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { buildContourReviewSummary } from '../src/terrain/contourStudio/contourReviewSummary';
import { baseContourStudioState } from '../src/terrain/contourStudio/contourStudioState';
import { knownUnit } from '../src/units/units';
import { permitContextFor, resolveContourExportPermit, type ContourExportFrameFacts, type ContourPermitProduct } from '../src/export/contourExportPermit';
import { contourArtifactClaims, dtmArtifactClaims } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { TERRAIN_REPORT_TEXT } from '../src/i18n/deliverables/terrainReport';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import { analysisRows, contoursStatus, type AnalysisStatusInput } from '../src/process/analysisStatus';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { installRecordingDom } from './helpers/recordingDom';
import { terrainRunnerHarness, scanFacts as benignFacts } from './helpers/terrainRunnerHarness';

beforeAll(installRecordingDom);

// ── fixtures, built in code ──────────────────────────────────────────────
const BASE = {
  cellSizeM: 1, verticalAxis: 'z', horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
  verticalScaleKnown: true, horizontalScaleKnown: true, crs: 'EPSG:26912', verticalDatum: 'NAVD88', intervalM: 0.5,
} as AnalyseContoursParams;
/** A gentle slope on a 0.5 m lattice from x0 to x1, 30 m deep. */
const scene = (x0: number, x1: number): number[] => {
  const p: number[] = [];
  for (let y = 0; y < 30; y += 0.5) for (let x = x0; x < x1; x += 0.5) p.push(x + 0.1, y + 0.1, Math.fround(x * 0.1 + y * 0.05));
  return p;
};
const A = scene(0, 30);
const B = scene(40, 70);
const nA = A.length / 3;
const nB = B.length / 3;
/** A delivered tile with class 1 left: one point in five unclassified. */
const typical = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i % 5 === 0 ? 1 : i % 7 === 0 ? 5 : 2));
/** Every ground candidate is class 2. */
const allGround = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i % 7 === 0 ? 5 : 2));
const allOne = (n: number): Uint8Array => new Uint8Array(n).fill(1);
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((k, x) => k + x.length, 0));
  let i = 0;
  for (const x of parts) { out.set(x, i); i += x.length; }
  return out;
};
const run = (xyz: number[], cls: Uint8Array): AnalyseContoursResult => analyseContours(Float32Array.from(xyz), { ...BASE, classification: cls });

type Mark = 'source' | 'edited' | 'cleared' | 'derived';
const tile = (xyz: number[], cls: Uint8Array, mark: Mark = 'source'): PointCloud => {
  const t = new PointCloud({
    positions: Float32Array.from(xyz), origin: [0, 0, 0], classification: cls, sourceFormat: 'las', name: `${mark}.las`,
    ...(mark === 'cleared' || mark === 'derived' ? { classMark: { frame: 0, state: mark } } : {}),
  });
  if (mark === 'edited') t.classHandEdits = true;
  return t;
};

const CRS = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1 } as ScanFacts['crs'];
const facts = (prov: ClassificationProvenance, hasGround: boolean): ScanFacts =>
  deriveScanFacts({ kind: 'static', crs: CRS, pointCount: 1000, classification: 'partial', classificationProvenance: prov, groundClassified: hasGround });

/** The runner's rule on a pure result and gather. */
const producerOf = (r: AnalyseContoursResult, g: { groundIsDerived: boolean }): boolean =>
  runGroundIsProducer(r.execution?.ground.source, r.generationParams?.despike, g.groundIsDerived);

// ── 1. the helper ────────────────────────────────────────────────────────
describe('runGroundIsProducer', () => {
  it.each([
    ['class 2 ran, gather vouches', 'class-2', undefined, false, true],
    ['SMRF ran, gather vouches', 'smrf', undefined, false, false],
    ['class 2 ran, gather does not vouch', 'class-2', undefined, true, false],
    ['no ground ran', 'none', undefined, false, false],
    ['no execution record, despike off (class 2 path)', undefined, false, false, true],
    ['no execution record, despike on (SMRF path)', undefined, true, false, false],
    ['no execution record, no despike flag', undefined, undefined, false, false],
  ] as const)('%s', (_n, source, despike, derived, expected) => {
    expect(runGroundIsProducer(source, despike, derived)).toBe(expected);
  });

  /**
   * Each case: what the run analysed, its classes, and the static sources the
   * gather walked (with the clip's per-source answer when a clip was on).
   */
  const CASES: ReadonlyArray<[string, number[], Uint8Array, Array<[Mark, Uint8Array]>, boolean[] | undefined, boolean, 'class-2' | 'smrf']> = [
    ['a1 single producer tile, every candidate class 2', A, allGround(nA), [['source', allGround(nA)]], undefined, true, 'class-2'],
    ['a2 single producer tile with class 1 left', A, typical(nA), [['source', typical(nA)]], undefined, false, 'smrf'],
    ['b1 hand-edited class 2, every candidate class 2', A, allGround(nA), [['edited', allGround(nA)]], undefined, false, 'class-2'],
    ['b2 hand-edited class 2 with class 1 left', A, typical(nA), [['edited', typical(nA)]], undefined, false, 'smrf'],
    ['e intact beside a hand-edited tile, all class 2', [...A, ...B], cat(allGround(nA), allGround(nB)), [['source', allGround(nA)], ['edited', allGround(nB)]], undefined, false, 'class-2'],
    ['f1 cleared beside intact, clip keeps the intact all-class-2 tile', B, allGround(nB), [['cleared', allOne(nA)], ['source', allGround(nB)]], [false, true], true, 'class-2'],
    ['f2 cleared beside intact, clip keeps the intact tile with class 1 left', B, typical(nB), [['cleared', allOne(nA)], ['source', typical(nB)]], [false, true], false, 'smrf'],
    ['f3 cleared beside intact, no clip', [...A, ...B], cat(allOne(nA), allGround(nB)), [['cleared', allOne(nA)], ['source', allGround(nB)]], undefined, false, 'smrf'],
    ['f-rev intact beside an all-class-1 tile, no clip', [...A, ...B], cat(allGround(nA), allOne(nB)), [['source', allGround(nA)], ['cleared', allOne(nB)]], undefined, false, 'smrf'],
    ['g clip leaves out the edited tile, intact all class 2', A, allGround(nA), [['source', allGround(nA)], ['edited', allGround(nB)]], [true, false], true, 'class-2'],
    ['g2 edited active, clip keeps only the intact tile', B, allGround(nB), [['edited', allGround(nA)], ['source', allGround(nB)]], [false, true], true, 'class-2'],
  ];

  it.each(CASES)('%s', (_n, xyz, cls, sources, clip, expected, executed) => {
    const r = run(xyz, cls);
    expect(r.execution?.ground.source).toBe(executed);
    const g = gatherGroundFacts(sources.map(([m, c], i) => ({ cloud: tile(i === 0 ? A : B, c, m), cls: c })), clip);
    expect(producerOf(r, g)).toBe(expected);
  });

  it('class 2 from a stream-only gather or a drawn area is never the producer\'s', () => {
    const r = run(A, allGround(nA));
    expect(r.execution?.ground.source).toBe('class-2');
    // A stream's ground is not counted by the gather.
    expect(producerOf(r, gatherGroundFacts([]))).toBe(false);
    // A drawn-area run states its ground as derived.
    expect(producerOf(r, { groundIsDerived: true })).toBe(false);
  });
});

// ── 2-4. the runner's frame ──────────────────────────────────────────────
/** The shipped gather over real tiles, with an optional clip box. */
function gatherOver(tiles: PointCloud[], box?: { min: [number, number, number]; max: [number, number, number] }) {
  const entry = (cloud: PointCloud) => ({ cloud, mesh: { visible: true }, locked: false });
  const v = Object.assign(Object.create(Viewer.prototype) as object, {
    _clouds: new Map(tiles.map((t, i) => [`t${i}`, entry(t)])),
    _clip: box ? { ...makeClipBox(box), enabled: true } : null,
    _streamingMayCombine: () => false,
    _streamingPickData: new Map(),
    _classEpochs: new ClassificationEpochs(),
    profileSeam: { fullyResident: () => true },
    _exportCrsResolver: null,
  }) as unknown as Viewer;
  return () => v.gatherTerrainPositions();
}
const KEEP_B = { min: [35, -1, -100] as [number, number, number], max: [75, 31, 100] as [number, number, number] };

async function frameOver(tiles: PointCloud[], active: ScanFacts, box?: typeof KEEP_B) {
  const h = terrainRunnerHarness({ getScanFacts: () => active, gather: gatherOver(tiles, box) });
  await h.runner.run();
  return { frame: h.frames[0]!, result: h.results[0]! };
}
const DERIVED_REASON = "Ground is not confirmed as the producer's class 2 as delivered, so the surface carries lower confidence than one built from producer ground.";
// An SMRF run names the filter on every surface that states the run's ground.
const SMRF_REASON = "Ground for this run came from the SMRF filter, not the producer's class 2, so the surface carries lower confidence than one built from producer ground.";
const reviewSource = (result: AnalyseContoursResult, frame: LaunchFrameContext) => buildContourReviewSummary(result, {
  launch: contourStudioLaunchStateFromResult(result, frame), state: baseContourStudioState(), verticalUnit: knownUnit(1),
  sourceUnitLabel: 'm', crsProjected: true, groundIsDerived: frame.groundIsDerived,
}).rows.find((r) => r.key === 'source')!;
const launchReasons = (result: AnalyseContoursResult, frame: LaunchFrameContext): readonly string[] => {
  const s = contourStudioLaunchStateFromResult(result, frame);
  return s.status === 'exploratory' || s.status === 'unavailable' ? s.reasons : [];
};

describe('the runner frame follows the ground the run executed', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clearTerrainCoreCache();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it('f1: active cleared, the clip keeps an intact all-class-2 tile: trusted, and the token verifies', async () => {
    const { frame, result } = await frameOver([tile(A, allOne(nA), 'cleared'), tile(B, allGround(nB))], facts('cleared', false), KEEP_B);
    expect(result.execution?.ground.source).toBe('class-2');
    expect(frame.capabilities?.dtm?.reasonCode).toBe('GROUND_TRUSTED');
    expect(frame.groundIsDerived).toBe(false);
    const auth = frame.authorizeFor!('dtm');
    expect(auth!.verify(auth!.token, 'dtm')).toEqual({ ok: true });
    expect(launchReasons(result, frame)).not.toContain(DERIVED_REASON);
  });

  it('f2: the kept intact tile has class 1 left, so SMRF ran: derived, and the launcher says so', async () => {
    const { frame, result } = await frameOver([tile(A, allOne(nA), 'cleared'), tile(B, typical(nB))], facts('cleared', false), KEEP_B);
    expect(result.execution?.ground.source).toBe('smrf');
    expect(frame.capabilities?.dtm?.reasonCode).toBe('GROUND_DERIVED');
    expect(frame.capabilities?.contours?.reasonCode).toBe('DTM_REVIEW');
    expect(frame.groundIsDerived).toBe(true);
    expect(frame.capabilities?.dtm?.reason).toBe(SMRF_REASON);
    expect(launchReasons(result, frame)).toContain(SMRF_REASON);
    expect(launchReasons(result, frame)).not.toContain(DERIVED_REASON);
  });

  it('e: active intact beside a hand-edited all-class-2 tile is derived', async () => {
    const { frame, result } = await frameOver([tile(A, allGround(nA)), tile(B, allGround(nB), 'edited')], facts('producer', true));
    expect(result.execution?.ground.source).toBe('class-2');
    expect(frame.capabilities?.dtm?.reasonCode).toBe('GROUND_DERIVED');
    expect(frame.groundIsDerived).toBe(true);
    // Class 2 the run cannot vouch for keeps the class 2 sentence everywhere.
    expect(frame.capabilities?.dtm?.reason).toBe(DERIVED_REASON);
    expect(launchReasons(result, frame)).toContain(DERIVED_REASON);
    expect(reviewSource(result, frame).value).toBe('Ground not confirmed as the producer’s');
  });

  it('f-rev: active intact beside an all-class-1 tile ran SMRF, so it is derived and the launcher is exploratory', async () => {
    const { frame, result } = await frameOver([tile(A, allGround(nA)), tile(B, allOne(nB), 'cleared')], facts('producer', true));
    expect(result.execution?.ground.source).toBe('smrf');
    expect(frame.capabilities?.dtm?.reasonCode).toBe('GROUND_DERIVED');
    expect(contourStudioLaunchStateFromResult(result, frame).status).not.toBe('available');
    expect(launchReasons(result, frame)).toContain(SMRF_REASON);
  });

  it('a2: one producer tile with class 1 left ran SMRF, so it is derived, not classified ground', async () => {
    const { frame, result } = await frameOver([tile(A, typical(nA))], facts('producer', true));
    expect(result.execution?.ground.source).toBe('smrf');
    expect(frame.capabilities?.dtm?.reasonCode).toBe('GROUND_DERIVED');
    expect(frame.groundIsDerived).toBe(true);
    expect(contourStudioLaunchStateFromResult(result, frame).status).not.toBe('available');
    expect(frame.capabilities?.dtm?.reason).toBe(SMRF_REASON);
    expect(launchReasons(result, frame)).toContain(SMRF_REASON);
    const src = reviewSource(result, frame);
    expect(src.value).toBe('Ground from the SMRF filter');
    expect(src.rationale).toContain('Ground for this run came from the SMRF filter, not the producer’s class 2. Validate before using it as survey ground.');
    expect(src.rationale.join(' ')).not.toMatch(/not confirmed/);
  });

  it('a1: one producer tile whose candidates are all class 2 stays trusted', async () => {
    const { frame, result } = await frameOver([tile(A, allGround(nA))], facts('producer', true));
    expect(result.execution?.ground.source).toBe('class-2');
    expect(frame.capabilities?.dtm?.reasonCode).toBe('GROUND_TRUSTED');
    expect(frame.groundIsDerived).toBe(false);
    expect(launchReasons(result, frame)).not.toContain(DERIVED_REASON);
    const ground = buildTerrainReportContent(result, { verticalUnitToMetres: 1, groundIsDerived: frame.groundIsDerived }).sections.flatMap((s) => s.rows).find((r) => r.label === 'Ground source');
    expect(ground?.value).toBe('ASPRS class 2 (trusted)');
  });

  it('a stream keeps its resident-only verdict, and its launcher reason claims no filter', async () => {
    const h = terrainRunnerHarness({ getScanFacts: () => benignFacts('resident-only', 'streaming'), class2Ground: true });
    await h.runner.run();
    const f = h.frames[0]!;
    expect(f.capabilities?.dtm?.reasonCode).toBe('RESIDENT_ONLY');
    // The harness gather vouches for its class 2, so only coverage holds it back.
    expect(f.groundIsDerived).toBe(false);
    const s = evaluateContourStudioLaunchState({
      scanLoaded: true, analysisComplete: true, streaming: true, terrainSurfaceAvailable: true, groundSourceAvailable: true,
      intervalRecommended: true, verticalUnitsKnown: true, crsProjected: true, coverage: 'resident-only', groundIsDerived: true,
      unsupportedFraction: 0, supportSufficient: true,
    });
    expect(s.status).toBe('exploratory');
    if (s.status === 'exploratory') expect(s.reasons.filter((r) => /filter/i.test(r))).toEqual([]);
  });

  it('a sampled read keeps its sampled verdict whatever the ground', async () => {
    const h = terrainRunnerHarness({ getScanFacts: () => benignFacts('sampled'), class2Ground: true });
    await h.runner.run();
    expect(h.frames[0]!.capabilities?.dtm?.reasonCode).toBe('SAMPLED');
  });
});

// ── 5. the export permit, today and once DTM evidence is promoted ───────
function permits(r: AnalyseContoursResult, f: ScanFacts, g: { groundIsDerived: boolean }, forced: boolean): Record<string, string> {
  const producer = producerOf(r, g);
  const svc = ProcessService.fromFacts([{ ...f, groundClassified: producer }]);
  const v = (p: 'contours' | 'dtm') => { const c = svc.capability(p)!; return { readiness: c.readiness, reasonCode: c.reasonCode, reason: c.reason }; };
  const caps = { contours: v('contours'), dtm: v('dtm') };
  const state = contourStudioLaunchStateFromResult(r, {
    streaming: false, crsProjected: true, crsKind: 'projected', verticalUnitsKnown: true, verticalUnitToMetres: 1, verticalUnitLabel: 'm',
    groundIsDerived: !producer, precision: null, capabilities: caps,
  });
  const frame: ContourExportFrameFacts = {
    launchStatus: state.status, verticalUnitsKnown: true, crsProjected: true, precision: null, capabilities: caps,
    artifactClaimIds: { contours: contourArtifactClaims(r), dtm: dtmArtifactClaims(r) },
    authorizeFor: (p) => ({ product: p, token: svc.authorize(p), verify: (t, q) => svc.verifyAuthorization(t, q) }),
  };
  const out: Record<string, string> = {};
  for (const p of ['dem', 'report', 'complete-package', 'pdf'] as ContourPermitProduct[]) {
    const pm = resolveContourExportPermit(p, { ...permitContextFor(p, frame, false), ...(forced ? { evidenceStatusOf: () => 'validated' as const } : {}) });
    out[p] = pm.ok ? pm.decision.status : 'blocked';
  }
  return out;
}
const ALL = (s: string) => ({ dem: s, report: s, 'complete-package': s, pdf: s });

describe('the export permit on the run\'s ground', () => {
  const src = (m: Mark, c: Uint8Array, xyz = A) => ({ cloud: tile(xyz, c, m), cls: c });
  const f1 = () => [run(B, allGround(nB)), facts('cleared', false), gatherGroundFacts([src('cleared', allOne(nA)), src('source', allGround(nB), B)], [false, true])] as const;
  const a2 = () => [run(A, typical(nA)), facts('producer', true), gatherGroundFacts([src('source', typical(nA))])] as const;
  const f2 = () => [run(B, typical(nB)), facts('cleared', false), gatherGroundFacts([src('cleared', allOne(nA)), src('source', typical(nB), B)], [false, true])] as const;
  const fRev = () => [run([...A, ...B], cat(allGround(nA), allOne(nB))), facts('producer', true), gatherGroundFacts([src('source', allGround(nA)), src('cleared', allOne(nB), B)])] as const;

  it('with DTM evidence promoted, f1 is validated and a2, f2 and f-rev stay exploratory', () => {
    expect(permits(...f1(), true)).toEqual(ALL('validated'));
    for (const c of [a2, f2, fRev]) expect(permits(...c(), true)).toEqual(ALL('exploratory'));
  });

  it('with the registry as it stands, every case is exploratory', () => {
    for (const c of [f1, a2, f2, fRev]) expect(permits(...c(), false)).toEqual(ALL('exploratory'));
  });
});

// ── 6. the Analyse home rows ─────────────────────────────────────────────
describe('Analyse home rows read the run\'s verdict once it produced a DTM', () => {
  const TRUSTED = { readiness: 'ready' as const, reason: 'Trusted ground points and a known unit support a bare-earth DTM.' };
  const DERIVED = { readiness: 'review' as const, reason: DERIVED_REASON };
  const DTM_REVIEW = { readiness: 'review' as const, reason: 'The underlying DTM is for review, so its contours carry the same caveat.' };
  const input = (f: ScanFacts, run?: AnalysisStatusInput['runCapabilities'], produced = true): AnalysisStatusInput => ({
    facts: f, view: undefined, produced: new Set(produced ? (['dtm', 'contours'] as const) : []), hasRange: false, hasFeatures: false,
    ...(run ? { runCapabilities: run } : {}),
  });
  const row = (i: AnalysisStatusInput, id: string) => analysisRows(i).find((r) => r.id === id)!;
  const fullFacts = (prov: ClassificationProvenance, ground: boolean): ScanFacts => deriveScanFacts({ kind: 'static', coverage: 'full', crs: CRS, pointCount: 1000, classification: 'partial', classificationProvenance: prov, groundClassified: ground });

  it('f1: the active scan is cleared, the run is trusted, and the Terrain row says so', () => {
    const i = input(fullFacts('cleared', false), { dtm: TRUSTED, contours: { readiness: 'ready', reason: 'ok' } });
    expect(row(i, 'terrain').status).toBe('ready');
    expect(row(i, 'terrain').reason).not.toContain('not confirmed');
    expect(contoursStatus(i).status).toBe('ready');
  });

  it('e: the active scan is intact, the run is derived, and the Terrain row is not Ready', () => {
    const i = input(fullFacts('producer', true), { dtm: DERIVED, contours: DTM_REVIEW });
    expect(row(i, 'terrain').status).toBe('review');
    expect(row(i, 'terrain').reason).not.toBe('The latest run produced a DTM.');
    expect(row(i, 'terrain').reason).toBe(DERIVED_REASON);
    expect(contoursStatus(i)).toMatchObject({ status: 'review', reason: DTM_REVIEW.reason });
  });

  it('the lab rows follow the run\'s DTM verdict', () => {
    const i = input(fullFacts('producer', true), { dtm: DERIVED, contours: DTM_REVIEW });
    for (const id of ['flow-pulse', 'terrain-access']) expect(row(i, id)).toMatchObject({ status: 'review', reason: DERIVED_REASON });
    const t = input(fullFacts('cleared', false), { dtm: TRUSTED });
    for (const id of ['flow-pulse', 'terrain-access']) expect(row(t, id)).toMatchObject({ status: 'ready', reason: 'Reads the DTM from the latest terrain run.' });
  });

  it('before a run the rows read the active scan, whatever the run verdicts say', () => {
    const i = input(fullFacts('producer', true), { dtm: DERIVED }, false);
    expect(row(i, 'terrain').status).toBe('ready');
  });
});

// ── 7. the terrain report ────────────────────────────────────────────────
describe('the terrain report names class 2 it cannot vouch for', () => {
  const rows = (r: AnalyseContoursResult, groundIsDerived?: boolean) =>
    buildTerrainReportContent(r, { verticalUnitToMetres: 1, ...(groundIsDerived === undefined ? {} : { groundIsDerived }) }).sections.flatMap((s) => s.rows);
  const value = (r: AnalyseContoursResult, label: string, d?: boolean) => rows(r, d).find((x) => x.label === label)?.value;
  const SHARE = 'Ground share of analysed candidates (after class exclusion)';

  it('class 2 ran on ground the run cannot vouch for: neither row says trusted', () => {
    const r = run(A, allGround(nA));
    expect(value(r, 'Ground source', true)).toBe("ASPRS class 2 (not confirmed as the producer's)");
    expect(value(r, SHARE, true)).toBe('class 2 used as ground');
    for (const label of ['Ground source', SHARE]) expect(value(r, label, true)).not.toMatch(/trusted/);
  });

  it('producer class 2 is still trusted, with or without the option', () => {
    const r = run(A, allGround(nA));
    expect(value(r, 'Ground source', false)).toBe('ASPRS class 2 (trusted)');
    expect(value(r, 'Ground source')).toBe('ASPRS class 2 (trusted)');
    expect(value(r, SHARE, false)).toBe('class 2 trusted');
  });

  it('the two values are written in every export language', () => {
    const content = buildTerrainReportContent(run(A, allGround(nA)), { verticalUnitToMetres: 1, groundIsDerived: true });
    EXPORT_LANGUAGES.forEach(({ id }, i) => {
      const loc = localizeTerrainReport(content, { lang: id, numberStyle: 'point' });
      expect(loc.missed).toBeNull();
      const values = loc.content.sections.flatMap((s) => s.rows.map((r) => r.value));
      expect(values).toContain(TERRAIN_REPORT_TEXT.groundUnconfirmed[i]);
      expect(values).toContain(TERRAIN_REPORT_TEXT.classUsed[i]);
    });
  });

  it('the warnings do not call class 2 trusted when the run cannot vouch for it', () => {
    const r = run(A, allGround(nA));
    expect(r.warnings.some((w) => w.startsWith('Trusted '))).toBe(true);
    const unconfirmed = buildTerrainReportContent(r, { verticalUnitToMetres: 1, groundIsDerived: true });
    expect(unconfirmed.warnings.some((w) => /trusted/i.test(w))).toBe(false);
    expect(unconfirmed.warnings.some((w) => /^Used \d[\d,]* ASPRS class 2 \(ground\) point\(s\) as the DTM surface;/.test(w))).toBe(true);
    // Producer class 2 keeps the core wording.
    const producer = buildTerrainReportContent(r, { verticalUnitToMetres: 1, groundIsDerived: false });
    expect(producer.warnings.some((w) => w.startsWith('Trusted '))).toBe(true);
    // Every export language: the used wording, never the trusted one.
    // The words before the count (French and German typeset their own colon spacing).
    const head = (t: string): string => t.split('{n}')[0]!.replace(/\s*:\s*$/, '');
    EXPORT_LANGUAGES.forEach(({ id }, i) => {
      const loc = localizeTerrainReport(unconfirmed, { lang: id, numberStyle: 'point' });
      expect(loc.missed).toBeNull();
      const used = TERRAIN_REPORT_TEXT.wUsed[i]!;
      const trusted = TERRAIN_REPORT_TEXT.wTrusted[i]!;
      expect(loc.content.warnings.some((w) => w.startsWith(head(used)))).toBe(true);
      expect(loc.content.warnings.some((w) => w.startsWith(head(trusted)))).toBe(false);
    });
  });

  it('SMRF ground reads as before', () => {
    const r = run(A, typical(nA));
    expect(value(r, 'Ground source', true)).toBe('SMRF filter (classification not trusted)');
    expect(value(r, SHARE, true)).not.toMatch(/class 2/);
  });
});
