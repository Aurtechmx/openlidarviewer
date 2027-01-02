/**
 * The reference plane's module loads on first use. While it loads, the scan
 * can close and a data image can be exported. The plane of a closed scan must
 * not be drawn on the next one, and a plane that arrives during an image
 * export must stay hidden until the export ends.
 */
import { describe, expect, it, vi } from 'vitest';

const chunk = vi.hoisted((): { arrive: (m: unknown) => void } => ({ arrive: () => {} }));
vi.mock('../src/lazyChunks', () => ({ loadWorkplane: () => new Promise((r) => { chunk.arrive = r; }) }));
vi.mock('../src/ui/dom', () => ({
  el: () => ({ setAttribute: () => {}, addEventListener: () => {}, classList: { toggle: () => {} } }),
}));

import { createReferencePlaneSection, type ReferencePlaneDeps } from '../src/ui/referencePlaneSection';
import { createWorkplaneController, type WorkplaneView } from '../src/app/workplaneController';
import type { WorkplaneMountDeps } from '../src/app/workplaneMount';
import { WorkplaneOverlay } from '../src/render/workplane/WorkplaneOverlay';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { WorkplaneSettings } from '../src/model/workplaneSettings';

/** The section over one open scan, with the real controller and drawing behind the module. */
function app() {
  const drawn = new Set<{ visible: boolean }>();
  let open = true;
  let broadcast: (resolved: unknown) => void = () => {};
  const toasts: string[] = [];
  const viewer = {
    getCameraState: () => ({ position: [30, -60, 80], target: [30, 30, 0] }), orthographic: false,
    derivedLayerHost: () => ({ add: (o: { visible: boolean }) => drawn.add(o), remove: (o: { visible: boolean }) => drawn.delete(o), requestFrame: () => {} }),
    onDrawnFrame: () => () => {}, pickPoint: () => null, mergedVisibleBounds: () => (open ? [0, 0, 0, 60, 60, 40] : null),
    isCloudVisible: () => true, getCloud: () => undefined, layerProjectOffset: () => null,
    measure: { worldUp: [0, 0, 1], datumResolved: true }, clouds: () => (open ? ['a'] : []), hasStreamingCloud: false,
  };
  const context = spatialContextFrom({ source: 'wkt', name: 'UTM', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false });
  const section = createReferencePlaneSection({
    viewer: () => viewer, canvas: { clientWidth: 1000, clientHeight: 800, addEventListener: () => {}, removeEventListener: () => {} },
    context: () => context, sceneOrigin: () => [500000, 4100000, 1000], toast: (t: string) => { toasts.push(t); }, hasScan: () => open,
    crs: { subscribe: (l: typeof broadcast) => { broadcast = l; return () => {}; } },
  } as unknown as ReferencePlaneDeps);
  const mountWorkplane = (deps: WorkplaneMountDeps, _body: unknown, onChange: (view: WorkplaneView) => void) => {
    const controller = createWorkplaneController({ ...deps, makeDrawing: (host) => new WorkplaneOverlay(host), lightBackdrop: () => false, onChange });
    return { controller, dispose: () => controller.dispose() };
  };
  return {
    section, toasts,
    moduleArrives: () => chunk.arrive({ mountWorkplane }),
    close: () => { open = false; broadcast(null); },
    openNext: () => { open = true; broadcast({ name: 'UTM' }); },
    shown: () => [...drawn].filter((o) => o.visible !== false).length,
  };
}
const PLANE: WorkplaneSettings = { enabled: true, orientation: 'horizontal', originH: [500030, 4100030], elevation: 1012.5, elevationSource: 'typed', fixedSpacing: null, points: null };
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('the plane of a session whose module loads late', () => {
  it('is drawn on the scan it was saved on', async () => {
    const a = app();
    const restored = a.section.restore(PLANE);
    a.moduleArrives();
    await restored;
    expect(a.shown()).toBe(1);
    expect(a.section.sessionState()?.elevation).toBe(1012.5);
  });

  it.each([['before', true], ['after', false]])('is not drawn on a scan opened %s the module arrives', async (_when, first) => {
    const a = app();
    const restored = a.section.restore(PLANE);
    a.close();
    if (first) a.openNext();
    a.moduleArrives();
    await restored;
    if (!first) a.openNext();
    await settle();
    expect(a.section.isEnabled()).toBe(false);
    expect(a.shown()).toBe(0);
    expect(a.section.figureNote()).toBeNull();
    expect(a.section.sessionState()).toBeUndefined();
  });

  it('is the one restored last when two sessions are restored before the module arrives', async () => {
    const a = app();
    const both = [a.section.restore(PLANE), a.section.restore({ ...PLANE, elevation: 1020 })];
    a.moduleArrives();
    await Promise.all(both);
    expect(a.section.sessionState()?.elevation).toBe(1020);
  });
});

describe('a data image exported while the module loads', () => {
  it('holds no plane, and the plane is drawn once the export ends', async () => {
    const a = app();
    const restored = a.section.restore(PLANE);
    const during = await a.section.without(async () => {
      a.moduleArrives();
      await restored;
      await settle();
      return a.shown();
    });
    await settle();
    expect([during, a.shown()]).toEqual([0, 1]);
  });

  it('gives the plane back when the export fails', async () => {
    const a = app();
    const restored = a.section.restore(PLANE);
    let during = -1;
    await expect(a.section.without(async () => {
      a.moduleArrives();
      await restored;
      during = a.shown();
      throw new Error('render lost');
    })).rejects.toThrow('render lost');
    await settle();
    expect([during, a.shown()]).toEqual([0, 1]);
  });

  it('does not hold back a plane that arrives after the export ended', async () => {
    const a = app();
    await a.section.without(async () => {});
    const restored = a.section.restore(PLANE);
    a.moduleArrives();
    await restored;
    expect(a.shown()).toBe(1);
  });
});
