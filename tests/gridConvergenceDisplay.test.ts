/**
 * gridConvergenceDisplay.test.ts: the compass and the sun shading controls
 * state how far grid north is from true north at the scan centre.
 */
import { describe, it, expect, afterEach } from 'vitest';
import type { CameraOrientation } from '../src/render/viewCubeMath';
import type { ScanConvergenceSource } from '../src/app/scanConvergence';
import { installFakeDom, uninstallFakeDom, type FakeEl as PanelEl } from './support/measurePanelDom';
import { createSunShading, type SunShadingHost } from '../src/app/sunShading';
import { setElevationShade } from '../src/render/sunShading/elevationShade';
import { PointCloud } from '../src/model/PointCloud';
import { unknownCrs, type ResolvedCrs } from '../src/geo/CoordinateTypes';

const NOTE = 'True north is 2.27° west of grid north at the scan centre.';
const GEOGRAPHIC_NOTE = 'No grid convergence figure: the coordinate system is geographic (longitude and latitude), so north is along the meridian.';

/** A scan in EPSG:32612 centred on (719413.70, 5431792.86), where PROJ gives 2.26502720°. */
function utmScan(): { src: ScanConvergenceSource; frame: { kind: 'projected' | 'geographic'; epsg: number } } {
  const frame = { kind: 'projected' as 'projected' | 'geographic', epsg: 32612 };
  return {
    frame,
    src: {
      crs: () => frame,
      sceneOrigin: () => [719413.70, 5431792.86, 0],
      sceneBounds: () => [-10, -20, 0, 10, 20, 5],
      upIsZ: () => true,
    },
  };
}

