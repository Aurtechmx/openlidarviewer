/**
 * imageLayerWiring.test.ts: the session's one image layer service.
 *
 * The service itself is replaced with a recorder of what it is given, so the
 * tests check what the wiring hands it: the active scan's frame in scene
 * terms, the camera framing, the Layers slot, the lazy overlay loader, and the
 * replacer the scan-close and CRS-change teardown calls.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ImageLayerServiceDeps } from '../src/app/imageLayerService';
import type { ImageLayerShell } from '../src/app/imageLayerWiring';

const made = vi.hoisted(() => ({ deps: [] as unknown[], replaced: 0, remote: null as unknown }));
vi.mock('../src/app/imageLayerService', () => ({
  createImageLayerService: (deps: unknown) => {
    made.deps.push(deps);
    return { open: async () => {}, openRemote: async () => made.remote, replace: () => { made.replaced++; }, remove: () => {} };
  },
}));
const replacers = vi.hoisted(() => [] as Array<() => void>);
type RemoteDialog = { open: (url: string, signal: AbortSignal) => Promise<string | null> };
const dialogs = vi.hoisted(() => [] as RemoteDialog[]);
const loadOverlay = vi.hoisted(() => async () => ({ ImageLayerOverlay: class {} }));
const loadReproject = vi.hoisted(() => async () => ({}));
vi.mock('../src/lazyChunks', () => ({
  loadImageLayerOverlay: loadOverlay,
  loadImageReproject: loadReproject,
  loadRemoteImageDialog: async () => ({ openRemoteImageDialog: (d: unknown) => dialogs.push(d as RemoteDialog) }),
  registerImageLayerReplacer: (fn: () => void) => replacers.push(fn),
}));

beforeEach(() => {
  vi.resetModules();
  made.deps.length = 0;
  made.replaced = 0;
  replacers.length = 0;
});

const resolved = { label: 'EPSG:32612' };

function shellFor(o: { activeId?: string | null; cloud?: object; offset?: [number, number, number] | null } = {}) {
  const toasts: string[] = [];
  const boxes: Array<[readonly number[], readonly number[]]> = [];
  const host = { host: true };
  const slot = { slot: true } as unknown as HTMLDivElement;
  const cloud = o.cloud ?? {
    name: 'mesa.laz', sourceFormat: 'las', sourceOrigin: [500000, 4100000, 0], metadata: {},
    bounds: () => ({ min: [0, 0, 10], max: [100, 100, 35] }),
  };
  const shell: ImageLayerShell = {
    viewer: {
      getCloud: (id: string) => (id === 'c1' ? cloud : undefined),
      layerProjectOffset: () => (o.offset === undefined ? [5, 6, 7] : o.offset),
      derivedLayerHost: () => host,
    } as unknown as ImageLayerShell['viewer'],
    activeScanId: () => (o.activeId === undefined ? 'c1' : o.activeId),
    crsService: { resolveFor: () => resolved } as unknown as ImageLayerShell['crsService'],
    inspector: { imageLayerSlot: slot },
    toast: (m) => toasts.push(m),
    frameBox: (min, max) => boxes.push([min, max]),
  };
  return { shell, toasts, boxes, host, slot };
}

async function wiring() {
  return import('../src/app/imageLayerWiring');
}

describe('image layer service wiring', () => {
  it('builds the service once per session and registers its replacer', async () => {
    const { imageLayers } = await wiring();
    const { shell } = shellFor();
    const a = imageLayers(shell);
    const b = imageLayers(shell);
    expect(a).toBe(b);
    expect(made.deps).toHaveLength(1);
    expect(replacers).toHaveLength(1);
    replacers[0]!();
    expect(made.replaced).toBe(1);
  });

  it('gives the active scan\'s frame in scene terms, offset included', async () => {
    const { imageLayers } = await wiring();
    const { shell } = shellFor();
    imageLayers(shell);
    const deps = made.deps[0] as ImageLayerServiceDeps;
    expect(deps.scanFrame()).toEqual({
      crs: resolved,
      sourceOrigin: [500000, 4100000, 0],
      layerOffset: [5, 6, 7],
      upAxis: 'z',
      sceneMinZ: 17,
      sceneMaxZ: 42,
    });
    expect(deps.scanWorldBounds?.()).toEqual([500000, 4100000, 500100, 4100100]);
  });

  it('takes a scan with no placement offset at the origin, and a Y-up scan as Y-up', async () => {
    const { imageLayers } = await wiring();
    const { shell } = shellFor({
      offset: null,
      cloud: { name: 'room.ply', sourceFormat: 'ply', sourceOrigin: [0, 0, 0], metadata: {}, bounds: () => ({ min: [0, 0, -1], max: [1, 1, 2] }) },
    });
    imageLayers(shell);
    const frame = (made.deps[0] as ImageLayerServiceDeps).scanFrame()!;
    expect(frame.layerOffset).toEqual([0, 0, 0]);
    expect(frame.upAxis).toBe('y');
    expect([frame.sceneMinZ, frame.sceneMaxZ]).toEqual([-1, 2]);
  });

  it('has no frame with no active scan, or when the active scan is not in the viewer', async () => {
    const { imageLayers } = await wiring();
    imageLayers(shellFor({ activeId: null }).shell);
    expect((made.deps[0] as ImageLayerServiceDeps).scanFrame()).toBeNull();

    vi.resetModules();
    const again = await wiring();
    again.imageLayers(shellFor({ activeId: 'gone' }).shell);
    expect((made.deps[1] as ImageLayerServiceDeps).scanFrame()).toBeNull();
  });

  it('frames the camera on the image box at its height, and passes the slot, host, loader and toast through', async () => {
    const { imageLayers } = await wiring();
    const { shell, boxes, toasts, host, slot } = shellFor();
    imageLayers(shell);
    const deps = made.deps[0] as ImageLayerServiceDeps;
    deps.frameBox(1, 2, 3, 4, 9);
    expect(boxes).toEqual([[[1, 2, 9], [3, 4, 9]]]);
    expect(deps.slot()).toBe(slot);
    expect(deps.overlayHost()).toBe(host);
    expect(deps.loadOverlay).toBe(loadOverlay);
    expect(deps.loadReproject).toBe(loadReproject);
    deps.toast('Image placed.');
    expect(toasts).toEqual(['Image placed.']);
  });
});

describe('the message after a remote image opens', () => {
  const opened = async (result: unknown): Promise<string[]> => {
    made.remote = result;
    const { openRemoteImage } = await wiring();
    const { shell, toasts } = shellFor();
    await openRemoteImage(shell);
    expect(await dialogs.at(-1)!.open('https://data.example.org/a.tif', new AbortController().signal)).toBeNull();
    return toasts;
  };

  it('says that an image over the scan is drawn under it', async () => {
    expect(await opened({ ok: true, name: 'Image from data.example.org', apart: null })).toEqual([
      'Image from data.example.org is drawn under the scan. Its row is in the Layers section.',
    ]);
  });

  it('adds nothing for an image away from the scan, so the georeferencing warning stays on screen', async () => {
    expect(await opened({ ok: true, name: 'Image from data.example.org', apart: 'outside the scan’s extent, 10 km away' })).toEqual([]);
  });
});
