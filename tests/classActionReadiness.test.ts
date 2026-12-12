/**
 * Process Studio readiness and the class actions agree on every class state.
 *
 * For each state the scan's facts are read through the live shell wiring
 * (`createProcessStudioFromShell`), and the real actions (`runFillUnclassified`,
 * `runDeriveClassification`) run on an identical cloud with the classifier
 * mocked. Fill unclassified's row is blocked exactly where the fill refuses,
 * with the code its gate names and the same refusal; Auto-classify is offered
 * as a step, and the Classify stage shown, only where a run would go ahead.
 *
 * Every state is also read in a frame in degrees and in one whose height unit
 * cannot be read. In each, a reason names Auto-classify, Fill unclassified,
 * Clear classes or Restore only where that step would run and lead where it
 * says, and no remedy is offered as a fix that leaves its row blocked.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { installFakeDom } from './support/measurePanelDom';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { evaluateCapabilities, capabilityFor, autoClassifyRefusalOf } from '../src/process/processCapabilities';
import { adaptiveStages } from '../src/process/processStages';
import { preflightAll } from '../src/process/toolPreflight';
import { autoClassifyRefusal, canRestoreOriginal, classifyOfferFor, fillUnclassifiedRefusal } from '../src/render/class/classifyOffer';
import type { CrsInfo } from '../src/io/crs';
import type { ClassifyActionsDeps } from '../src/app/classifyActions';
import type { ProcessStudioShell, StudioViewer } from '../src/app/processStudioMount';
import type { ScanFacts } from '../src/process/ProcessPlan';

const derive = vi.hoisted(() => vi.fn());
vi.mock('../src/render/class/deriveClassificationAsync', async (importOriginal) => ({ ...(await importOriginal<object>()), deriveClassificationAsync: derive }));

beforeAll(() => installFakeDom({ fragment: true }));

const METRE = { source: 'epsg', name: 'UTM 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as unknown as CrsInfo;
const DEGREES = { source: 'wkt', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true } as unknown as CrsInfo;
/** A projected frame whose declared height unit is not a length. */
const HEIGHT_UNREADABLE = { ...METRE, verticalUnitToMetres: Number.NaN } as unknown as CrsInfo;

const FILE_CODES = [2, 2, 6, 1, 1, 0];

function source(codes: number[] = FILE_CODES): PointCloud {
  return new PointCloud({
    positions: new Float32Array(codes.length * 3).map((_, i) => i), origin: [0, 0, 0], sourceFormat: 'las', name: 'a',
    classification: Uint8Array.from(codes),
  });
}
function bare(): PointCloud {
  return new PointCloud({ positions: new Float32Array(18).map((_, i) => i), origin: [0, 0, 0], sourceFormat: 'ply', name: 'a' });
}

interface ClassStateCase {
  readonly name: string;
  /** A fresh cloud in this state, or null for a streaming scan. */
  readonly cloud: () => PointCloud | null;
  readonly crs?: CrsInfo;
  /** What Fill unclassified's gate answers: null when it runs. */
  readonly fill: string | null;
  /** What Auto-classify's gate answers: null when it runs. */
  readonly auto: string | null;
}

