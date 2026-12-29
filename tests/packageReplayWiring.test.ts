/**
 * packageReplayWiring.test.ts: the replay inputs from the author's choice to
 * the recipient's panel. The dialog, panel and download are recorders; the
 * package, the points and the terrain are real.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewPackageChoices, ReviewPackageDialogInput } from '../src/ui/reviewPackageDialog';
import type { ReplayStatus, ReviewPanelOptions } from '../src/ui/reviewPanel';

/** `stops` is how many reads the author stops before the one that is let through. */
const dialog = vi.hoisted(() => ({ next: null as unknown, inputs: [] as unknown[], stops: 0 }));
vi.mock('../src/ui/reviewPackageDialog', () => ({
  openReviewPackageDialog: async (input: ReviewPackageDialogInput) => {
    dialog.inputs.push(input);
    const next = dialog.next as ReviewPackageChoices | null;
    for (let i = 0; i <= dialog.stops && (next?.replayInputs || dialog.stops > 0); i++) {
      const stop = new AbortController();
      const read = input.replayInputs?.read(stop.signal);
      if (i < dialog.stops) stop.abort();
      await read;
      if (i === dialog.stops - 1 && !next?.replayInputs) break;
    }
    return next;
  },
}));
interface PanelRecord { readonly opts: ReviewPanelOptions; readonly replays: Array<[string, ReplayStatus]> }
const panels = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: unknown) => {
    const rec = { opts, replays: [] as unknown[] };
    panels.push(rec);
    return { element: {}, setSource() {}, setRestore() {}, setReplay: (c: string, s: unknown) => rec.replays.push([c, s]), dispose() {} };
  },
}));
const downloads = vi.hoisted(() => [] as Blob[]);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob) => downloads.push(blob) }));

import { createReviewPackage, openReviewPackageFile, type ReviewShell } from '../src/app/reviewPackageWiring';
import { serializeSession, type InspectionSession } from '../src/io/session';
import { recordAreaRun, type AreaPoints } from '../src/terrain/export/areaRunFacts';
import { receiptMarginNote } from '../src/app/areaReceiptReplay';
import { REPLAY_PATHS } from '../src/review/replayEntry';
import { makeScene, sceneViewer, type Scene } from './helpers/repeatScene';

let scene: Scene;
beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).document = { body: { append: () => {} } };
  scene = await makeScene();
}, 120_000);
beforeEach(() => { dialog.next = null; dialog.inputs.length = 0; dialog.stops = 0; panels.length = 0; downloads.length = 0; });
afterEach(() => vi.restoreAllMocks());

const lastPanel = (): PanelRecord => panels.at(-1) as PanelRecord;
const session = (): string => serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [] } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
const choices = (over: Partial<ReviewPackageChoices> = {}): ReviewPackageChoices => ({
  title: 'Stockpile', project: {}, findings: [], includeReport: false, includeOverview: false, includeScans: false, includeOtherViews: false,
  includeComparison: false, includeImageLayer: false, acquired: { before: null, after: null }, ...over,
});

/** The scan open with its area terrain on screen. */
function author(over: Partial<ReviewShell> = {}, reread: (signal?: AbortSignal) => Promise<AreaPoints> = async () => scene.read) {
  const dtm = { ...scene.dtm };
  const seen = { reads: 0, toasts: [] as string[], result: { dtm, execution: scene.execution, drawnArea: true } as unknown };
  recordAreaRun(dtm, scene.run, (signal) => { seen.reads++; return reread(signal); });
  const shell = {
    viewer: Object.assign(sceneViewer(scene.cloud), { getCloud: () => undefined }), stableIdFor: () => 'S1', sessionJson: async () => session(), heldComparison: () => null,
    measurementFigure: async () => [], report: async () => [], terrainResult: () => seen.result,
    toast: (t: string) => seen.toasts.push(t), setBusy: () => {}, ...over,
  } as unknown as ReviewShell;
  return { shell, seen };
}
/** A page with no scan, session or terrain. */
const recipient = (viewer: object = { clouds: () => [], streamingCloud: null, streamingDecoder: null }) => ({
  viewer, stableIdFor: () => null, toast: (t: string) => { throw new Error(t); }, setBusy: () => {},
}) as unknown as ReviewShell;

