/**
 * The run path of Auto-classify and Fill unclassified, driven through the real
 * actions with the classifier mocked: what reaches the GPU class mask, what a
 * degenerate result does, what a streaming scan is told, what the note beside
 * the button receives, and what happens when the scan changes mid-run.
 */

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { PointCloud } from '../src/model/PointCloud';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { SyncFallbackRefusedError } from '../src/workers/syncFallbackRefusedError';
import { installFakeDom } from './support/measurePanelDom';
import { ClassEditHistory, recordClassEdit } from '../src/render/measure/classEditHistory';
import type { ClassifyActionsDeps } from '../src/app/classifyActions';
import type { DerivedRunMark } from '../src/model/PointCloud';

const derive = vi.hoisted(() => vi.fn());
vi.mock('../src/render/class/deriveClassificationAsync', async (importOriginal) => ({ ...(await importOriginal<object>()), deriveClassificationAsync: derive }));
vi.mock('../src/render/class/classifierCues', () => ({ classifierOptions: () => ({}), classifierVerticalRefusal: () => null, classifierHorizontalRefusal: () => null }));

beforeAll(() => installFakeDom({ fragment: true }));

function cloudOf(classification?: number[]): PointCloud {
  const n = classification?.length ?? 6;
  return new PointCloud({
    positions: new Float32Array(n * 3).map((_, i) => i), origin: [0, 0, 0], sourceFormat: classification ? 'las' : 'ply', name: 'a',
    ...(classification ? { classification: Uint8Array.from(classification) } : {}),
  });
}

const OK = (n: number) => ({
  codes: new Uint8Array(n).fill(2), counts: { 2: n }, confidence: 0.4, warnings: [],
  classifier: { method: 'olv.class.derived-heuristic@3' }, gridWidth: 4,
});

function deps(cloud: PointCloud | undefined, over: Partial<Record<string, unknown>> = {}) {
  const toasts: string[] = [];
  const legend = new ClassLegendPanel();
  const applyClassVisibility = vi.fn();
  const applied: Uint8Array[] = [];
  let active: string | null = 'a';
  const d = {
    viewer: {
      getCloud: (id: string) => (id === 'a' ? cloud : undefined),
      classificationEpoch: () => 0,
      applyDerivedClassification: (_id: string, codes: Uint8Array, method?: string) => { applied.push(codes); cloud?.attachDerivedClassification(codes, method); return true; },
      applyClassVisibility,
      hasStreamingCloud: false,
      ...(over.viewer as object),
    },
    activeId: () => active,
    crsService: { crsRevision: () => 1, context: () => ({}) },
    toast: (m: string) => toasts.push(m),
    legend,
    afterDerive: vi.fn(),
  } as unknown as ClassifyActionsDeps;
  return { d, toasts, legend, applyClassVisibility, applied, setActive: (id: string | null) => { active = id; } };
}

