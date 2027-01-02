/**
 * dropZoneTask.test.ts: an export, a report or a source file check takes the
 * load toast while another file opens. When it is done, or its message has been
 * read, the toast shows the open again at its current stage, with its file line
 * and a Cancel that stops it. An open that has ended does not come back.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBusyScanDom, Node0, useBusyScanDomWithFakeTimers } from './helpers/busyScanDom';

vi.mock('../src/io/download', async (importActual) => ({ ...(await importActual<typeof import('../src/io/download')>()), triggerDownload: () => {} }));
vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { exportImageAction, runPointExport, type ExportImageActionDeps } from '../src/app/exportImageAction';
import { HIDDEN_SCAN_EXPORT_REFUSAL, type PointExportRequestDeps } from '../src/app/pointExportRequest';
import { runReportExport, type ReportRunDeps } from '../src/app/reportExport';
import { waitForDigest } from '../src/app/sessionSourceGate';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { PointCloud } from '../src/model/PointCloud';
import { trailFraction } from '../src/app/stateStrip/busyTasks';
import { DropZone } from '../src/ui/DropZone';
import { app } from './support/sessionScenes';

const INDEX = 'Preview sample, building the full index…';

/** The toast on a page of its own, and what it shows. */
function toastOf(onFile: (file: File) => void | Promise<void> = () => {}) {
  const body = new Node0('body');
  const zone = new DropZone(body as unknown as HTMLElement, onFile);
  const toast = zone.toast as unknown as Node0;
  const one = (c: string): Node0 => toast.find(c)[0]!;
  const [cancel, cancelRest] = toast.find('olv-toast-cancel') as [Node0, Node0];
  const on = (n: Node0): boolean => !n.cls.has('olv-hidden');
  return {
    zone, body, cancel, cancelRest, dismiss: one('olv-toast-dismiss'),
    /** What a user sees: nothing while the toast is hidden. */
    seen: () => (on(toast) ? {
      text: one('olv-toast-text').textContent,
      file: on(one('olv-toast-context')) ? `${one('olv-toast-file').textContent} · ${one('olv-toast-facts').textContent}` : '',
      cancel: on(cancel) ? cancel.textContent : '',
      error: toast.cls.has('olv-toast-error'),
    } : null),
    note: () => (on(one('olv-toast-note')) ? one('olv-toast-note').textContent : ''),
    bar: () => (on(one('olv-toast-bar')) ? one('olv-toast-bar-fill').style.width : ''),
    /** The share the state strip reads from the busy mark. */
    share: () => trailFraction(parseFloat((one('olv-busy-scan') as unknown as Node0).style['--olv-bs-len'] ?? '')),
    status: () => body.children.find((n) => n.attrs.role === 'status')!.textContent,
    alert: () => body.children.find((n) => n.attrs.role === 'alert')!.textContent,
  };
}
type Toast = ReturnType<typeof toastOf>;

/** The toast while the index of large.las is built, as openScan.ts draws it. */
function indexing() {
  const t = toastOf();
  const stop = new AbortController();
  t.zone.setOpening('Opening large.las…', 'large.las');
  const op = t.zone.operation;
  t.zone.setCancelHandler(() => stop.abort());
  t.zone.setFileContext({ facts: ['LAS', 'Streaming'] }, op);
  const phase = (): void => t.zone.setStageProgress(INDEX, undefined, { op, stage: INDEX });
  phase();
  return { ...t, op, stop, phase };
}
const NOTICE = { text: INDEX, file: 'large.las · LAS · Streaming', cancel: 'Cancel', error: false };

const report = (t: Toast, generate: ReportRunDeps['generate']): Promise<void> => runReportExport('technical-report', {
  generate, dropZone: t.zone.task, sourceDigestReady: () => true, loadReportEngine: () => Promise.reject(new Error('not asked for')),
});
/** The export of a map picture, which `render` draws. */
const picture = (t: Toast, render: () => Promise<unknown>): Promise<void> => exportImageAction('height-map', {
  getViewer: () => ({ exportImage: render, getCloud: () => ({ name: 'metres.las' }), isCloudVisible: () => true, streamingCloud: null }),
  getProgress: () => t.zone.task, scans: { activeId: 'a', activeExportTargetId: () => 'a' }, baseName: (n: string) => n, currentClassScopeStamp: () => '',
} as unknown as ExportImageActionDeps);
/** The XYZ export of a loaded scan that is drawn or hidden with the eye, with the points `accept` keeps. */
const points = (t: Toast, shown: boolean, accept?: (i: number) => boolean): Promise<void> | undefined => {
  const cloud = new PointCloud({ positions: new Float32Array([0, 0, 0, 1, 0, 0]), origin: [0, 0, 0], sourceFormat: 'las', name: 'metres.las' });
  return runPointExport('xyz', {
    activeCloud: () => cloud, view: () => ({ getClip: () => null, pointFilterFor: () => ({ shown, accept, window: { elevation: null, intensity: null }, elevWorld: undefined }) }),
    clipOffset: () => null, crs: () => null, isGeographic: () => false, baseName: (n: string) => n,
  } as unknown as PointExportRequestDeps, { loadExporters: () => import('../src/io/exporters'), download: () => {}, progress: t.zone.task });
};