const CASES: readonly ClassStateCase[] = [
  { name: 'source classes with gaps', cloud: () => source(), fill: null, auto: 'FILE_CLASSES_PRESENT' },
  { name: 'source classes with hand edits from this session', cloud: () => { const c = source(); c.classHandEdits = true; return c; }, fill: null, auto: 'FILE_CLASSES_PRESENT' },
  { name: 'source classes with hand edits from an earlier session', cloud: () => { const c = source(); c.markClassesEdited(); return c; }, fill: null, auto: 'FILE_CLASSES_PRESENT' },
  { name: 'source classes, every point classified', cloud: () => source([2, 2, 6, 5, 3, 2]), fill: 'ALREADY_CLASSIFIED', auto: 'FILE_CLASSES_PRESENT' },
  { name: 'source codes, every point unclassified', cloud: () => source([1, 1, 0, 1, 0, 1]), fill: 'NO_FILE_CLASSES', auto: null },
  {
    name: 'cleared', fill: 'CLASSES_CLEARED', auto: null,
    cloud: () => { const c = source(); const before = c.classification!.slice(); c.classification!.fill(1); c.setClassificationState('cleared', undefined, before); return c; },
  },
  { name: 'derived', cloud: () => { const c = bare(); c.attachDerivedClassification(Uint8Array.from([2, 2, 5, 6, 1, 2]), 'm@1'); return c; }, fill: 'CLASSES_DERIVED', auto: null },
  { name: 'derived over source classes', cloud: () => { const c = source(); c.attachDerivedClassification(Uint8Array.from([2, 2, 5, 6, 1, 2]), 'm@1'); return c; }, fill: 'CLASSES_DERIVED', auto: null },
  { name: 'derived and filled', cloud: () => { const c = source(); c.attachDerivedClassification(Uint8Array.from([2, 2, 6, 5, 5, 2]), 'm@1', { filled: true }); return c; }, fill: 'ALREADY_FILLED', auto: 'FILE_CLASSES_PRESENT' },
  { name: 'origin unknown', cloud: () => { const c = source(); c.markClassOriginUnknown(); return c; }, fill: 'CLASS_ORIGIN_UNKNOWN', auto: null },
  { name: 'no classification', cloud: () => bare(), fill: 'NO_FILE_CLASSES', auto: null },
  { name: 'streaming', cloud: () => null, fill: 'STREAMING_SCAN', auto: 'STREAMING_SCAN' },
  { name: 'source classes with gaps, coordinates in degrees', cloud: () => source(), crs: DEGREES, fill: 'COORDINATES_IN_DEGREES', auto: 'FILE_CLASSES_PRESENT' },
  { name: 'no classification, coordinates in degrees', cloud: () => bare(), crs: DEGREES, fill: 'NO_FILE_CLASSES', auto: 'COORDINATES_IN_DEGREES' },
  // Restore has nothing of the file's to bring back, or nothing a fill could use.
  { name: 'derived over no classes, then cleared', cloud: () => { const c = bare(); c.attachDerivedClassification(Uint8Array.from([2, 2, 5, 6, 1, 2]), 'm@1'); cleared(c); return c; }, fill: 'CLASSES_CLEARED', auto: null },
  { name: 'derived over unclassified source codes', cloud: () => { const c = source([1, 1, 0, 1, 0, 1]); c.attachDerivedClassification(Uint8Array.from([2, 2, 5, 6, 1, 2]), 'm@1'); return c; }, fill: 'CLASSES_DERIVED', auto: null },
  { name: 'derived over classes of unknown origin', cloud: () => { const c = source(); c.markClassOriginUnknown(); c.attachDerivedClassification(Uint8Array.from([2, 2, 5, 6, 1, 2]), 'm@1'); return c; }, fill: 'CLASSES_DERIVED', auto: null },
];

function cleared(c: PointCloud): void {
  const before = c.classification!.slice();
  c.classification!.fill(1);
  c.setClassificationState('cleared', undefined, before);
}

/**
 * Every state in a frame in degrees and in one with an unreadable height
 * unit. A gate that let the run go ahead now gives the frame's refusal; one
 * that refused keeps its code.
 */
const FRAMES: ReadonlyArray<readonly [string, CrsInfo, string]> = [
  ['coordinates in degrees', DEGREES, 'COORDINATES_IN_DEGREES'],
  ['height unit unreadable', HEIGHT_UNREADABLE, 'HEIGHT_UNIT_UNREADABLE'],
];
const ALL_CASES: readonly ClassStateCase[] = [
  ...CASES,
  ...CASES.filter((c) => !c.crs).flatMap((c) => FRAMES.map(([frame, crs, code]): ClassStateCase => ({
    name: `${c.name} [${frame}]`, cloud: c.cloud, crs,
    fill: c.fill ?? code, auto: c.auto ?? code,
  }))),
];

