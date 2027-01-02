/**
 * Site KML, the measurement files, the two reports and Save view record the
 * whole-file SHA-256 of the scan. Pressed before it is computed they wait for
 * it with the line and the Cancel that Save session shows. A Cancel writes the
 * file with the checksum recorded as not computed, and a second press during
 * the wait writes no second file. The exports, Save session and the background
 * hash of one file share one hash, and a Cancel ends the wait that shows it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBusyScanDom, Node0 } from './helpers/busyScanDom';

vi.mock('../src/lazyChunks', async (importActual) => ({
  ...(await importActual<typeof import('../src/lazyChunks')>()),
  loadExportStudio: () => import('../src/export/figureMetadata'),
  loadScanReportRenderer: async () => ({ composeClassScopeBannerOntoBlob: async (b: Blob) => b }),
}));

import { ALREADY_WAITING, waitForExportSource } from '../src/app/exportSourceWait';
import { exportSiteKml, type KmlActionDeps } from '../src/app/kmlActions';
import { exportFindingsReport, exportMeasurementIntegrityReport, exportMeasurementsFile, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import { hashForSave } from '../src/app/sessionSourceGate';
import { saveSnapshot, type SnapshotActionDeps } from '../src/app/snapshotAction';
import { prefetchDigestWhenIdle } from '../src/app/sourceDigestPrefetch';
import { sourceDigestOf } from '../src/export/exportDigests';
import { terrainExportDigests } from '../src/export/terrainExportDigests';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { knownSourceSha256, rememberCloudFile, sourceDigestFailed } from '../src/io/sourceFiles';
import { loadKmlExport, loadMeasurementExport, loadMeasurementReport, loadSessionSourceGate } from '../src/lazyChunks';
import type { ReportFinding } from '../src/render/measure/reportManifest';
import { DropZone } from '../src/ui/DropZone';

const SHA = 'a'.repeat(64);
/** When the checksum worker answers, in ms. */
let answerAt = Infinity;
let workers = 0;
class ChecksumWorker {
  onmessage: ((e: { data: object }) => void) | null = null;
  constructor() { workers++; }
  terminate(): void {}
  postMessage(): void { if (answerAt < Infinity) setTimeout(() => this.onmessage?.({ data: { type: 'digest', digest: SHA } }), answerAt); }
}
/** A 1 x 1 PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const WGS84: ResolvedCrs = { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: true };
const DISTANCE = { id: 'm1', kind: 'distance', name: 'd', points: [[0, 0, 0], [3, 4, 0]] };
const FINDING = { id: 'f1', label: 'd', kind: 'distance', value: 5, unit: 'm' } as unknown as ReportFinding;

/** Let the promises, the lazy parts and the file reads that are due end; the clock is faked. */
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const pass = async (ms: number): Promise<void> => { await settle(); await vi.advanceTimersByTimeAsync(ms); await settle(); };

/** An open scan whose file is not hashed yet, the toast, and each export. */
function page() {
  const key = {};
  rememberCloudFile(key, new File([new Uint8Array(4096)], 'site.las'));
  const source = { key, streamed: false };
  const zone = new DropZone(new Node0('body') as unknown as HTMLElement, () => {});
  const toast = zone.toast as unknown as Node0;
  const cancel = toast.find('olv-toast-cancel')[0]!;
  const files: { name: string; text: string }[] = [];
  const said: string[] = [];
  const say = (t: string): void => { said.push(t); };
  const shared = {
    geo: () => ({ origin: [0, 0, 0], crsName: 'WGS 84', name: 'site.las', source, crs: null }), baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    downloadText: (name: string, text: string) => { files.push({ name, text }); }, notify: say, progress: () => zone.task,
  };
  const kml = {
    ...shared, hasViewer: () => true, crsCurrent: () => WGS84, upAxis: () => 'z', annotations: () => [], measurements: () => [DISTANCE], viewpoints: () => [],
    worldUp: () => [0, 0, 1], unitToMetres: () => 1, scanExtent: () => null, scanHullPositions: () => null, setError: say, loadKmlExport,
  } as unknown as KmlActionDeps;
  const measured = {
    ...shared, measure: { getMeasurements: () => [DISTANCE], worldUp: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, crsKnown: true, geographicCrs: false },
    geo: () => ({ ...shared.geo(), crs: WGS84 }), upAxis: () => 'z', loadMeasurementExport, loadMeasurementReport, activeClassificationEpoch: () => 0, activeScanBasis: () => null,
    appVersion: '0', now: () => '2027-01-02T09:00:00.000Z', refuse: say,
  } as unknown as MeasurementExportActionDeps;
  const view = {
    viewer: {
      snapshot: async () => new Blob([PNG]), annotate: { getAnnotations: () => [] }, measure: { getMeasurements: () => [] },
      figureViewContext: () => ({ crs: null, colorMode: 'rgb', camera: null, clip: null, provenanceSource: { source, crs: null } }),
    },
    classScopeStamp: () => '', referencePlaneNote: () => null, onError: say, toast: say, progress: () => zone.task, baseName: () => 'site',
    download: (blob: Blob, name: string) => { void blob.arrayBuffer().then((b) => files.push({ name, text: Buffer.from(b).toString('latin1') })); },
  } as unknown as SnapshotActionDeps;
  return {
    key, zone, cancel, files, said,
    seen: () => (toast.cls.has('olv-hidden') ? null : `${toast.find('olv-toast-text')[0]!.textContent}${cancel.cls.has('olv-hidden') ? '' : ` [${cancel.textContent}]`}`),
    press: {
      'Site KML': () => exportSiteKml(kml),
      'the measurement CSV': () => exportMeasurementsFile('csv', measured),
      'the measurement GeoJSON': () => exportMeasurementsFile('geojson', measured),
      'the integrity report': () => exportMeasurementIntegrityReport(measured),
      'the findings report': () => exportFindingsReport(measured, [FINDING]),
      'Save view': () => saveSnapshot(view),
    },
  };
}
type Export = keyof ReturnType<typeof page>['press'];
const EXPORTS: Export[] = ['Site KML', 'the measurement CSV', 'the measurement GeoJSON', 'the integrity report', 'the findings report', 'Save view'];
/** The findings panel turns its own button off while its report is written. */
const PRESSED_TWICE = EXPORTS.filter((e) => e !== 'the findings report');
const LINE = 'Checking the source file site.las… 0% [Cancel]';
const NOT_COMPUTED = 'not computed: the hash was cancelled';

