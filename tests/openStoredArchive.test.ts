/**
 * Dropping an archive whose scan is past the in-memory limit: the open unpacks
 * it into browser storage, hands the stored file to the same loaders, and
 * deletes it when nothing it became is left open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/io/loadPlan', async (actual) => ({
  ...(await actual<typeof import('../src/io/loadPlan')>()),
  MAX_WHOLE_FILE_BYTES: 100_000,
}));
const heavyFiles: File[] = [];
let heavyAttach: (file: File) => void = () => {};
vi.mock('../src/app/openLocalHeavyLas', async (actual) => ({
  ...(await actual<typeof import('../src/app/openLocalHeavyLas')>()),
  openLocalHeavyLas: vi.fn(async (file: File) => {
    heavyFiles.push(file);
    heavyAttach(file);
    return { status: 'attached' };
  }),
}));

import { openScan, sceneIsWhole, type OpenScanDeps } from '../src/app/openScan';
import { archiveNameOf } from '../src/io/archiveSource';
import { answerUnpack, type UnpackMessage, type UnpackReply } from '../src/io/scanUnpack';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { holdCloudStorage, holdStoredScan, releaseCloudStorage, releaseStoredScan } from '../src/io/storedScans';
import { buildStreamingSession, disposeStreamingSession, type StreamingHost, type StreamingSession } from '../src/render/streaming/streamingAttach';
import { Viewer } from '../src/render/Viewer';
import { fakeOpfs, type FakeOpfs } from './support/fakeOpfs';
import { fakeLocks } from './helpers/fakeLocks';
import { deflatedZip, gzipBytes, variedLas } from './helpers/packedScans';

const las = variedLas(20_000);
let fake: FakeOpfs;

/** A worker that answers in this thread, as scanUnpackWorker.ts does in its own. */
class InThreadWorker {
  onmessage: ((e: { data: UnpackReply }) => void) | null = null;
  onerror: unknown = null;
  terminate(): void {}
  postMessage(message: UnpackMessage): void {
    const post = (data: UnpackReply): void => this.onmessage?.({ data });
    void answerUnpack(message, {
      getRoot: async () => fake.root,
      estimate: async () => ({ available: false }),
      onProgress: (fraction) => post({ type: 'progress', fraction }),
    }).then(post);
  }
}

beforeEach(() => {
  fake = fakeOpfs({ syncAccess: true, blobFiles: true });
  heavyFiles.length = 0;
  heavyAttach = () => {};
  vi.stubGlobal('Worker', InThreadWorker);
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => fake.root }, locks: fakeLocks() });
});
afterEach(() => vi.unstubAllGlobals());