/** The few DOM members the view cube touches. */
class CubeEl {
  className = '';
  type = '';
  title = '';
  textContent = '';
  hidden = false;
  tabIndex = 0;
  readonly style: Record<string, string> = { cssText: '' };
  readonly attrs: Record<string, string> = {};
  readonly children: CubeEl[] = [];
  readonly classList = { toggle: (): void => {} };
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  appendChild(c: CubeEl): CubeEl { this.children.push(c); return c; }
  addEventListener(): void {}
  removeEventListener(): void {}
  contains(): boolean { return false; }
  remove(): void {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 1440, bottom: 800, width: 1440, height: 800 }; }
  all(): CubeEl[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

const g = globalThis as unknown as Record<string, unknown>;
afterEach(() => {
  delete g.document; delete g.matchMedia; delete g.window; delete g.ResizeObserver;
  uninstallFakeDom();
  setElevationShade(null);
});

describe('compass north face', () => {
  const LEVEL: CameraOrientation = { forward: [0, 1, 0], up: [0, 0, 1], upIsZ: true };

  async function mount(geographic: boolean, northSource: ScanConvergenceSource) {
    g.document = { createElement: () => new CubeEl() };
    g.matchMedia = () => ({ matches: false });
    g.window = { addEventListener: () => {}, removeEventListener: () => {} };
    const { mountViewCube } = await import('../src/ui/viewCube');
    const host = new CubeEl();
    const handle = mountViewCube({
      host: host as unknown as HTMLElement,
      getOrientation: () => LEVEL,
      isGeographic: () => geographic,
      northSource,
      onView: () => {}, onOrient: () => {},
      obstacles: () => [],
    });
    const north = () => host.all().find((e) => e.attrs['data-north'] === 'true');
    return { handle, host, north };
  }

  it('states the convergence on the north face', async () => {
    const { north } = await mount(true, utmScan().src);
    expect(north()!.title).toBe(`Grid north face. ${NOTE}`);
    expect(north()!.attrs['aria-description']).toBe(NOTE);
  });

  it('follows a CRS change on the next frame', async () => {
    const scan = utmScan();
    const { handle, north } = await mount(true, scan.src);
    scan.frame.kind = 'geographic';
    handle.update();
    expect(north()!.title).toBe(`Grid north face. ${GEOGRAPHIC_NOTE}`);
  });

  it('a local frame has no north face and no note', async () => {
    const { host } = await mount(false, utmScan().src);
    expect(host.all().some((e) => e.attrs['data-north'] === 'true')).toBe(false);
    expect(host.all().some((e) => e.title.includes('True north'))).toBe(false);
  });
});

describe('compass controller', () => {
  it('hands the cube a north source built from the CRS and the viewer', async () => {
    const { createCompassController } = await import('../src/ui/compassController');
    const scan = utmScan();
    let given: { northSource?: ScanConvergenceSource } | null = null;
    const compass = createCompassController({
      host: () => ({}) as HTMLElement,
      urlParams: new URLSearchParams('viewcube=1'),
      platform: { readPref: () => null, writePref: () => {} },
      loadCube: async () => (opts) => { given = opts; return { update: () => {}, place: () => {}, dispose: () => {} }; },
      northFrame: () => scan.frame,
    });
    compass.attachViewer({
      clouds: () => ({ length: 1 }),
      cameraOrientation: () => ({ forward: [0, 1, 0], up: [0, 0, 1], upIsZ: true }),
      onDrawnFrame: () => () => {},
      setStandardView: () => {}, orientView: () => {}, frameAll: () => {},
      measure: { sceneOrigin: [719413.70, 5431792.86, 0] },
      mergedVisibleBounds: () => [-10, -20, 0, 10, 20, 5],
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const { scanConvergenceNote } = await import('../src/app/scanConvergence');
    expect(given!.northSource).toBeDefined();
    expect(scanConvergenceNote(given!.northSource!)()).toBe(NOTE);
  });
});

describe('sun shading', () => {
  it('the controller reports the north note with the sun settings', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const cloud = new PointCloud({ positions, origin: [0, 0, 0], sourceFormat: 'las', name: 'a' } as ConstructorParameters<typeof PointCloud>[0]);
    const crs = { ...unknownCrs(), kind: 'projected', linearUnit: 'metre', linearUnitToMetres: 1 } as ResolvedCrs;
    const host = {
      viewer: {
        clouds: () => ['1'], getCloud: () => cloud, colorModeOf: () => 'elevation', isStreamingActive: () => false,
        refreshProjectSharedElevation: () => {}, requestFrame: () => {}, onColorContextChanged: undefined,
      },
      crs: { current: () => crs, resolveFor: () => crs, context: () => { throw new Error('unused'); }, subscribe: () => () => {} },
      activeId: () => '1',
      northNote: () => NOTE,
    } as unknown as SunShadingHost;
    const said: { north?: string | null }[] = [];
    const sun = createSunShading(host, (s) => said.push(s), () => new Promise(() => {}));
    sun.set({ strength: 0.5 });
    expect(said.at(-1)!.north).toBe(NOTE);
    sun.dispose();
  });

  it('the mounted controls work the note out from the viewer and the active CRS', async () => {
    installFakeDom();
    const { mountSunShading } = await import('../src/app/sunShading');
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const cloud = new PointCloud({ positions, origin: [0, 0, 0], sourceFormat: 'las', name: 'a' } as ConstructorParameters<typeof PointCloud>[0]);
    const crs = { ...unknownCrs(), kind: 'projected', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1 } as ResolvedCrs;
    const host = {
      viewer: {
        clouds: () => ['1'], getCloud: () => cloud, colorModeOf: () => 'elevation', isStreamingActive: () => false,
        refreshProjectSharedElevation: () => {}, requestFrame: () => {}, onColorContextChanged: undefined,
        measure: { sceneOrigin: [719413.70, 5431792.86, 0] },
        mergedVisibleBounds: () => [-10, -20, 0, 10, 20, 5],
        cameraOrientation: () => ({ forward: [0, 1, 0], up: [0, 0, 1], upIsZ: true }),
      },
      crs: { current: () => crs, resolveFor: () => crs, context: () => ({ kind: 'projected', epsg: 32612 }), subscribe: () => () => {} },
      activeId: () => '1',
    } as unknown as SunShadingHost;
    const slot = document.createElement('div');
    const sun = mountSunShading(slot, host);
    const line = (slot as unknown as PanelEl).querySelector('.olv-sun-north')!;
    expect(line.textContent).toBe(NOTE);
    sun.dispose();
  });

  it('the control shows the note under the sun direction while the sun is on', async () => {
    installFakeDom();
    const { createSunShadingControl } = await import('../src/ui/inspector/sunShadingControl');
    const control = createSunShadingControl({ onChange: () => {}, onCancel: () => {} });
    const root = control.element as unknown as PanelEl;
    const line = () => root.querySelector('.olv-sun-north')!;
    const settings = { strength: 0.5, azimuthDeg: 315, altitudeDeg: 30 };
    control.show({ status: '', busy: false, enabled: true, settings, north: NOTE });
    expect(line().textContent).toBe(NOTE);
    expect(line().classList.contains('olv-hidden')).toBe(false);
    control.show({ status: '', busy: false, enabled: true, settings: { ...settings, strength: 0 }, north: NOTE });
    expect(line().classList.contains('olv-hidden')).toBe(true);
  });
});