beforeAll(async () => {
  installBusyScanDom();
  await Promise.all([loadKmlExport(), loadMeasurementExport(), loadMeasurementReport(), loadSessionSourceGate(), import('../src/export/figureMetadata')]);
});
beforeEach(() => {
  answerAt = Infinity;
  workers = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('window', { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (h: ReturnType<typeof setTimeout>) => clearTimeout(h) });
  vi.stubGlobal('Worker', ChecksumWorker);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('an export pressed before the checksum of its source is computed', () => {
  it.each(EXPORTS)('%s says what it waits for, and writes its file with the checksum', async (name) => {
    answerAt = 60_000;
    const p = page();
    void p.press[name]();
    await pass(30_000);
    expect([p.seen(), p.files.length]).toEqual([LINE, 0]);
    await pass(31_000);
    expect(p.seen()).toBeNull();
    expect(p.files.map((f) => f.text).join('\n')).toContain(SHA);
  });

  it.each(EXPORTS)('%s is written once after a Cancel, and does not wait again', async (name) => {
    const p = page();
    void p.press[name]();
    await pass(1_000);
    p.cancel.fire('click');
    await pass(0);
    const names = p.files.map((f) => f.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    expect(p.files.map((f) => f.text).join('\n')).toContain(NOT_COMPUTED);
    await pass(5_000);
    expect([p.seen(), p.files.length]).toEqual([null, names.length]);
  });

  it.each(PRESSED_TWICE)('%s pressed again during the wait writes no second file and says why', async (name) => {
    answerAt = 60_000;
    const p = page();
    void p.press[name]();
    await pass(20_000);
    void p.press[name]();
    await pass(1_000);
    expect(p.said).toEqual([ALREADY_WAITING]);
    expect(p.seen()).toBe(LINE);
    await pass(60_000);
    const names = p.files.map((f) => f.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    // The checksum is there: the next press writes at once.
    void p.press[name]();
    await pass(0);
    expect(p.files).toHaveLength(2 * names.length);
    expect(p.said.filter((t) => t === ALREADY_WAITING)).toHaveLength(1);
  });

  it('two kinds of export wait side by side and both are written', async () => {
    answerAt = 60_000;
    const p = page();
    void p.press['the measurement CSV']();
    void p.press['the measurement GeoJSON']();
    await pass(61_000);
    expect(p.files.some((f) => f.name.endsWith('.csv')) && p.files.some((f) => f.name.endsWith('.geojson'))).toBe(true);
    expect(p.said).not.toContain(ALREADY_WAITING);
    expect(workers).toBe(1);
  });

  it.each(EXPORTS)('%s shows nothing for a checksum that is there in 10 ms', async (name) => {
    answerAt = 10;
    const p = page();
    const task = vi.spyOn(p.zone.task, 'setProgress');
    void p.press[name]();
    await pass(20);
    expect(p.files.length).toBeGreaterThan(0);
    expect(task).not.toHaveBeenCalled();
  });
});

describe('a Cancel while others wait for the same checksum', () => {
  it('writes the export that shows it, and the other export waits on for the checksum', async () => {
    answerAt = 60_000;
    const p = page();
    void p.press['Site KML']();
    void p.press['the measurement CSV']();
    await pass(1_000);
    p.cancel.fire('click');
    await pass(1_000);
    expect(p.files.map((f) => f.name)).toEqual(['site.kml']);
    expect(p.files[0]!.text).toContain(NOT_COMPUTED);
    expect(p.seen()).toBe(LINE);
    await pass(60_000);
    const csv = p.files.filter((f) => f.name.startsWith('site-measurements'));
    expect(csv.length).toBeGreaterThan(0);
    expect(csv.map((f) => f.text).join('\n')).toContain(SHA);
    expect(csv.map((f) => f.text).join('\n')).not.toContain('not computed');
    expect(workers).toBe(1);
  });

  it('leaves Save session its checksum', async () => {
    answerAt = 60_000;
    const p = page();
    void p.press['Site KML']();
    await pass(0);
    const saved = hashForSave([{ name: 'site.las', key: p.key, streamed: false }], p.zone.task);
    await pass(1_000);
    p.cancel.fire('click');
    await pass(60_000);
    expect(p.files.map((f) => f.text).join('\n')).toContain(NOT_COMPUTED);
    expect(await saved).toBeNull();
    expect(workers).toBe(1);
  });

  it('leaves the background hash running, so the checksum of the file is known in the end', async () => {
    answerAt = 60_000;
    const p = page();
    prefetchDigestWhenIdle(p.key);
    void p.press['Site KML']();
    await pass(3_000);
    p.cancel.fire('click');
    await pass(0);
    expect(p.files.map((f) => f.text).join('\n')).toContain(NOT_COMPUTED);
    await pass(60_000);
    expect(knownSourceSha256(p.key)).toBe(SHA);
    expect(workers).toBe(1);
  });

  it('ends the hash once every wait is cancelled, and does not record the file as failed', async () => {
    answerAt = 60_000;
    const ended = vi.spyOn(ChecksumWorker.prototype, 'terminate');
    const p = page();
    void p.press['Site KML']();
    void p.press['the measurement CSV']();
    await pass(1_000);
    p.cancel.fire('click');
    await pass(1_000);
    expect(ended).not.toHaveBeenCalled();
    p.cancel.fire('click');
    await pass(0);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(p.files.filter((f) => f.text.includes(NOT_COMPUTED)).map((f) => f.name)).toEqual(['site.kml', 'site-measurements.provenance.txt']);
    expect(sourceDigestFailed(p.key)).toBe(false);
    // The next export starts a hash of its own.
    void p.press['Site KML']();
    await pass(61_000);
    expect(p.files.at(-1)!.text).toContain(SHA);
    expect(workers).toBe(2);
  });

  it('answers a caller that cancels at once while the hash runs on for another', async () => {
    const { key } = page();
    const ref = { key, streamed: false };
    void sourceDigestOf(ref);
    const stop = new AbortController();
    const cancelled = sourceDigestOf(ref, undefined, stop.signal);
    stop.abort();
    expect(await cancelled).toEqual({ sha256: null, note: NOT_COMPUTED });
  });

  it('gives two terrain exports of one scan the checksum', async () => {
    answerAt = 60_000;
    const { key } = page();
    const host = { getActiveScanId: () => 'a', getFeatureCloud: () => key };
    const both = Promise.all([terrainExportDigests(host, {}), terrainExportDigests(host, {})]);
    await pass(61_000);
    expect((await both).map((d) => d.sourceSha256)).toEqual([SHA, SHA]);
    expect(workers).toBe(1);
  });
});

describe('waitForExportSource', () => {
  const key = (): object => { const k = {}; rememberCloudFile(k, new File(['abc'], 'a.las')); return k; };

  it('does not wait for a streamed source, a scan with no file, or no scan', async () => {
    const { zone } = page();
    for (const ref of [{ key: key(), streamed: true }, { key: {}, streamed: false }, null, undefined]) {
      expect(await waitForExportSource(ref, zone.task, { kind: 'kml' })).toEqual({});
    }
    expect(workers).toBe(0);
  });

  it('keeps the presses on two scans apart', async () => {
    answerAt = 1_000;
    const { zone } = page();
    const [a, b] = [key(), key()].map((k) => waitForExportSource({ key: k, streamed: false }, zone.task, { kind: 'kml' }));
    await pass(1_100);
    expect(await Promise.all([a, b])).toEqual([{ digest: { sha256: SHA, note: null } }, { digest: { sha256: SHA, note: null } }]);
  });
});
