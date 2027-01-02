/**
 * upAxisChoiceLeavesWithSession.test.ts: a session brings the up axis chosen
 * for each of its files, and the next save writes back those of files that stay
 * closed. Once the scene closes they belong to no open session, so the next one
 * saved does not hold them. They stay while work of that session waits for its
 * scan. A file opened again in the same page keeps its axis.
 *
 * The scene is closed with the statements of `retireSceneState` in `main.ts`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as pendingSessionRestore from '../src/app/pendingSessionRestore';
import { importSession, type SessionIoDeps } from '../src/app/sessionIo';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import * as sessionModule from '../src/io/session';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import type { HeldSessionWork } from '../src/io/sessionFrame';
import { PointCloud } from '../src/model/PointCloud';
import { chosenMeshUp, restoreMeshUpChoices } from '../src/model/meshUp';

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const body = ((text) => text.slice(text.indexOf('{') + 1, text.indexOf('\n}\n')))(main.slice(main.indexOf('function retireSceneState(): void {')));

/** Stands in for everything of the shell that is not under test. */
const stub: unknown = new Proxy(() => {}, { get: (_, key) => (typeof key === 'symbol' ? undefined : stub), apply: () => undefined, set: () => true });

/** Run `retireSceneState` as the shell does, with the functions of the restore module. */
function closeScene(): void {
  const scope = new Proxy({}, {
    has: (_, key) => typeof key === 'string' && key !== 'undefined',
    get: (_, key) => (pendingSessionRestore as Record<string | symbol, unknown>)[key] ?? (key === Symbol.unscopables ? undefined : stub),
    set: () => true,
  });
  (new Function('scope', `with (scope) {${body}\n}`) as (s: unknown) => void)(scope);
}

let n = 0;
let cloud: PointCloud | null = null;
function mesh(name = `room-${++n}.ply`, digest = `fast:leaves-${n}`): PointCloud {
  const c = new PointCloud({ name, positions: Float32Array.from([0, 0, 0, 5, 5, 1]), origin: [0, 0, 0], sourceFormat: 'ply', declaredPointCount: 2 } as ConstructorParameters<typeof PointCloud>[0]);
  c.sourceDigest = digest;
  return c;
}
const viewer = {
  clouds: () => (cloud ? ['a'] : []), hasStreamingCloud: false, streamingCloud: null, getCloud: () => cloud ?? undefined,
  measure: { unitSystem: 'metric', loadMeasurements: () => {}, getMeasurements: () => [] },
  annotate: { loadAnnotations: () => {}, getAnnotations: () => [] },
};
const io: SessionIoDeps = {
  viewerReady: Promise.resolve(), getViewer: () => viewer as never, loadSession: async () => sessionModule, appVersion: 'test',
  getActiveScanId: () => (cloud ? 'a' : null), getActiveLayerId: () => null, getActiveCloud: () => cloud, exportOrigin: () => [0, 0, 0],
  bookmarks: { restore: () => {}, names: () => [] }, setInspectorViews: () => {}, restoreLayerGroups: () => {},
  refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: () => {}, setCrsOverride: () => null,
  showToast: () => {}, setDropError: (m) => { throw new Error(m); }, restoreUpChoices: (choices) => { restoreMeshUpChoices(choices); },
};
const save = (): InspectionSession => parseSession(serializeActiveSession(sessionModule, {
  getViewer: () => viewer as never, activeCloud: () => cloud, analysedResult: () => null, verticalUnitToMetres: () => null,
  captureViewState: () => ({}), savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [], appVersion: 'test',
} satisfies SessionSnapshotDeps));
/** A session with Z chosen for each of these files. */
const sessionOf = (...contents: string[]): File => {
  const text = serializeSession({
    upAxis: 'y', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [],
    upChoices: contents.map((content) => ({ content, axis: 'z' })),
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  return { text: async () => text } as unknown as File;
};

describe('the up axes a session brought, after its scene closed', () => {
  afterEach(() => { cloud = null; pendingSessionRestore.clearPendingSessionRestore(); closeScene(); });

  it('are not in the next session saved, and the file opened again keeps its axis', async () => {
    const first = (cloud = mesh());
    expect(await importSession(sessionOf(first.sourceDigest!, 'fast:stays-closed'), { skipScanConfirm: true }, io)).toBe(true);
    expect(save().upChoices).toHaveLength(2);
    cloud = null;
    closeScene();
    const later = (cloud = mesh());
    expect(save().upChoices).toBeUndefined();
    expect(chosenMeshUp(later)).toBeNull();
    cloud = mesh(first.name, first.sourceDigest!);
    expect(chosenMeshUp(cloud)).toBe('z');
    expect(save().upChoices).toEqual([{ content: first.sourceDigest, axis: 'z' }]);
  });

  it('stay while the session, or work of it, waits for its scan', async () => {
    // Imported with no scan open: the scene is retired again before its scan is added.
    expect(await importSession(sessionOf('fast:waits'), {}, io)).toBe(true);
    expect(pendingSessionRestore.pendingSessionWaits()).toBe(true);
    closeScene();
    pendingSessionRestore.markPendingSessionRestore(null);
    cloud = mesh();
    expect(save().upChoices).toEqual([{ content: 'fast:waits', axis: 'z' }]);

    const layer = { layerId: 'l1', sourceName: 'other.ply' } as unknown as HeldSessionWork['layers'][number];
    pendingSessionRestore.holdSessionWork({ measurements: [{ id: 'm1' }], annotations: [], layers: [layer] } as unknown as HeldSessionWork);
    closeScene();
    expect(save().upChoices).toEqual([{ content: 'fast:waits', axis: 'z' }]);
    pendingSessionRestore.holdSessionWork(null);

    pendingSessionRestore.holdSessionClip({ clip: {} as never, on: layer });
    closeScene();
    expect(save().upChoices).toEqual([{ content: 'fast:waits', axis: 'z' }]);
    pendingSessionRestore.holdSessionClip(null);

    closeScene();
    expect(save().upChoices).toBeUndefined();
  });
});