describe('while the index of a large file is built', () => {
  useBusyScanDomWithFakeTimers();
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('a saved report gives the toast back, and Cancel stops the index', async () => {
    const t = indexing();
    let during: ReturnType<Toast['seen']> = null;
    await report(t, async () => { during = t.seen(); return []; });
    expect(during!.text).toBe('Generating report…');
    expect(t.seen()).toEqual(NOTICE);
    expect(t.status()).toBe(INDEX);
    t.cancel.fire('click');
    expect(t.stop.signal.aborted).toBe(true);
  });

  it('a saved picture and a saved point file give it back', async () => {
    const t = indexing();
    await picture(t, async () => ({ blob: new Blob(['x']) }));
    expect(t.seen()).toEqual(NOTICE);
    const saved = points(t, true, (i) => i === 0);
    expect(t.seen()!.text).toMatch(/^Exporting 1 of 2 points: /);
    await saved;
    expect(t.seen()).toEqual(NOTICE);
    t.cancel.fire('click');
    expect(t.stop.signal.aborted).toBe(true);
  });

  /** Tasks that end with a message, and the message. */
  const ends: [string, (t: Toast) => Promise<void> | undefined, string][] = [
    ['a report without some of its sections', (t) => report(t, async () => ['visuals']), 'Report saved without these sections: visuals. Check the affected inputs for unusual characters and export again.'],
    ['a report that fails', (t) => report(t, () => Promise.reject(new Error('no fonts'))), 'Report generation failed: no fonts'],
    ['a picture that fails', (t) => picture(t, () => Promise.reject(new Error('render lost'))), 'Image export failed: render lost'],
    ['a refused point export', (t) => points(t, false), HIDDEN_SCAN_EXPORT_REFUSAL],
    ['a refused measurement export', async (t) => t.zone.task.setError('Not exported: every measurement is hidden.'), 'Not exported: every measurement is hidden.'],
  ];
  it.each(ends)('%s shows its message for its time, then the notice with its Cancel', async (_what, run, message) => {
    const t = indexing();
    await run(t);
    expect(t.seen()).toEqual({ text: message, file: '', cancel: '', error: true });
    expect(t.alert()).toBe(message);
    vi.advanceTimersByTime(5_900);
    expect(t.seen()!.text).toBe(message);
    vi.advanceTimersByTime(30_000);
    expect(t.seen()).toEqual(NOTICE);
    expect(t.alert()).toBe('');
    t.cancel.fire('click');
    expect(t.stop.signal.aborted).toBe(true);
  });

  it('dismissing the message brings the notice back at once', async () => {
    const t = indexing();
    await points(t, false);
    t.dismiss.fire('click');
    expect(t.seen()).toEqual(NOTICE);
    // The timer of the message does not take the notice down later.
    vi.advanceTimersByTime(60_000);
    expect(t.seen()).toEqual(NOTICE);
  });

  it('a stage the index enters under a message is shown once the message has been read', async () => {
    const t = indexing();
    t.zone.task.setError('Not exported.');
    t.zone.setStageProgress('Finishing the index…', undefined, { op: t.op, stage: 'finishing' });
    expect(t.seen()!.text).toBe('Not exported.');
    t.dismiss.fire('click');
    expect(t.seen()).toEqual({ ...NOTICE, text: 'Finishing the index…' });
  });

  it('two exports at once each give it back', async () => {
    const t = indexing();
    let end: (v: unknown) => void = () => {};
    const first = picture(t, () => new Promise((r) => { end = r; }));
    await report(t, async () => []);
    expect(t.seen()).toEqual(NOTICE);
    end({ blob: new Blob(['x']) });
    await first;
    expect(t.seen()).toEqual(NOTICE);
  });

  it('the check of a source file has its own Cancel, and the index gets its own back', async () => {
    const t = indexing();
    const key = {};
    rememberCloudFile(key, new File(['abc'], 'metres.las'));
    const check = waitForDigest(key, t.zone.task, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(500);
    expect(t.seen()).toEqual({ ...NOTICE, text: 'Checking the source file metres.las… 0%' });
    t.cancel.fire('click');
    await check;
    expect(t.stop.signal.aborted).toBe(false);
    expect(t.seen()).toEqual(NOTICE);
    t.cancel.fire('click');
    expect(t.stop.signal.aborted).toBe(true);
  });

  it('a message stands during the check of a source file, and the index then has its own Cancel', async () => {
    const t = indexing();
    const key = {};
    const file = new File(['abcd'], 'metres.las');
    const reads: (() => void)[] = [];
    // The check reads one byte at a time, each when the test says so.
    vi.spyOn(file, 'slice').mockImplementation(() => ({ arrayBuffer: () => new Promise((r) => { reads.push(() => r(new ArrayBuffer(1))); }) }) as unknown as Blob);
    const read = async (): Promise<void> => { reads.shift()!(); await vi.advanceTimersByTimeAsync(0); };
    rememberCloudFile(key, file);
    const check = waitForDigest(key, t.zone.task);
    await vi.advanceTimersByTimeAsync(500);
    await read();
    expect(t.seen()!.text).toBe('Checking the source file metres.las… 25%');
    await points(t, false);
    await read();
    expect(t.seen()).toEqual({ text: HIDDEN_SCAN_EXPORT_REFUSAL, file: '', cancel: '', error: true });
    t.dismiss.fire('click');
    await read();
    expect(t.seen()).toEqual(NOTICE);
    t.cancel.fire('click');
    expect(t.stop.signal.aborted).toBe(true);
    await read();
    expect((await check).sha256).toHaveLength(64);
  });

  it('the check of a source file leaves the Cancel of an open that starts meanwhile alone', async () => {
    const t = toastOf();
    const key = {};
    rememberCloudFile(key, new File(['abc'], 'metres.las'));
    let done: (d: { sha256: string; note: null }) => void = () => {};
    const check = waitForDigest(key, t.zone.task, () => new Promise((r) => { done = r; }));
    await vi.advanceTimersByTimeAsync(500);
    const stop = new AbortController();
    t.zone.setOpening('Opening b.las…', 'b.las');
    t.zone.setCancelHandler(() => stop.abort());
    done({ sha256: 'a'.repeat(64), note: null });
    await check;
    expect(t.seen()).toMatchObject({ text: 'Opening…', cancel: 'Cancel' });
    t.cancel.fire('click');
    expect(stop.signal.aborted).toBe(true);
  });
});

describe('the check of a source file with no file opening', () => {
  useBusyScanDomWithFakeTimers();
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  const CHECK = { text: 'Checking the source file metres.las… 0%', file: '', cancel: 'Cancel', error: false };
  /** A check of `name` under way; `end` gives its digest. */
  function checking(t: Toast, name = 'metres.las') {
    const key = {};
    rememberCloudFile(key, new File(['abc'], name));
    let end: (d: { sha256: string; note: null }) => void = () => {};
    const result = waitForDigest(key, t.zone.task, () => new Promise((r) => { end = r; }));
    return { result, end: () => { end({ sha256: 'a'.repeat(64), note: null }); return result; } };
  }

  /** What takes the toast during the check, and the time it holds it. */
  const others: [string, (t: Toast) => unknown, number][] = [
    ['a map picture is saved', (t) => picture(t, async () => ({ blob: new Blob(['x']) })), 0],
    ['another file is opened', (t) => { t.zone.setOpening('Opening b.las…', 'b.las'); setTimeout(() => t.zone.setProgress(null), 500); }, 500],
  ];
  it.each(others.flatMap(([what, run, held]) => [100, 5_000].map((at) => [what, at, run, held] as const)))('has its line and its Cancel again when %s %i ms after it began', async (_what, at, run, held) => {
    const t = toastOf();
    const check = checking(t);
    await vi.advanceTimersByTimeAsync(at);
    await run(t);
    await vi.advanceTimersByTimeAsync(held + 500);
    expect(t.seen()).toEqual(CHECK);
    t.cancel.fire('click');
    expect((await check.result).note).toBe('not computed: the hash was cancelled');
    expect(t.seen()).toBeNull();
  });

  it('lets a message of another task be read before it has its line again, and clears the toast at its end', async () => {
    const t = toastOf();
    const check = checking(t);
    await vi.advanceTimersByTimeAsync(100);
    t.zone.task.setError('Could not save the view');
    await vi.advanceTimersByTimeAsync(5_800);
    expect(t.seen()).toEqual({ text: 'Could not save the view', file: '', cancel: '', error: true });
    await vi.advanceTimersByTimeAsync(700);
    expect(t.seen()).toEqual(CHECK);
    await check.end();
    expect(t.seen()).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.seen()).toBeNull();
  });

  it('shows one of two checks at a time, and its Cancel stops that one', async () => {
    const t = toastOf();
    const first = checking(t);
    await vi.advanceTimersByTimeAsync(100);
    const second = checking(t, 'other.las');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.seen()).toEqual(CHECK);
    t.cancel.fire('click');
    expect((await first.result).sha256).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(t.seen()).toEqual({ ...CHECK, text: 'Checking the source file other.las… 0%' });
    expect((await second.end()).sha256).toHaveLength(64);
    expect(t.seen()).toBeNull();
  });
});

