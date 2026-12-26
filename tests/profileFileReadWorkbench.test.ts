/**
 * profileFileReadWorkbench.test.ts: the workbench's Read from the file control.
 * One read feeds the chart and the section of the dock, a late or cancelled
 * read changes nothing, and the read goes with the line, the scan and the dock.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';
import { fileReadRig } from './helpers/fileReadRig';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import type { ProfileWorkbenchOptions } from '../src/ui/ProfileWorkbench';
import type { WorkbenchSectionScene } from '../src/app/profileWorkbenchSection';
import type { ProfileSectionResult } from '../src/render/measure/profileSectionSeam';

interface Dock { options: ProfileWorkbenchOptions; status: string[]; shown: boolean[]; close(): void }
const h = vi.hoisted(() => ({ docks: [] as Dock[], pngs: [] as { section: ProfileSectionResult }[], sections: [] as ProfileSectionResult[], scenes: [] as WorkbenchSectionScene[] }));

vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<typeof import('../src/lazyChunks')>()),
  loadProfileWorkbench: () => Promise.resolve({
    mountProfileWorkbench: (_host: unknown, options: ProfileWorkbenchOptions) => {
      const dock: Dock = { options, status: [], shown: [], close: () => options.onClose?.() };
      h.docks.push(dock);
      return { element: {}, close: () => {}, setStatus: (t: string) => dock.status.push(t), setFileRead: (v: boolean) => dock.shown.push(v) };
    },
  }),
}));
vi.mock('../src/app/profileWorkbenchStage', () => ({ createStageProfileWorkbench: () => ({ host: () => ({}), canDock: () => true, release: () => {} }) }));
vi.mock('../src/app/profileWorkbenchSection', () => ({
  presentWorkbenchSection: (_h: unknown, id: string, scene: WorkbenchSectionScene, hooks: { onReady(p: unknown): void; onControls(c: unknown): void }) => {
    h.scenes.push(scene);
    const p = scene.profile(id)!;
    const walk = scene.sectionChunks({ a: p.a, b: p.b, corridorWidth: p.corridorWidth });
    let step = walk.next();
    while (!step.done) step = walk.next();
    h.sections.push(step.value!);
    const plot = { section: step.value };
    hooks.onControls({ setRawFilter: () => hooks.onReady(plot), setGroundComparison: () => {}, setSightline: () => {}, refreshUnits: () => {} });
    hooks.onReady(plot);
    return () => {};
  },
  exportProfileSectionImagePng: (plot: { section: ProfileSectionResult }) => { h.pngs.push(plot); return Promise.resolve(); },
}));

const { createProfileWorkbenchRuntime } = await import('../src/app/profileWorkbenchRuntime');

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});
beforeEach(() => { h.docks.length = 0; h.pngs.length = 0; h.sections.length = 0; h.scenes.length = 0; });

async function dock(opts: Parameters<typeof fileReadRig>[0] = {}) {
  const r = await fileReadRig(opts);
  const told: string[] = [];
  const live = createProfileWorkbenchRuntime({
    stage: { root: {} as HTMLElement },
    scene: {
      profile: () => ({ a: [...r.m().points[0]], b: [...r.m().points[1]], corridorWidth: r.measure.profileCorridorOf(r.m()) }),
      sectionChunks: (req: Parameters<typeof r.seam.sectionChunks>[0]) => r.seam.sectionChunks(req),
    } as unknown as WorkbenchSectionScene,
    returns: r.returns,
    fileRead: { measure: () => r.measure, seam: () => r.seam },
    notify: (t) => told.push(t),
  });
  await live.open({ id: 'p1', kind: 'profile', name: 'Profile 1' });
  const d = h.docks[h.docks.length - 1]!;
  const last = () => h.sections[h.sections.length - 1]!;
  const chartRead = () => r.m().profileProvenance?.fileRead;
  return { r, live, d, told, last, chartRead, press: (on: boolean) => d.options.onToggleFileRead!(on), said: () => d.status[d.status.length - 1] };
}

describe('Read from the file in the workbench', () => {
  it('draws the chart, the section and the PNG from one read', async () => {
    const x = await dock();
    expect(x.last().fileRead).toBeUndefined();
    await expect(x.press(true)).resolves.toBe(true);
    expect(x.chartRead()).toBeDefined();
    expect(x.last().fileRead).toBe(x.chartRead());
    expect(x.last().points.count).toBe(x.chartRead()!.inCorridor - x.chartRead()!.withheld);
    expect(x.said()).toMatch(/every export of this profile use the returns read from the file/);
    await x.d.options.onExportImage!();
    expect(h.pngs[0]!.section.fileRead).toBe(x.chartRead());
    // Pressed again, it goes back.
    await expect(x.press(false)).resolves.toBe(false);
    expect(x.chartRead()).toBeUndefined();
    expect(x.last().fileRead).toBeUndefined();
    expect(x.said()).toBe('The profile shows the loaded points.');
  });

  it('is offered for a stream only, and states a refusal', async () => {
    const ept = await dock({ kind: 'ept' });
    await expect(ept.press(true)).resolves.toBe(false);
    expect(ept.said()).toMatch(/^Not read: this scan is streamed from EPT/);
    const none = await fileReadRig();
    none.state.stream = null;
    const live = createProfileWorkbenchRuntime({ stage: { root: {} as HTMLElement }, scene: { profile: () => ({ a: none.a, b: none.b, corridorWidth: 1 }), sectionChunks: none.seam.sectionChunks } as never, returns: none.returns, fileRead: { measure: () => none.measure, seam: () => none.seam } });
    await live.open({ id: 'p1', kind: 'profile', name: 'P' });
    expect(h.docks[h.docks.length - 1]!.options.onToggleFileRead).toBeUndefined();
  });

  it('tells the section when the corridor can be read', async () => {
    const offered = async (opts: Parameters<typeof fileReadRig>[0]): Promise<boolean> => { await dock(opts); return h.scenes.at(-1)!.fileReadOffered!(); };
    expect(await offered({})).toBe(true);
    expect(await offered({ kind: 'ept' })).toBe(false);
    expect(await offered({ statics: 1 })).toBe(false);
    expect(await offered({ metres: null })).toBe(false);
  });

  it('a cancelled read and a read that ends after the dock closed change nothing', async () => {
    let during = (): void => {};
    const decoder = { decode: (b: ArrayBuffer, meta: never, s: never) => { during(); return rawChunkDecoder.decode(b, meta, s); } } as never;
    const c = await dock({ decoder });
    const chart = c.r.m().profileChart;
    during = () => { void c.press(false); };
    await expect(c.press(true)).resolves.toBe(false);
    expect(c.said()).toBe('Reading cancelled. The profile shows the loaded points.');
    expect(c.r.m().profileChart).toBe(chart);
    const late = await dock({ decoder });
    during = () => { late.live.close(); };
    const before = late.r.m().profileChart;
    await expect(late.press(true)).resolves.toBe(false);
    expect(late.r.m().profileChart).toBe(before);
    expect(late.r.seam.fileRead()).toBeNull();
    expect(late.told).toEqual([]);
  });

  it('a changed line takes the read down with a notice and reads the section again', async () => {
    const x = await dock();
    await x.press(true);
    x.r.m().points[1] = [x.r.b[0] - 6, x.r.b[1], x.r.b[2]];
    x.r.measure.renameMeasurement('p1', 'Other'); // any change of the measurements
    x.live.checkFileRead!();
    expect(x.chartRead()).toBeUndefined();
    expect(x.d.shown).toEqual([false]);
    expect(x.said()).toMatch(/^The returns read from the file were let go/);
    expect(x.last().fileRead).toBeUndefined();
    expect(x.live.sectionStale!('p1')).toBe(false);
  });

  it('a changed corridor width takes it down', async () => {
    const x = await dock();
    await x.press(true);
    expect(x.r.measure.resampleProfile('p1', { corridorWidthM: 2, groundPercentile: null, sampleCount: null })).toBe(true);
    expect(x.chartRead()).toBeUndefined();
    x.live.checkFileRead!();
    expect(x.d.shown).toEqual([false]);
    expect(x.last().fileRead).toBeUndefined();
  });

  it('another scan opened beside it takes it down before an export', async () => {
    const x = await dock();
    await x.press(true);
    x.r.state.stream = { ...x.r.state.stream!, statics: 1 };
    await x.d.options.onExportImage!();
    expect(h.pngs[0]!.section.fileRead).toBeUndefined();
    expect(x.chartRead()).toBeUndefined();
  });

  it('a list loaded over the profile takes the read down: the chart and the section are of one read', async () => {
    const x = await dock();
    const saved = JSON.parse(JSON.stringify(x.r.m()));
    await x.press(true);
    // The same line, corridor and id, with the chart of the loaded points.
    x.r.measure.loadMeasurements([saved]);
    x.live.checkFileRead!();
    expect(x.chartRead()).toBeUndefined();
    expect(x.last().fileRead).toBeUndefined();
    expect(x.d.shown).toEqual([false]);
    expect(x.r.seam.fileRead()).toBeNull();
  });

  it('closing the dock returns the profile to the loaded points and says so', async () => {
    const x = await dock();
    await x.press(true);
    x.live.close();
    expect(x.chartRead()).toBeUndefined();
    expect(x.r.seam.fileRead()).toBeNull();
    expect(x.told).toEqual(['Profile 1 shows the loaded points: the returns read from the file were held for the workbench only.']);
    // Nothing is said once the scan is gone, or of a dock closed with no read held.
    const gone = await dock();
    await gone.press(true);
    gone.r.state.stream = null;
    gone.live.close();
    expect(gone.r.seam.fileRead()).toBeNull();
    expect(gone.told).toEqual([]);
    const y = await dock();
    y.live.close();
    expect(y.told).toEqual([]);
  });
});