describe('Auto-classify run path', () => {
  beforeEach(() => { derive.mockReset(); });

  it('passes the Withheld flags to the classifier, as Fill unclassified does', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const flags = Uint8Array.from([0, 0x80, 0, 0, 0, 0]);
    const cloud = new PointCloud({ positions: new Float32Array(18).map((_, i) => i), origin: [0, 0, 0], sourceFormat: 'ply', name: 'a', classificationFlags: flags });
    const { d } = deps(cloud);
    derive.mockResolvedValue(OK(6));
    await runDeriveClassification(d);
    expect(derive.mock.calls[0]![2].classificationFlags).toBe(flags);
  });

  it('applies the reset legend filter to the GPU mask', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d, legend, applyClassVisibility } = deps(cloud);
    derive.mockResolvedValue(OK(6));
    await runDeriveClassification(d);
    expect(applyClassVisibility).toHaveBeenCalledTimes(1);
    expect(applyClassVisibility.mock.calls[0]![0]).toBe(legend.getVisibility());
    expect(legend.getVisibility().isFiltered()).toBe(false);
  });

  it('records the support figure on the scan it ran on, so undo takes it back', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d } = deps(cloud, { viewer: { applyDerivedClassification: (_id: string, codes: Uint8Array, method?: string, run?: object) => { cloud.attachDerivedClassification(codes, method, run); return true; } } });
    derive.mockResolvedValue(OK(6));
    await runDeriveClassification(d);
    expect(cloud.classMark.support).toBeCloseTo(0.4, 9);
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).not.toMatch(/lastDerivedConfidence/);
    expect(readFileSync(new URL('../src/app/scanSummaryFacts.ts', import.meta.url), 'utf8')).toMatch(/classConfidence: cloud\?\.classMark\.support \?\? null/);
  });

  it('does not apply a result the classifier could not compute', async () => {
    const { runDeriveClassification, runFillUnclassified } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d, toasts, applied } = deps(cloud);
    derive.mockResolvedValue({ ...OK(6), codes: new Uint8Array(6).fill(1), counts: { 1: 6 }, gridWidth: 0, warnings: ['Classification not computed (insufficient or degenerate geometry).'] });
    const note = await runDeriveClassification(d);
    expect(applied).toHaveLength(0);
    expect(cloud.classification).toBeUndefined();
    expect(note).toMatch(/^Auto-classify · not run: Classification not computed/);
    expect(toasts.at(-1)).toBe(note);

    const classified = cloudOf([2, 2, 6, 1, 1, 0]);
    const f = deps(classified);
    await runFillUnclassified(f.d);
    expect(f.applied).toHaveLength(0);
    expect(Array.from(classified.classification!)).toEqual([2, 2, 6, 1, 1, 0]);
    expect(f.toasts.at(-1)).toMatch(/^Fill unclassified · not run: Classification not computed/);
  });

  it('tells a streaming scan it needs a fully loaded one', async () => {
    const { runDeriveClassification, runFillUnclassified } = await import('../src/app/classifyActions');
    const { d, toasts, setActive } = deps(undefined, { viewer: { hasStreamingCloud: true } });
    setActive(null);
    const note = await runDeriveClassification(d);
    expect(note).toBe('Auto-classify needs a fully loaded scan and does not run on a streaming one.');
    await runFillUnclassified(d);
    expect(toasts.at(-1)).toBe('Fill unclassified needs a fully loaded scan and does not run on a streaming one.');
    expect(toasts.join(' ')).not.toMatch(/open a scan first/);
  });

  it('says so when a run is already going', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d } = deps(cloud);
    let release: (v: unknown) => void = () => {};
    derive.mockReturnValue(new Promise((r) => { release = r; }));
    const first = runDeriveClassification(d);
    const second = await runDeriveClassification(d);
    expect(second).toMatch(/^Auto-classify is already running/);
    release(OK(6));
    await first;
  });

  it('returns a refusal from the worker for the note beside the button', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const { d, legend } = deps(cloudOf());
    const err = new SyncFallbackRefusedError({ stage: 'classify', points: 2_000_000, limit: 1_000_000 });
    derive.mockRejectedValue(err);
    const show = vi.spyOn(legend, 'show');
    const note = await runDeriveClassification(d);
    expect(note).toBe(err.userMessage);
    expect(show).toHaveBeenCalled();
  });

  it('Fill unclassified reports a worker refusal like Auto-classify does', async () => {
    const { runFillUnclassified } = await import('../src/app/classifyActions');
    const { d, toasts, legend } = deps(cloudOf([2, 2, 6, 1, 1, 0]));
    const err = new SyncFallbackRefusedError({ stage: 'classify', points: 2_000_000, limit: 1_000_000 });
    derive.mockRejectedValue(err);
    const notice = vi.spyOn(legend, 'setUnavailableNotice');
    await runFillUnclassified(d);
    expect(toasts.at(-1)).toBe(`Fill unclassified · ${err.userMessage}`);
    expect(notice).toHaveBeenCalledWith(err.userMessage);
  });

  it('says why when the scan changed while it ran, and keeps quiet about the old scan', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d, toasts, applied, setActive } = deps(cloud);
    let signal: AbortSignal | undefined;
    derive.mockImplementation(async (_p: unknown, _n: unknown, _o: unknown, s: AbortSignal, _l: unknown, onPhase: (p: string) => void) => {
      signal = s;
      onPhase('Filtering ground');
      setActive('b');
      onPhase('Classifying');
      return OK(6);
    });
    const note = await runDeriveClassification(d);
    expect(applied).toHaveLength(0);
    expect(toasts.join(' ')).not.toMatch(/Filtering ground|Classifying…/);
    expect(note).toBe('Auto-classify · the scan, its coordinate system or its up axis changed while it ran, so nothing was applied. Run it again.');
    expect(toasts.at(-1)).toBe(note);
    // The worker is told to stop as soon as the run is for a scan no longer shown.
    expect(signal?.aborted).toBe(true);
  });

  it('carries the phase and fraction on the status, not in a toast per phase', async () => {
    const { runDeriveClassification, onClassifyStatus } = await import('../src/app/classifyActions');
    const { d, toasts } = deps(cloudOf());
    const fractions: Array<number | undefined> = [];
    const phases: Array<string | undefined> = [];
    const off = onClassifyStatus((st) => { if (st.running) { fractions.push(st.fraction); phases.push(st.phase); } });
    derive.mockImplementation(async (_p: unknown, _n: unknown, _o: unknown, _s: unknown, _l: unknown, onPhase: (p: string, f?: number) => void) => {
      onPhase('Classifying');
      onPhase('Classifying', 0.25);
      onPhase('Classifying', 0.5);
      return OK(6);
    });
    await runDeriveClassification(d);
    expect(toasts.filter((t) => /Classifying…/.test(t))).toHaveLength(0);
    expect(fractions).toContain(0.5);
    expect(phases).toContain('Classifying');
    // One toast as it starts, one when it is done.
    expect(toasts).toHaveLength(2);
    off();
  });

  it('ends with a short derived toast and hands the full result to the status', async () => {
    const { runDeriveClassification, onClassifyStatus } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d, toasts } = deps(cloud, { viewer: { classificationEpoch: () => 7 } });
    const done: unknown[] = [];
    const off = onClassifyStatus((st) => { if (!st.running) done.push(st); });
    derive.mockResolvedValue({ ...OK(6), codes: Uint8Array.from([2, 2, 2, 2, 6, 3]), counts: { 2: 4, 6: 1, 3: 1 }, warnings: ['Sparse ground support.', 'Coarse grid.'], notes: ['RGB vegetation index'] });
    expect(await runDeriveClassification(d)).toBeUndefined();
    expect(toasts.at(-1)).toBe('Auto-classify done (derived, heuristic): Ground 67% · Low Vegetation 17% · Building 17%. Details are on the Classes page.');
    expect(done.at(-1)).toEqual({
      running: false,
      result: {
        label: 'Auto-classify', scanId: 'a', epoch: 7, filled: false,
        counts: [{ code: 2, count: 4 }, { code: 3, count: 1 }, { code: 6, count: 1 }], total: 6,
        support: 0.4, warnings: ['Sparse ground support.', 'Coarse grid.'], notes: ['RGB vegetation index'],
      },
    });
    off();
  });

  it('names Fill unclassified when the file has classes and gaps, and Clear when it has no gaps', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const gaps = deps(cloudOf([2, 2, 6, 1]));
    expect(await runDeriveClassification(gaps.d)).toBe('Auto-classify · this scan already has classes from the file, so they stay. Use Fill unclassified points to classify only the unclassified ones.');
    const full = deps(cloudOf([2, 2, 6, 5]));
    expect(await runDeriveClassification(full.d)).toBe('Auto-classify · this scan already has classes from the file, so they stay. Press Clear classes first to replace them.');
    expect(derive).not.toHaveBeenCalled();
  });

  it('Fill unclassified reports only the points it filled, and marks the legend filled', async () => {
    const { runFillUnclassified, onClassifyStatus } = await import('../src/app/classifyActions');
    const cloud = cloudOf([2, 2, 6, 1, 1, 0]);
    // The Viewer writes the derived codes into the cloud's own buffer through
    // the undo history, so the counts must be taken before the apply.
    const history = new ClassEditHistory();
    const { d, toasts, legend } = deps(cloud, { viewer: { applyDerivedClassification: (_id: string, codes: Uint8Array, method?: string, run?: DerivedRunMark) => { recordClassEdit(history, cloud, (buf) => buf.set(codes), 'derived', method, run); return true; } } });
    const prov = vi.spyOn(legend, 'setDerivedProvenance');
    const done: Array<{ result?: unknown }> = [];
    const off = onClassifyStatus((st) => { if (!st.running) done.push(st); });
    derive.mockResolvedValue({ ...OK(6), codes: Uint8Array.from([2, 2, 6, 3, 2, 1]), counts: { 2: 3, 6: 1, 3: 1, 1: 1 } });
    await runFillUnclassified(d);
    expect(toasts.at(-1)).toBe("Fill unclassified done (derived, heuristic): 3 points classified, the file's own classes kept. Details are on the Classes page.");
    expect(done.at(-1)!.result).toMatchObject({ label: 'Fill unclassified', filled: true, total: 3, counts: [{ code: 1, count: 1 }, { code: 2, count: 1 }, { code: 3, count: 1 }] });
    expect(prov).toHaveBeenLastCalledWith(true, expect.objectContaining({ filled: true }));
    expect(Array.from(cloud.classification!)).toEqual([2, 2, 6, 3, 2, 1]);
    off();
  });

  it('Fill unclassified names one point in the singular', async () => {
    const { runFillUnclassified } = await import('../src/app/classifyActions');
    const cloud = cloudOf([2, 2, 6, 5, 5, 1]);
    const { d, toasts } = deps(cloud);
    derive.mockResolvedValue({ ...OK(6), codes: Uint8Array.from([2, 2, 6, 5, 5, 2]), counts: { 2: 3, 6: 1, 5: 2 } });
    await runFillUnclassified(d);
    expect(toasts[0]).toBe('Fill unclassified · deriving 1 point (producer classes kept)…');
    expect(toasts.at(-1)).toBe("Fill unclassified done (derived, heuristic): 1 point classified, the file's own classes kept. Details are on the Classes page.");
  });

  it('puts the reason a run stopped on the final status, for a run the panel did not start', async () => {
    const { runDeriveClassification, onClassifyStatus } = await import('../src/app/classifyActions');
    const { d } = deps(cloudOf());
    const done: Array<{ note?: string }> = [];
    const off = onClassifyStatus((st) => { if (!st.running) done.push(st); });
    derive.mockResolvedValue({ ...OK(6), gridWidth: 0, warnings: ['Classification not computed (x).'] });
    const note = await runDeriveClassification(d);
    expect(done.at(-1)!.note).toBe(note);
    off();
  });

  it('reports its status while it runs and stops on cancel without changing anything', async () => {
    const { runDeriveClassification, classifyStatus, onClassifyStatus, cancelClassify } = await import('../src/app/classifyActions');
    const cloud = cloudOf();
    const { d, applied } = deps(cloud);
    const seen: boolean[] = [];
    const off = onClassifyStatus((st) => seen.push(st.running));
    derive.mockImplementation((_p: unknown, _n: unknown, _o: unknown, s: AbortSignal) => new Promise((_r, reject) => {
      s.addEventListener('abort', () => reject(new DOMException('Classification aborted', 'AbortError')));
    }));
    const run = runDeriveClassification(d);
    expect(classifyStatus()).toMatchObject({ running: true, label: 'Auto-classify', scanId: 'a' });
    expect(cancelClassify()).toBe(true);
    expect(await run).toBe('Auto-classify · stopped. Nothing was changed.');
    expect(applied).toHaveLength(0);
    expect(classifyStatus().running).toBe(false);
    expect(seen).toEqual([true, false]);
    expect(cancelClassify()).toBe(false);
    off();
  });
});
