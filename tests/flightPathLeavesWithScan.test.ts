/**
 * flightPathLeavesWithScan.test.ts: a flight path belongs to the scene it was
 * opened over. Closing or replacing that scene removes it, and a session that
 * holds no path opens with none, so the next save does not carry it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as sessionModule from '../src/io/session';
import { serializeSession, parseSession, type InspectionSession, type SessionFlightPath } from '../src/io/session';
import { importSession, type SessionIoDeps } from '../src/app/sessionIo';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';

vi.mock('../src/app/flightPathPlacement', () => ({ placeFlightPath: () => ({ ok: true, verts: new Float32Array(6), apart: false }) }));
vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void {} hide(): void {} dispose(): void {} },
}));
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: () => {} }));

import { PointCloud } from '../src/model/PointCloud';
import { sessionRestoreSince } from '../src/app/pendingSessionRestore';
import { restoreFlightPathFromSession, flightPathForSession, removeFlightPath } from '../src/app/flightPathWiring';

const PATH_A: SessionFlightPath = { name: 'clientA-flight.csv', runs: [[1, 2, 3, 4, 5, 6]], skipped: 0, skippedLines: [] };
const PATH_B: SessionFlightPath = { ...PATH_A, name: 'clientB-flight.csv' };
const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

const show = (data: SessionFlightPath | null): void => {
  if (!data) { removeFlightPath(); return; }
  restoreFlightPathFromSession({ viewer: { getCloud: () => undefined, derivedLayerHost: () => ({}) }, activeScanId: () => null, crsService: {}, toast: () => {} } as never, data);
};

let cloud: PointCloud | null = null;
const scan = (): PointCloud => new PointCloud({ name: 'b.las', positions: Float32Array.from([0, 0, 0, 5, 5, 1]), origin: [0, 0, 0], sourceFormat: 'las', declaredPointCount: 2 } as ConstructorParameters<typeof PointCloud>[0]);
const viewer = {
  clouds: () => (cloud ? ['b'] : []), hasStreamingCloud: false, streamingCloud: null, getCloud: () => cloud ?? undefined,
  measure: { unitSystem: 'metric', loadMeasurements: () => {}, getMeasurements: () => [] },
  annotate: { loadAnnotations: () => {}, getAnnotations: () => [] },
};
const io: SessionIoDeps = {
  viewerReady: Promise.resolve(), getViewer: () => viewer as never, loadSession: async () => sessionModule, appVersion: 'test',
  getActiveScanId: () => (cloud ? 'b' : null), getActiveLayerId: () => null, getActiveCloud: () => cloud, exportOrigin: () => [0, 0, 0],
  bookmarks: { restore: () => {}, names: () => [] }, setInspectorViews: () => {}, restoreLayerGroups: () => {},
  refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: () => {}, setCrsOverride: () => null,
  showToast: () => {}, setDropError: (m) => { throw new Error(m); }, restoreFlightPath: show,
};
const open = (opts: { reapply?: boolean } = {}): Promise<boolean> => {
  const text = serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [] } as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  return importSession({ text: async () => text } as unknown as File, opts, io);
};
const save = (): string => serializeActiveSession(sessionModule, {
  getViewer: () => viewer as never, activeCloud: () => cloud, analysedResult: () => null, verticalUnitToMetres: () => null,
  captureViewState: () => ({}), savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [], appVersion: 'test',
  flightPath: () => flightPathForSession() ?? undefined,
} satisfies SessionSnapshotDeps);
const savedPath = (): string | undefined => parseSession(save()).flightPath?.name;

describe('a flight path and the scene it was opened over', () => {
  beforeEach(() => { removeFlightPath(); cloud = null; });

  it('is removed when a session that holds no path is opened', async () => {
    show(PATH_A);
    expect(savedPath()).toBe('clientA-flight.csv');
    expect(await open()).toBe(true);
    expect(savedPath()).toBeUndefined();
  });

  it('is replaced by the path of the session that is opened, once its scan is open', async () => {
    cloud = scan();
    show(PATH_B);
    const text = save();
    const file = { text: async () => text } as unknown as File;
    show(PATH_A);
    expect(await importSession(file, {}, io)).toBe(true);
    expect(savedPath()).toBe('clientB-flight.csv');

    // With no scan open the path of the session waits for its scan.
    cloud = null;
    show(PATH_A);
    expect(await importSession(file, {}, io)).toBe(true);
    expect(savedPath()).toBeUndefined();
    cloud = scan();
    expect(await importSession(file, { reapply: true }, io)).toBe(true);
    expect(savedPath()).toBe('clientB-flight.csv');
  });

  it('stays when a session that waited for its scan is applied again', async () => {
    show(PATH_A);
    expect(await open({ reapply: true })).toBe(true);
    expect(savedPath()).toBe('clientA-flight.csv');
  });

  it('stays when a session refused on another scan is offered to the one that opened', async () => {
    cloud = scan();
    const text = save();
    const file = { text: async () => text } as unknown as File;
    show(PATH_A);
    expect(await importSession(file, { awaiting: sessionRestoreSince() }, io)).toBe(true);
    expect(savedPath()).toBe('clientA-flight.csv');
    // The same file imported by the user opens with no path.
    expect(await importSession(file, {}, io)).toBe(true);
    expect(savedPath()).toBeUndefined();
  });

  it('has its line in the restore notice, beside work that was left out, and none while no scan is open', async () => {
    const said: Array<{ text: string; actions: unknown }> = [];
    const line = 'clientB-flight.csv: 2 positions in 1 part, drawn in file order.';
    const shell: SessionIoDeps = { ...io, showToast: (text, actions) => { said.push({ text, actions }); }, openScanPicker: () => {}, restoreFlightPath: async () => line };
    const doc = JSON.parse(serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], flightPath: PATH_B, scanSummary: { fileName: 'b.las', sourcePoints: 2, width: 5, depth: 5, height: 1 } } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>)) as { measurements: unknown[]; software?: string };
    doc.software = 'test';
    doc.measurements.push({ id: 'bad', kind: 'area', name: 'Yard', points: [[0, 0, 0], [10, 0, 0], [null, 10, 0]] });
    const file = { name: 's.olvsession', text: async () => JSON.stringify(doc) } as unknown as File;
    expect(await importSession(file, {}, shell)).toBe(true);
    expect(said).toHaveLength(1);
    expect(said[0]!.text).toContain('Open or drop “b.las” to view its scan.');
    expect(said[0]!.text).toContain('Measurement “Yard” was not restored');
    expect(said[0]!.text).not.toContain('clientB-flight.csv');
    expect(said[0]!.actions).toMatchObject([{ label: 'Open scan' }]);

    cloud = scan();
    said.length = 0;
    expect(await importSession(file, { skipScanConfirm: true }, shell)).toBe(true);
    expect(said).toHaveLength(1);
    expect(said[0]!.text).toContain('Measurement “Yard” was not restored');
    expect(said[0]!.text).toContain(line);

    said.length = 0;
    expect(await importSession(file, { skipScanConfirm: true }, { ...shell, restoreFlightPath: () => Promise.reject(new Error('offline')) })).toBe(true);
    expect(said[0]!.text).toContain('The flight path “clientB-flight.csv” was not restored: part of the viewer could not be loaded.');
  });

  it('is removed by the shell when the scene closes or is replaced, and when the session import gives no path', () => {
    const retire = main.slice(main.indexOf('function retireSceneState(): void {'));
    expect(retire.slice(0, retire.indexOf('\n}\n'))).toContain('flightPathModule?.removeFlightPath();');
    const remove = main.slice(main.indexOf('function removeCloud(id: string): void {'));
    const body = remove.slice(0, remove.indexOf('\n}\n'));
    expect(body).toContain('flightPathModule?.flightPathScanRemoved();');
    // After the next layer became the active one: the path is checked against it.
    expect(body.indexOf('flightPathScanRemoved')).toBeGreaterThan(body.indexOf('activateLayer(next)'));
    const restore = main.slice(main.indexOf('restoreFlightPath: (data) =>'));
    expect(restore.slice(0, restore.indexOf('\n'))).toContain('flightPathModule?.removeFlightPath()');
  });
});