/** The shell over one cloud: what the Process Studio reads. */
function shellOver(cloud: PointCloud | null, crs: CrsInfo): ProcessStudioShell {
  const viewer: StudioViewer = {
    streamingCloud: cloud ? null : { sourcePointCount: 6 },
    clouds: () => (cloud ? ['a'] : []),
    getCloud: (id) => (cloud && id === 'a' ? { name: 'a.las', pointCount: cloud.pointCount, metadata: { crs } } : undefined),
    measure: { datumResolved: true, setKind: () => {} },
    setMeasureMode: () => {},
  };
  const codes = cloud?.classification ? [...new Set(cloud.classification)].sort((x, y) => x - y) : [];
  return {
    getViewer: () => viewer,
    getActiveCloud: () => cloud,
    getActiveLayerId: () => (cloud ? 'a' : 'stream'),
    crsService: { current: () => crs, context: () => spatialContextFrom(crs) },
    classLegend: { presentCodes: () => codes, classificationIsDerived: () => cloud?.classificationIsDerived === true },
    resolveLayerCrs: (_n, detected) => detected ?? null,
    soloLayer: () => {},
    classifyScan: () => {},
    focusCrs: () => {},
    focusLayers: () => {},
    addDataset: () => {},
  };
}

/** The deps the actions run with over one cloud: the same active scan, the same frame. */
function actionDeps(cloud: PointCloud | null, crs: CrsInfo): { d: ClassifyActionsDeps; toasts: string[] } {
  const toasts: string[] = [];
  const d = {
    viewer: {
      getCloud: (id: string) => (cloud && id === 'a' ? cloud : undefined),
      classificationEpoch: () => 0,
      applyDerivedClassification: (_id: string, codes: Uint8Array, method?: string, run?: object) => { cloud?.attachDerivedClassification(codes, method, run); return true; },
      applyClassVisibility: () => {},
      hasStreamingCloud: !cloud,
    },
    activeId: () => (cloud ? 'a' : null),
    crsService: { crsRevision: () => 1, context: () => spatialContextFrom(crs) },
    toast: (m: string) => toasts.push(m),
    legend: new ClassLegendPanel(),
    afterDerive: () => {},
  } as unknown as ClassifyActionsDeps;
  return { d, toasts };
}

const OK = (n: number) => ({
  codes: new Uint8Array(n).fill(2), counts: { 2: n }, confidence: 0.4, warnings: [],
  classifier: { method: 'olv.class.derived-heuristic@3' }, gridWidth: 4,
});

async function factsOf(c: ClassStateCase): Promise<ScanFacts> {
  const { createProcessStudioFromShell } = await import('../src/app/processStudioMount');
  const facts = createProcessStudioFromShell(shellOver(c.cloud(), c.crs ?? METRE)).facts();
  expect(facts).not.toBeNull();
  return facts!;
}