function makeDeps() {
  const setError = vi.fn();
  const setProgress = vi.fn();
  const setStageProgress = vi.fn();
  let cancel: (() => void) | null = null;
  const setCancelled = vi.fn();
  const deps = {
    viewerReady: Promise.resolve(),
    getViewer: () => ({ hasStreamingCloud: false }),
    isLoading: () => false,
    setLoading: vi.fn(),
    showToast: vi.fn(),
    dropZone: { setOpening: vi.fn(), setCancelHandler: (fn: (() => void) | null) => { cancel = fn; }, setProgress, setPreload: vi.fn(), setError, setStageProgress, setCancelled },
    renderBudget: 1_000_000,
    isPhone: () => false,
    deviceMemoryGB: () => 8,
    getStreamingDeps: () => ({}),
    layerIdentity: { stableIdFor: () => null },
    bookmarks: { clear: vi.fn(), names: () => [] },
    openLocalCopc: vi.fn(),
    closeStreaming: vi.fn(),
    debug: false,
  } as unknown as OpenScanDeps;
  return { deps, setError, setStageProgress, setCancelled, cancel: () => cancel?.() };
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const zipFile = async (): Promise<File> => new File([await deflatedZip('site.las', las) as BlobPart], 'job.zip');

describe('openScan with an archive past the in-memory limit', () => {
  it('opens the stored scan as a local file and says it is unpacking', async () => {
    const cloud = {};
    heavyAttach = (file) => {
      rememberCloudFile(cloud, file);
      holdCloudStorage(cloud);
    };
    const { deps, setError, setStageProgress } = makeDeps();
    await openScan(await zipFile(), deps);
    expect(setError).not.toHaveBeenCalled();
    expect(heavyFiles).toHaveLength(1);
    expect(heavyFiles[0]!.name).toBe('site.las');
    expect(heavyFiles[0]!.size).toBe(las.length);
    expect(archiveNameOf(heavyFiles[0])).toBe('job.zip');
    expect(setStageProgress).toHaveBeenCalledWith('Unpacking site.las into browser storage…', undefined, expect.objectContaining({ stage: 'unpacking' }));
    expect(setStageProgress).toHaveBeenCalledWith('Unpacking site.las into browser storage…', 1, expect.objectContaining({ stage: 'unpacking' }));

    // The stream holds the file after the open has ended, and its close deletes it.
    await settled();
    expect(fake.topLevel()).toHaveLength(1);
    disposeStreamingSession({ scheduler: { stop() {} }, renderer: { dispose() {} }, cloud } as unknown as StreamingSession);
    await settled();
    expect(fake.topLevel()).toEqual([]);
  });

  it('leaves the scene as it is while it unpacks, and says so until the scan opens', async () => {
    for (const file of [await zipFile(), new File([await gzipBytes(las) as BlobPart], 'site.las.gz')]) {
      const whole: boolean[] = [];
      let opening: boolean | null = null;
      heavyAttach = () => { opening = sceneIsWhole(); };
      const { deps, setStageProgress } = makeDeps();
      setStageProgress.mockImplementation(() => { whole.push(sceneIsWhole()); });
      await openScan(file, deps);
      expect(whole.length, file.name).toBeGreaterThan(0);
      expect(whole.every(Boolean), file.name).toBe(true);
      expect(opening, file.name).toBe(false);
    }
  });

  it('deletes the stored scan when nothing was opened from it', async () => {
    heavyAttach = () => { throw new Error('not attached'); };
    const { deps, setError } = makeDeps();
    await openScan(new File([await gzipBytes(las) as BlobPart], 'site.las.gz'), deps);
    expect(heavyFiles).toHaveLength(1);
    expect(setError).toHaveBeenCalledTimes(1);
    await settled();
    expect(fake.topLevel()).toEqual([]);
  });

  it('stops on Cancel while unpacking, shows no error and leaves nothing in storage', async () => {
    const { deps, setError, setStageProgress, setCancelled, cancel } = makeDeps();
    setStageProgress.mockImplementation(() => cancel());
    await openScan(await zipFile(), deps);
    expect(setCancelled).toHaveBeenCalledTimes(1);
    expect(setError).not.toHaveBeenCalled();
    expect(heavyFiles).toHaveLength(0);
    await settled();
    expect(fake.topLevel()).toEqual([]);
  });
});

describe('a stream over a stored scan', () => {
  it('holds the stored file from the session build until the session is disposed', async () => {
    const cloud = { defaultColorMode: () => 'elevation', dataBounds: () => [0, 0, 0, 1, 1, 1], octree: { nodes: () => [] }, renderOrigin: [0, 0, 0], close: async () => {} };
    const pin = {};
    let stored: File | undefined;
    heavyAttach = (file) => {
      stored = file;
      rememberCloudFile(cloud, file);
      holdStoredScan(file, pin);
    };
    await openScan(await zipFile(), makeDeps().deps);
    const session = await buildStreamingSession(
      { rendererHost: {} } as unknown as StreamingHost, cloud as never, {} as never, 'low', false, null,
    );
    releaseStoredScan(stored, pin);
    await settled();
    expect(fake.topLevel()).toHaveLength(1);
    disposeStreamingSession({ ...session, renderer: { dispose() {} } } as unknown as StreamingSession);
    await settled();
    expect(fake.topLevel()).toEqual([]);
  });
});

describe('a static layer over a stored scan', () => {
  it('deletes the stored file when the layer is removed', async () => {
    let stored: File | null = null;
    const layer = {};
    heavyAttach = (file) => {
      stored = file;
      rememberCloudFile(layer, file);
      holdCloudStorage(layer);
    };
    await openScan(await zipFile(), makeDeps().deps);
    await settled();
    expect(stored).not.toBeNull();
    expect(fake.topLevel()).toHaveLength(1);
    const nothing = (): void => {};
    const viewer = Object.assign(Object.create(Viewer.prototype) as object, {
      _clouds: new Map([['a', { cloud: layer, mesh: { geometry: { dispose: nothing } }, material: { dispose: nothing } }]]),
      _scene: { remove: nothing }, _organized: { forget: nothing }, _classHistory: new Map(), _classEpochs: { forget: nothing },
      _selectionSnapshots: new Map(), _nav: { setHasCloud: nothing }, _streaming: null, _demand: { changed: nothing }, _upAuthority: null,
      _visibleCloudAabb: () => null, alignUpToLayer: nothing, refreshProjectSharedElevation: nothing, _notifyColorContextChanged: nothing,
    }) as unknown as Viewer;
    viewer.removeCloud('a');
    await settled();
    expect(fake.topLevel()).toEqual([]);
    // Letting go twice does nothing.
    expect(() => releaseCloudStorage(layer)).not.toThrow();
  });
});
