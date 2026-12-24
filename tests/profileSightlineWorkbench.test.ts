/** The line of sight inside the workbench: the plot, the PNG request, and the runtime that opens and closes the tool. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileWorkbenchOptions } from '../src/ui/ProfileWorkbench';
import type { WorkbenchSectionScene } from '../src/app/profileWorkbenchSection';
import type { SightlineFormPorts } from '../src/ui/profileSightlineForm';
import type { Sightline } from '../src/render/measure/profileSightlineDisplay';
import type { ProfileSectionResult } from '../src/render/measure/profileSectionSeam';
import { composeProfileSectionImage } from '../src/render/measure/profileSectionImage';
import { SUPPORT_MEASURED, traceVisibility } from '../src/terrain/profileVisibility';

const trace = traceVisibility({
  surface: { cols: 11, rows: 1, cellSize: 1, originX: 0, originY: 0, horizontalToMetres: 1, verticalToMetres: 1, heights: new Float32Array(11).fill(100), support: new Uint8Array(11).fill(SUPPORT_MEASURED) },
  start: { x: 0.5, y: 0.5, baseM: 100, offsetM: 20 }, end: { x: 10.5, y: 0.5, baseM: 100, offsetM: 2 },
});
const SIGHT: Sightline = {
  trace, horizontalToMetres: 1, verticalToMetres: 1, datum: 0, onDatum: true, cellM: 1, limit: null, endLimits: [], notes: [], obstruction: 'bare-earth',
  observer: { surface: 'bare-earth', baseM: 100, offsetM: 20 }, target: { surface: 'bare-earth', baseM: 100, offsetM: 2 },
};

const h = vi.hoisted(() => ({
  mounts: [] as ProfileWorkbenchOptions[],
  hooks: [] as { onReady?: (plot: unknown) => void; onControls?: (c: Record<string, unknown>) => void }[],
  ports: [] as SightlineFormPorts[],
  form: { check: vi.fn(() => false), refreshUnits: vi.fn(), dispose: vi.fn() },
  refusal: null as string | null,
  loads: [] as (() => void)[],
  fail: false,
}));
vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<typeof import('../src/lazyChunks')>()),
  loadProfileWorkbench: () => Promise.resolve({
    mountProfileWorkbench: (_host: unknown, options: ProfileWorkbenchOptions) => {
      h.mounts.push(options);
      return { element: {}, close: () => {}, setStatus: () => {} };
    },
  }),
  loadProfileSightline: () => new Promise((resolve, reject) => {
    h.loads.push(() => (h.fail ? reject(new Error('chunk')) : resolve({
      mountSightlineForm: (_slot: unknown, ports: SightlineFormPorts) => { h.ports.push(ports); return h.form; },
      sightlineRefusal: () => h.refusal,
      readSightline: () => Promise.resolve({ sightline: SIGHT, stale: () => null }),
      traceVisibilityInWorker: () => {},
      watchComparison: () => {},
    })));
  }),
}));
vi.mock('../src/app/profileWorkbenchStage', () => ({ createStageProfileWorkbench: () => ({ host: () => ({}), canDock: () => true, release: () => {} }) }));
vi.mock('../src/app/profileWorkbenchSection', async (orig) => ({
  ...(await orig<typeof import('../src/app/profileWorkbenchSection')>()),
  presentWorkbenchSection: (_handle: unknown, _id: string, _scene: unknown, hooks: (typeof h.hooks)[number]) => { h.hooks.push(hooks); return () => {}; },
  exportProfileSectionImagePng: () => Promise.resolve(),
}));

const { createProfileWorkbenchRuntime } = await import('../src/app/profileWorkbenchRuntime');
const real = await vi.importActual<typeof import('../src/app/profileWorkbenchSection')>('../src/app/profileWorkbenchSection');

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('the runtime', () => {
  let line = { a: [0, 0, 0], b: [10, 0, 0], corridorWidth: 1 };
  const scene = (): WorkbenchSectionScene => ({
    profile: () => line, verticalScale: () => ({ toMetres: 1200 / 3937, assumed: false }), unitSystem: () => 'imperial',
  }) as unknown as WorkbenchSectionScene;
  const slot = () => ({ textContent: '' }) as HTMLElement;

  beforeEach(() => {
    line = { a: [0, 0, 0], b: [10, 0, 0], corridorWidth: 1 };
    for (const list of [h.mounts, h.hooks, h.ports, h.loads]) list.length = 0;
    h.refusal = null;
    h.fail = false;
    for (const f of Object.values(h.form)) f.mockClear();
  });

  async function open(at = slot()) {
    const live = createProfileWorkbenchRuntime({ stage: { root: {} as HTMLElement }, scene: scene() });
    await live.open({ id: 'p', kind: 'profile', name: 'P' });
    h.mounts[0]!.onToggleSightline!(at);
    return { live, at };
  }
  const signal = () => new AbortController().signal;
  const choices = {} as Parameters<SightlineFormPorts['run']>[0];

  it('loads the tool on the first press and draws through the live plot', async () => {
    await open();
    h.loads[0]!();
    await settle();
    const ports = h.ports[0]!;
    expect(await ports.run(choices, signal())).toEqual({ refusal: 'The section is still being read. Check again when it has finished.' });
    const setSightline = vi.fn();
    h.hooks[0]!.onControls!({ setRawFilter: () => {}, setGroundComparison: () => {}, refreshUnits: () => {}, setSightline });
    const answer = await ports.run(choices, signal());
    expect(answer).toMatchObject({ sightline: SIGHT });
    ports.draw(SIGHT);
    expect(setSightline).toHaveBeenCalledWith(SIGHT);
    expect(ports.units()).toEqual({ system: 'imperial', foot: 'us' });
  });

  it('refuses, and marks a result stale, once the line is not the one the section was read along', async () => {
    await open();
    h.loads[0]!();
    await settle();
    h.hooks[0]!.onControls!({ setSightline: () => {} });
    const answer = await h.ports[0]!.run(choices, signal());
    if (!answer || 'refusal' in answer) throw new Error('refused');
    expect(answer.stale()).toBeNull();
    line = { ...line, b: [12, 0, 0] };
    const why = 'The line or corridor changed after this section was read. Re-read the section, then check again.';
    expect(answer.stale()).toBe(why);
    expect(h.ports[0]!.refusal()).toBe(why);
    expect(await h.ports[0]!.run(choices, signal())).toEqual({ refusal: why });
  });

  it('closed while loading, it mounts nothing', async () => {
    await open();
    h.mounts[0]!.onToggleSightline!(null);
    h.loads[0]!();
    await settle();
    expect(h.ports).toHaveLength(0);
  });

  it('closing the panel or the dock disposes the tool', async () => {
    const { live } = await open();
    h.loads[0]!();
    await settle();
    h.mounts[0]!.onToggleSightline!(null);
    expect(h.form.dispose).toHaveBeenCalledTimes(1);
    h.mounts[0]!.onToggleSightline!(slot());
    h.loads[1]!();
    await settle();
    live.close();
    expect(h.form.dispose).toHaveBeenCalledTimes(2);
  });

  it('checks the result before a PNG and prints it again on a unit change', async () => {
    const { live } = await open();
    h.loads[0]!();
    await settle();
    h.hooks[0]!.onReady!({});
    await h.mounts[0]!.onExportImage!();
    expect(h.form.check).toHaveBeenCalled();
    live.unitsChanged!();
    expect(h.form.refreshUnits).toHaveBeenCalled();
  });

  it('a tool that does not load says so in its panel', async () => {
    h.fail = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { at } = await open();
    expect(at.textContent).toBe('Loading.');
    h.loads[0]!();
    await settle();
    expect(at.textContent).toBe('The line-of-sight tool could not be loaded. Close it and open it again.');
    log.mockRestore();
  });
});

describe('the plot and its image', () => {
  function section(): ProfileSectionResult {
    const count = 11;
    return {
      points: {
        count, chainage: Float32Array.from({ length: count }, (_, i) => i), height: new Float64Array(count).fill(100), lateralOffset: new Float32Array(count),
        sourceSlot: new Uint16Array(count), pointIndex: new Uint32Array(count), channelPresence: new Uint8Array(count),
      },
      frame: { origin: [0, 0, 0], horizontalLength: 10 }, band: 1, scope: 'static', scopeLabel: 'One loaded layer.', classificationOnEverySource: true,
      streamingComplete: null, sources: [], generation: 1, aborted: false, skippedSlots: [], examined: count,
      withheld: { sourcePoints: count, withheldExcluded: 0, analysedPoints: count },
    } as unknown as ProfileSectionResult;
  }
  function recorder() {
    const texts: string[] = [];
    const noop = (): void => {};
    return {
      texts,
      ctx: {
        fillStyle: '', strokeStyle: '', lineWidth: 0, globalAlpha: 1, font: '', textAlign: '', textBaseline: '', setTransform: noop, clearRect: noop, fillRect: noop,
        beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop, setLineDash: noop, fillText: (t: string) => { texts.push(t); }, measureText: (t: string) => ({ width: t.length * 6 }),
      },
    };
  }
  const canvas = (ctx: unknown) => ({ width: 0, height: 0, clientWidth: 600, clientHeight: 300, getContext: () => ctx }) as never;
  const size = { width: 1600, height: 900, devicePixelRatio: 1 };
  const request = (sightline: Sightline | null) => {
    const { ctx, texts } = recorder();
    const plot = real.prepareWorkbenchSection({ section: section(), canvas: canvas(ctx), sightline });
    return { plot, texts, image: plot.imageRequest({} as never, size, { name: 'P', generatedAt: null }) };
  };

  it('draws the labelled ray inside the plot and hands the same result to the image', () => {
    const { plot, texts, image } = request(SIGHT);
    expect(texts).toContain('Clear');
    expect(image.sightline).toBe(SIGHT);
    // The ray starts 20 above ground that is level at 100.
    expect(image.bounds.maxHeight).toBe(120);
    const y = plot.frame()!.view;
    expect(y.centreHeight + 150 / y.pxPerHeight).toBeGreaterThanOrEqual(120);
    expect(image.legend!.caption).toMatch(/^Line of sight \(experimental\): Clear\./);
  });

  it('on level ground the surface line lies above the terrain strip, in the plot and in the image', () => {
    // Level ground is the lowest height of the plot, where the strip is painted afterwards.
    const surfaceY: number[] = [];
    const stripTop: number[] = [];
    const ctx = {
      ...recorder().ctx, save: () => {}, restore: () => {}, translate: () => {}, rotate: () => {}, rect: () => {}, clip: () => {},
      lineTo: (_x: number, y: number) => { if (ctx.strokeStyle === 'rgb(150, 150, 156)') surfaceY.push(y); },
      fillRect: (_x: number, y: number) => { if (ctx.fillStyle === '#8a8f98') stripTop.push(y); },
    };
    const support = [{ from: 0, to: 1, support: 'measured' }] as never;
    const plot = real.prepareWorkbenchSection({ section: section(), canvas: canvas(ctx), sightline: SIGHT, support });
    const check = (): void => {
      expect(surfaceY.length).toBeGreaterThan(0);
      expect(stripTop).toHaveLength(1);
      expect(Math.max(...surfaceY)).toBeLessThan(stripTop[0]! - 4);
      surfaceY.length = 0;
      stripTop.length = 0;
    };
    check();
    composeProfileSectionImage(plot.imageRequest({ ctx, setBackingSize: () => {} } as never, size, { name: 'P', generatedAt: null }));
    check();
  });

  it('without a line of sight the plot fits the section with no margin', () => {
    const { ctx } = recorder();
    const plot = real.prepareWorkbenchSection({ section: { ...section(), points: { ...section().points, height: Float64Array.from({ length: 11 }, (_, i) => 100 + i) } }, canvas: canvas(ctx) });
    expect(plot.frame()!.view.pxPerHeight).toBe(30);
  });

  it('without one the image request and the extent are as before', () => {
    const { image, texts } = request(null);
    expect('sightline' in image).toBe(false);
    expect(image.legend).toBeNull();
    expect(image.bounds).toEqual({ minChainage: 0, maxChainage: 10, minHeight: 100, maxHeight: 100 });
    expect(texts).not.toContain('Clear');
  });

  it('the control handed to the runtime draws a result over the section and takes it off', () => {
    const { ctx, texts } = recorder();
    let controls: { setSightline(s: Sightline | null): void } | undefined;
    const plots: { imageRequest: (...a: never[]) => { sightline?: unknown } }[] = [];
    const s = section();
    const release = real.presentWorkbenchSection(
      { canvas: canvas(ctx), setScope: () => {}, setGroundBasis: () => {}, setStatus: () => {}, setDetail: () => {} }, 'p',
      {
        profile: () => ({ a: [0, 0, 0], b: [10, 0, 0], corridorWidth: 1 }), metresPerUnit: () => 1, verticalScale: () => ({ toMetres: 1, assumed: false }), devicePixelRatio: () => 1,
        // eslint-disable-next-line require-yield
        sectionChunks: function* () { return s; }, scheduleSlice: (run: () => void) => run(), observeCanvasSize: () => () => {},
      } as unknown as WorkbenchSectionScene,
      { onControls: (c) => { controls = c; }, onReady: (p) => { plots.push(p as never); } },
    );
    controls!.setSightline(SIGHT);
    expect(texts).toContain('Clear');
    const of = (i: number) => plots.at(i)!.imageRequest(...([{}, size, { name: 'P', generatedAt: null }] as never[]));
    expect(of(-1).sightline).toBe(SIGHT);
    controls!.setSightline(null);
    expect('sightline' in of(-1)).toBe(false);
    release();
  });
});