describe('Process Studio readiness follows the class actions on every class state', () => {
  beforeEach(() => { derive.mockReset(); derive.mockResolvedValue(OK(6)); });

  for (const c of ALL_CASES) {
    it(`${c.name}: Fill unclassified`, async () => {
      const { runFillUnclassified } = await import('../src/app/classifyActions');
      const facts = await factsOf(c);
      const verdict = capabilityFor(evaluateCapabilities({ scans: [facts] }), 'classify-gaps')!;

      const cloud = c.cloud();
      const crs = c.crs ?? METRE;
      const { d } = actionDeps(cloud, crs);
      const note = await runFillUnclassified(d);
      const ran = derive.mock.calls.length > 0;

      // The gate the table names, on the cloud the action ran on.
      const gate = fillUnclassifiedRefusal(c.cloud(), { streaming: !c.cloud(), frame: spatialContextFrom(crs) });
      expect(gate?.code ?? null).toBe(c.fill);
      if (c.fill === null) {
        expect(ran).toBe(true);
        expect(verdict.readiness).not.toBe('blocked');
      } else {
        expect(ran).toBe(false);
        expect(verdict.readiness).toBe('blocked');
        expect(verdict.reasonCode).toBe(c.fill);
        expect(verdict.reason).toBe(gate!.reason);
        expect(note).toBe(gate!.message);
        // Plain words: why, and what to do or what holds.
        expect(verdict.reason).not.toMatch(/—/);
        expect(verdict.reason.length).toBeGreaterThan(30);
      }
    });

    it(`${c.name}: Auto-classify`, async () => {
      const { runDeriveClassification } = await import('../src/app/classifyActions');
      const facts = await factsOf(c);
      const crs = c.crs ?? METRE;
      const { d } = actionDeps(c.cloud(), crs);
      const note = await runDeriveClassification(d);
      const ran = derive.mock.calls.length > 0;

      const gate = autoClassifyRefusal(c.cloud(), { streaming: !c.cloud(), frame: spatialContextFrom(crs) });
      expect(gate?.code ?? null).toBe(c.auto);
      expect(ran).toBe(c.auto === null);
      expect(autoClassifyRefusalOf(facts)?.code ?? null).toBe(c.auto);
      if (gate) expect(note).toBe(gate.message);

      // Auto-classify is offered, as a step or as an alternative, only where its run goes ahead.
      const offered = preflightAll({ scans: [facts], spatial: spatialContextFrom(crs), datumResolved: true })
        .some((p) => p.remediations.some((r) => r.action === 'classify-scan' || r.action === 'auto-classify-instead'));
      if (c.auto !== null) expect(offered).toBe(false);

      // The Classify stage is shown only where one of the two runs goes ahead.
      const stage = adaptiveStages({ scans: [facts] }).find((s) => s.id === 'classify')!;
      expect(stage.relevant).toBe(c.fill === null || c.auto === null);
    });
  }
});

const DERIVED_CODES = Uint8Array.from([2, 2, 5, 6, 1, 2]);

/** The cloud after Restore earlier classes, or null when Restore has nothing to bring back. */
function restored(cloud: PointCloud | null): PointCloud | null {
  if (!cloud || !canRestoreOriginal(cloud)) return null;
  cloud.classification!.set(cloud.originalClassification!);
  cloud.setClassificationState('source');
  return cloud;
}

/** The cloud after Clear classes. */
function clearedCopy(cloud: PointCloud | null): PointCloud | null {
  if (!cloud?.classification) return null;
  cleared(cloud);
  return cloud;
}

/** The cloud after Auto-classify. */
function derivedCopy(cloud: PointCloud | null): PointCloud | null {
  cloud?.attachDerivedClassification(DERIVED_CODES.slice(), 'm@1');
  return cloud;
}

const NAMES_AUTO = /\b(?:use|run) Auto-classify\b/i;
const NAMES_FILL = /\buse Fill unclassified\b/i;
const NAMES_CLEAR = /\bpress Clear classes\b/i;
const NAMES_RESTORE = /\bRestore\b/;
const FILES_CLEARED = /the file's classes were cleared/i;