describe('while a file is read', () => {
  useBusyScanDomWithFakeTimers();

  /** b.las, read at `share` in the stage that decodes its points. */
  function reading() {
    const t = toastOf();
    t.zone.setOpening('Opening b.las…', 'b.las');
    const op = t.zone.operation;
    t.zone.setCancelHandler(() => {});
    t.zone.setFileContext({ facts: ['LAS', 'Standard load'], note: 'Large LAS scan.' }, op);
    const decoded = (share: number): void => t.zone.setStageProgress(`Decoding points… ${share * 100}%`, share, { op, stage: 'decoding', steps: ['reading-file', 'decoding', 'uploading'] });
    decoded(0.25);
    return { ...t, op, decoded };
  }

  it('comes back with the share reached while the message stood', () => {
    const t = reading();
    expect([t.bar(), t.share()]).toEqual(['25%', 0.25]);
    t.zone.task.setError('Not exported.');
    expect([t.bar(), t.note()]).toEqual(['', '']);
    t.decoded(0.5);
    t.decoded(0.75);
    expect(t.seen()!.text).toBe('Not exported.');
    t.dismiss.fire('click');
    expect(t.seen()).toEqual({ text: 'Decoding points… 75%', file: 'b.las · LAS · Standard load', cancel: 'Cancel', error: false });
    expect([t.bar(), t.share(), t.note()]).toEqual(['75%', 0.75, 'Large LAS scan.']);
  });

  it('comes back with the share of an update that was still held when an export took the toast', () => {
    const t = reading();
    t.decoded(0.5);
    expect(t.bar()).toBe('25%');
    t.zone.task.setProgress('Generating report…');
    t.zone.task.setProgress(null);
    expect([t.seen()!.text, t.bar()]).toEqual(['Decoding points… 50%', '50%']);
  });

  it('the share of a task is not taken for that of the open', () => {
    const t = reading();
    t.zone.task.setProgress('Checking the source file a.las… 90%', 0.9);
    expect([t.bar(), t.share()]).toEqual(['90%', 0.25]);
    t.zone.task.setProgress(null);
    expect([t.bar(), t.share()]).toEqual(['25%', 0.25]);
  });

  it('comes back in the state it is in before its first stage and in the last ones', () => {
    const t = toastOf();
    t.zone.setOpening('Opening b.las…', 'b.las');
    t.zone.task.setProgress('Generating report…');
    t.zone.task.setProgress(null);
    expect(t.seen()).toMatchObject({ text: 'Opening…', file: 'b.las · Checking file…' });
    t.zone.task.setError('Not exported.');
    t.zone.setPreload(['b.las', '1,000 points']);
    t.dismiss.fire('click');
    expect(t.seen()!.text).toBe('b.las\n1,000 points');
    t.zone.task.setError('Not exported.');
    t.zone.setProgress('Rendering…');
    t.dismiss.fire('click');
    expect(t.seen()!.text).toBe('Rendering…');
  });

  it('comes back with both Cancel controls while more files wait', async () => {
    const opened: string[] = [];
    const t: Toast = toastOf((file) => {
      opened.push(file.name);
      t.zone.setOpening(`Opening ${file.name}…`, file.name);
      return new Promise<void>((resolve) => { t.zone.setCancelHandler(() => { t.zone.setCancelled(); resolve(); }); });
    });
    const files = ['a.las', 'b.las', 'c.las'].map((name) => ({ name }));
    for (const fn of t.body.listeners.drop ?? []) (fn as unknown as (e: unknown) => void)({ preventDefault() {}, dataTransfer: { files } });
    const both = (): string[] => [t.cancel, t.cancelRest].filter((n) => !n.cls.has('olv-hidden')).map((n) => n.textContent);
    expect(both()).toEqual(['Cancel this file', 'Cancel remaining files']);
    t.zone.task.setError('Not exported.');
    expect(both()).toEqual([]);
    t.dismiss.fire('click');
    expect(both()).toEqual(['Cancel this file', 'Cancel remaining files']);
    // The Cancel of a task is one control, and none of the files is its own.
    t.zone.task.setCancelHandler(() => {});
    expect(both()).toEqual(['Cancel']);
    t.zone.task.setCancelHandler(null);
    expect(both()).toEqual(['Cancel this file', 'Cancel remaining files']);
    t.cancelRest.fire('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toEqual(['a.las']);
  });
});

describe('an open that has ended', () => {
  useBusyScanDomWithFakeTimers();

  const ways: [string, (t: ReturnType<typeof indexing>) => unknown][] = [
    ['is finished', (t) => { t.zone.setCancelHandler(null); return t.zone.finish(); }],
    ['is cancelled', (t) => t.zone.setCancelled()],
    ['is hidden', (t) => t.zone.setProgress(null)],
    ['has failed', (t) => t.zone.setError('Could not read large.las.')],
  ];
  it.each(ways)('does not come back after a report when it %s meanwhile', async (_how, end) => {
    const t = indexing();
    await report(t, async () => { end(t); await vi.advanceTimersByTimeAsync(3_000); return []; });
    expect(t.seen()).toBeNull();
  });

  it.each(ways)('does not come back after a message when it %s meanwhile', async (_how, end) => {
    const t = indexing();
    t.zone.task.setError('Not exported.');
    end(t);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.seen()).toBeNull();
    t.phase();
    expect(t.seen()).toBeNull();
  });

  it('leaves the toast to a task as it is: its text, its share, its end and its message', () => {
    const t = toastOf();
    t.zone.task.setProgress('Generating report…', 0.5);
    expect(t.seen()).toEqual({ text: 'Generating report…', file: '', cancel: '', error: false });
    expect([t.bar(), t.share()]).toEqual(['50%', 0.5]);
    t.zone.task.setProgress(null);
    expect(t.seen()).toBeNull();
    t.zone.task.setError('Report generation failed: no fonts');
    expect(t.seen()).toMatchObject({ error: true, cancel: '' });
    vi.advanceTimersByTime(6_100);
    expect(t.seen()).toBeNull();
  });
});