async function madePackage(): Promise<File> {
  dialog.next = choices({ replayInputs: true });
  const a = author();
  await createReviewPackage(a.shell);
  expect(a.seen.toasts).toEqual([]);
  lastPanel().opts.download!();
  return new File([downloads.at(-1)!], 'stockpile.olvreview');
}
const ended = (check: string): Promise<ReplayStatus> => vi.waitFor(() => {
  const last = lastPanel().replays.at(-1);
  if (!last || last[0] !== check || last[1].kind === 'running') throw new Error('still running');
  return last[1];
}, { timeout: 60_000 });

describe('the author', { timeout: 120_000 }, () => {
  it('is offered the inputs, and nothing is read or packaged unless they are ticked', async () => {
    dialog.next = choices();
    const { shell, seen } = author();
    await createReviewPackage(shell);
    const offered = (dialog.inputs[0] as ReviewPackageDialogInput).replayInputs!;
    expect(offered).toMatchObject({ unavailable: null });
    expect(offered.rows).toBe(scene.read.xyz.length / 3);
    expect(seen.reads).toBe(0);
    expect(lastPanel().opts.manifest.version).toBe(1);
    expect(lastPanel().opts.replay).toBeUndefined();
  });

  it('is offered none without an area terrain on screen', async () => {
    await createReviewPackage(author({ terrainResult: () => null }).shell);
    await createReviewPackage(author({ terrainResult: () => ({ dtm: scene.dtm }) as never }).shell);
    expect(dialog.inputs.map((i) => (i as ReviewPackageDialogInput).replayInputs)).toEqual([undefined, undefined]);
  });

  it('can still make a package when the inputs cannot be stated', async () => {
    dialog.next = choices();
    const { shell, seen } = author();
    recordAreaRun((seen.result as { dtm: object }).dtm, { ...scene.run, params: { ...scene.run.params, holdoutSeed: Number.NaN } });
    await createReviewPackage(shell);
    expect((dialog.inputs[0] as ReviewPackageDialogInput).replayInputs).toBeUndefined();
    expect(seen.toasts).toEqual([expect.stringMatching(/^The terrain replay inputs cannot be offered: .*holdoutSeed is not a finite number/)]);
    expect(lastPanel().opts.manifest.version).toBe(1);
  });

  it('gets a format 2 package when they are ticked, and a format 1 copy without them', async () => {
    await madePackage();
    const { manifest, formatOne } = lastPanel().opts;
    expect(manifest).toMatchObject({ version: 2, replay: { kind: 'area-terrain', sourceId: 'S1', ...REPLAY_PATHS } });
    expect(formatOne!.omitted).toEqual(['Terrain replay inputs (s.copc.laz)']);
  });

  it('can stop the read, and gets no package, no message and no trace of the stopped read', async () => {
    const untilStopped = (signal?: AbortSignal): Promise<AreaPoints> => new Promise((_, reject) => {
      if (signal?.aborted) reject(signal.reason as Error);
      signal?.addEventListener('abort', () => reject(signal.reason as Error));
    });
    dialog.stops = 1;
    const closed = author({}, untilStopped);
    await createReviewPackage(closed.shell);
    expect([closed.seen.reads, closed.seen.toasts, panels.length, downloads.length]).toEqual([1, [], 0, 0]);

    dialog.next = choices();
    const without = author({}, untilStopped);
    await createReviewPackage(without.shell);
    expect(lastPanel().opts.manifest.version).toBe(1);
    expect((lastPanel().opts.notes ?? []).join()).not.toContain('replay');

    dialog.next = choices({ replayInputs: true });
    let reads = 0;
    const again = author({}, (signal) => (reads++ === 0 ? untilStopped(signal) : Promise.resolve(scene.read)));
    await createReviewPackage(again.shell);
    expect(again.seen.reads).toBe(2);
    expect(lastPanel().opts.manifest).toMatchObject({ version: 2, replay: { kind: 'area-terrain' } });
    expect((lastPanel().opts.notes ?? []).join()).not.toContain('left out: ');
  });

  it('gets a package without them, and the reason, when the terrain changes or the scan gives other points', async () => {
    dialog.next = choices({ replayInputs: true });
    const changed = author({}, async () => { changed.seen.result = null; return scene.read; });
    await createReviewPackage(changed.shell);
    expect(lastPanel().opts.manifest.version).toBe(1);
    expect(lastPanel().opts.notes).toContain('The terrain replay inputs are left out: the terrain on screen changed.');
    await createReviewPackage(author({}, async () => { throw new Error('the scan gives other points'); }).shell);
    expect(lastPanel().opts.notes).toContain('The terrain replay inputs are left out: the scan gives other points.');
  });
});