describe('every reason and remedy names only a step that runs and leads where it says', () => {
  beforeEach(() => { derive.mockReset(); derive.mockResolvedValue(OK(6)); });

  for (const c of ALL_CASES) {
    it(c.name, async () => {
      const crs = c.crs ?? METRE;
      const frame = spatialContextFrom(crs);
      const ctx = (cloud: PointCloud | null) => ({ streaming: !cloud, frame });
      const facts = await factsOf(c);
      const fill = fillUnclassifiedRefusal(c.cloud(), ctx(c.cloud()));
      const auto = autoClassifyRefusal(c.cloud(), ctx(c.cloud()));
      const stage = adaptiveStages({ scans: [facts] }).find((s) => s.id === 'classify')!;
      // The Classes page's caption before a click does not read the frame (the
      // run's own note says it), so it is checked in the projected frame only.
      const offer = c.cloud() && !c.crs ? classifyOfferFor(c.cloud()) : null;

      // The Process Studio row, the Classify stage and the run say the same.
      const row = capabilityFor(evaluateCapabilities({ scans: [facts] }), 'classify-gaps')!;
      if (fill) expect(row.reason).toBe(fill.reason);
      if (fill && auto) expect(stage.reason).toBe(fill.reason);

      const texts = [fill?.reason, fill?.message, auto?.reason, auto?.message, stage.reason, offer?.reason]
        .filter((t): t is string => typeof t === 'string');
      for (const t of texts) {
        if (NAMES_AUTO.test(t)) expect(auto, t).toBeNull();
        if (NAMES_FILL.test(t)) expect(fill, t).toBeNull();
        if (NAMES_CLEAR.test(t)) expect(autoClassifyRefusal(clearedCopy(c.cloud()), ctx(c.cloud())), t).toBeNull();
        if (NAMES_RESTORE.test(t)) {
          // Restore is shown, and what it brings back can be filled in this frame.
          expect(canRestoreOriginal(c.cloud() ?? undefined), t).toBe(true);
          expect(fillUnclassifiedRefusal(restored(c.cloud()), ctx(c.cloud())), t).toBeNull();
        }
        if (FILES_CLEARED.test(t)) {
          const cloud = c.cloud()!;
          expect(cloud.originalClassification, t).toBeDefined();
          expect(cloud.sourceClassOriginUnknown, t).toBe(false);
        }
      }
    });

    it(`${c.name}: remedies`, async () => {
      const crs = c.crs ?? METRE;
      const facts = await factsOf(c);
      const input = { spatial: spatialContextFrom(crs), datumResolved: true };
      for (const p of preflightAll({ scans: [facts], ...input })) {
        for (const r of p.remediations) {
          if (r.action !== 'classify-scan' && r.action !== 'auto-classify-instead') continue;
          // Offered only where Auto-classify runs, and never on a scan already derived.
          expect(autoClassifyRefusalOf(facts), `${p.tool}: ${r.label}`).toBeNull();
          expect(c.cloud()?.classificationProvenance, `${p.tool}: ${r.label}`).not.toBe('derived');
          // An alternative says what it does; a step must lift its blocked row.
          if (r.note !== undefined) { expect(r.note).not.toMatch(/check this row again/); continue; }
          if (p.status !== 'blocked') continue;
          const after = derivedCopy(c.cloud());
          const { createProcessStudioFromShell } = await import('../src/app/processStudioMount');
          const next = createProcessStudioFromShell(shellOver(after, crs)).facts()!;
          const again = preflightAll({ scans: [next], ...input }).find((q) => q.tool === p.tool)!;
          expect(again.status, `${p.tool}: ${r.label}`).not.toBe('blocked');
        }
      }
    });
  }
});

describe('the fallback from the facts alone never reads ready where the fill refuses', () => {
  const base: ScanFacts = {
    kind: 'static', coverage: 'full', crs: METRE, pointCount: 6, hasRgb: false, hasIntensity: false, hasGpsTime: false,
    hasReturnNumber: false, hasPointSourceId: false, classification: 'partial', classificationProvenance: 'producer',
    groundClassified: false, hasBuildingClass: false,
  };
  const rows: ReadonlyArray<readonly [string, Partial<ScanFacts>, string | null]> = [
    ['producer, partial', {}, null],
    ['manual, partial', { classificationProvenance: 'manual' }, null],
    ['producer, full', { classification: 'full' }, 'ALREADY_CLASSIFIED'],
    ['cleared', { classificationProvenance: 'cleared' }, 'CLASSES_CLEARED'],
    ['derived', { classificationProvenance: 'derived' }, 'CLASSES_DERIVED'],
    ['unknown origin', { classificationProvenance: 'unknown' }, 'CLASS_ORIGIN_UNKNOWN'],
    ['no classification', { classification: 'none', classificationProvenance: 'none' }, 'NO_FILE_CLASSES'],
    ['streaming', { kind: 'streaming', coverage: 'resident-only' }, 'STREAMING_SCAN'],
  ];
  for (const [name, over, code] of rows) {
    it(name, () => {
      const v = capabilityFor(evaluateCapabilities({ scans: [{ ...base, ...over }] }), 'classify-gaps')!;
      if (code === null) expect(v.readiness).not.toBe('blocked');
      else expect(v).toMatchObject({ readiness: 'blocked', reasonCode: code });
    });
  }
});