describe('the open of a large file', () => {
  beforeEach(() => {
    installBusyScanDom();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  /** Open big.las with the real toast; `during` runs while its index is built. */
  async function open(during: (t: Toast) => void | Promise<void>): Promise<Awaited<ReturnType<typeof app>>> {
    const a = await app();
    const t = toastOf();
    Object.assign(a.deps, { dropZone: t.zone });
    await a.open(() => during(t));
    return a;
  }

  it('keeps its notice after a report and a refused export, and its Cancel stops the build', async () => {
    const texts: (string | undefined)[] = [];
    const a = await open(async (t) => {
      const look = (): void => { const s = t.seen(); texts.push(s ? `${s.file}: ${s.text} [${s.cancel}]` : 'hidden'); };
      look();
      await report(t, async () => []);
      look();
      t.zone.task.setError('Not exported.');
      t.dismiss.fire('click');
      look();
      t.cancel.fire('click');
    });
    expect(texts).toEqual(Array(3).fill(`big.las · LAS · Streaming: ${INDEX} [Cancel]`));
    expect(a.viewer.hasStreamingCloud).toBe(false);
    expect(a.errors).toEqual([]);
  });
});

describe('main.ts', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  it('hands the toast of a task to the exports, the report, the package, the view picture and the source check', () => {
    for (const use of [
      'download: downloadFileBytes, progress: dropZone.task }',
      'getProgress: () => dropZone.task,',
      'generate: generateReportPdf, dropZone: dropZone.task,',
      'refuse: (m) => dropZone.task.setError(m)',
      'setError: (message) => dropZone.task.setError(message),',
      'const onError = (message: string): void => dropZone.task.setError(message);',
      'setBusy: (t: string | null) => dropZone.task.setProgress(t)',
      'progress: () => dropZone.task }',
      'setError: (message) => dropZone.task.setError(message), progress: () => dropZone.task,',
      'refuse: (m) => dropZone.task.setError(m), progress: () => dropZone.task,',
      'toast: showLassoToast, progress: () => dropZone.task,',
    ]) expect(main.split(use).length - 1, use).toBe(1);
  });
});