describe('the recipient', { timeout: 120_000 }, () => {
  it('computes the terrain with no scan open, and the scan stays unchecked', async () => {
    await openReviewPackageFile(await madePackage(), recipient());
    expect(lastPanel().replays).toEqual([]);
    lastPanel().opts.replay!.run('terrain');
    const said = await ended('terrain');
    expect(said).toMatchObject({ kind: 'same', notChecked: { summary: expect.stringMatching(/^Not checked: [5-9] parts of the receipt, listed last\.$/) } });
    expect(said.kind === 'same' && said.notChecked.lines).toEqual(expect.arrayContaining([
      expect.stringMatching(/^facts of the scan \(.*\): not checked$/), 'coordinate system and units against those of the scan: not checked', 'names of the area, the scan file and the software: not checked',
    ]));
    expect(lastPanel().replays.some(([check]) => check === 'scan')).toBe(false);
    lastPanel().opts.replay!.run('scan');
    expect(await ended('scan')).toMatchObject({ kind: 'stopped', message: expect.stringMatching(/COPC scan it was made from/) });
  });

  it('checks the receipt against the scan when it is open', async () => {
    await openReviewPackageFile(await madePackage(), recipient(sceneViewer(scene.cloud)));
    lastPanel().opts.replay!.run('scan');
    const said = await ended('scan');
    expect(said.kind).toBe('same');
    const { lines, summary } = (said as Extract<ReplayStatus, { kind: 'same' }>).notChecked;
    expect(summary).toBe(`Not checked: ${lines.length} parts of the receipt, listed last.`);
    expect(lines).toEqual(expect.arrayContaining([expect.stringMatching(/^SHA-256 of the whole scan file.*: not checked$/), 'names of the area, the scan file and the software: not checked']));
    // The scan was read again, so its facts were compared.
    expect(lines.join()).not.toContain('facts of the scan');
    // The scene's receipt has a margin of 40 cells, which Check a receipt says.
    expect((said as Extract<ReplayStatus, { kind: 'same' }>).notes).toEqual([receiptMarginNote(40)]);
  });

  it('can cancel, and start again', async () => {
    await openReviewPackageFile(await madePackage(), recipient());
    const { run, cancel } = lastPanel().opts.replay!;
    run('terrain');
    cancel();
    expect(await ended('terrain')).toEqual({ kind: 'cancelled' });
    run('terrain');
    expect(await ended('terrain')).toMatchObject({ kind: 'same' });
  });

  it('hears nothing after the panel is closed', async () => {
    await openReviewPackageFile(await madePackage(), recipient());
    const p = lastPanel();
    p.opts.replay!.run('terrain');
    p.opts.onClose();
    await new Promise((r) => setTimeout(r, 500));
    expect(p.replays).toEqual([['terrain', { kind: 'running' }]]);
  });
});
