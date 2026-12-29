/**
 * exportPanelProductSelection.test.ts
 *
 * The Results shelf's Export action opens the Products lane with one product
 * marked. The mark belongs to that hand-off only: it goes once the product is
 * used and when the active scan changes, so a later render never highlights a
 * product nobody asked for. The terrain lane's arrival also re-renders the
 * export-health block, so its "Terrain products" row follows the run.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { buildExportHealth } from '../src/intelligence/scanStory';

beforeAll(() => { installLiveFakeDom(); });

async function panel(extra: Record<string, unknown> = {}) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const p = new ExportPanel({
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
    ...extra,
  } as ConstructorParameters<typeof ExportPanel>[0]);
  return { p, root: p.element as unknown as FakeEl };
}

const lane = { ready: () => true, run: () => {} };
const marked = (root: FakeEl): string[] =>
  root.findAll((e) => e.hasClass('olv-export-product-group') && e.hasClass('is-selected')).map((e) => e.dataset.product!);

describe('Export panel product selection', () => {
  it('drops the mark once the marked product is used', async () => {
    const { p, root } = await panel();
    p.setTerrainExports(lane);
    expect(p.select('terrain-dem')).toBe(true);
    expect(marked(root)).toEqual(['terrain-dem']);
    const group = root.find((e) => e.dataset.product === 'terrain-dem')!;
    group.find((e) => e.tagName === 'button')!.fire('click');
    p.refresh();
    expect(marked(root)).toEqual([]);
  });

  it('drops the mark when the active scan changes', async () => {
    let scan = 'a';
    const { p, root } = await panel({ getActiveScanId: () => scan });
    p.setTerrainExports(lane);
    p.select('contours');
    p.refresh();
    expect(marked(root)).toEqual(['contours']);
    scan = 'b';
    p.refresh();
    expect(marked(root)).toEqual([]);
    scan = 'a';
    p.refresh();
    expect(marked(root)).toEqual([]);
  });
});

describe('Export panel keyboard focus over a redraw', () => {
  let focused: FakeEl | null = null;
  const focus = FakeEl.prototype.focus;
  beforeAll(() => {
    FakeEl.prototype.focus = function (this: FakeEl) { focused = this; };
    // The page's focus: a control that has left the page holds none.
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => focused });
  });
  afterAll(() => {
    FakeEl.prototype.focus = focus;
    Reflect.deleteProperty(document, 'activeElement');
  });
  /** A panel with one measurement, whose GeoJSON export is ready until `refuse` is called. */
  const measured = async () => {
    let status = { ready: true, reason: '' };
    const { p, root } = await panel({
      exportMeasurements: () => {}, measurementCount: () => 1, measurementGeoJsonStatus: () => status,
      exportKml: () => {}, runAction: () => {},
    });
    const held = (): string | null => (focused && root.contains(focused) ? focused.textContent : null);
    return { p, root, held, refuse: () => { status = { ready: false, reason: 'Needs a georeferenced scan.' }; } };
  };

  it('stays in the group the Results list opened when its first product turns out to be unavailable', async () => {
    const { p, held, refuse } = await measured();
    expect(p.select('measurements')).toBe(true);
    expect(held()).toBe('GeoJSON');
    refuse();
    p.refresh();
    expect(held()).toBe('CSV');
  });

  it('stays on the button that has it', async () => {
    const { p, root, held } = await measured();
    for (const text of ['CSV', 'Save session', 'Products ▾']) {
      root.find((e) => e.tagName === 'button' && e.textContent === text)!.focus();
      p.refresh();
      expect(held()).toBe(text);
    }
  });

  it('stays on the format, compression and coordinate system choice that was pressed', async () => {
    const { root, held } = await measured();
    for (const text of ['LAS 1.2', 'LAZ (.laz)', 'LAS 1.4', 'XYZ', 'Assign EPSG', 'Reproject', 'Keep']) {
      const pill = root.find((e) => e.tagName === 'button' && e.textContent === text)!;
      pill.focus();
      pill.fire('click');
      expect(held()).toBe(text);
    }
  });

  it('stays on a tick box that is drawn again', async () => {
    const summary = { name: 'a.las', pointCount: 1, classProvenance: 'file', classification: undefined };
    const { p, root } = await panel({ summaryInfo: () => summary, hasFullSource: () => true, isReduced: () => true });
    p.refresh();
    const box = (label: string): FakeEl => root.find((e) => e.tagName === 'label' && e.textContent === label)!.find((e) => e.tagName === 'input')!;
    for (const label of ['Convert at full resolution', 'Include classification']) {
      const before = box(label);
      before.focus();
      p.refresh();
      expect(focused).toBe(box(label));
      expect(focused).not.toBe(before);
    }
  });

  it('is left alone when it is outside the list', async () => {
    const { p } = await measured();
    const outside = new FakeEl('button');
    outside.focus();
    p.refresh();
    expect(focused).toBe(outside);
  });
});

describe('Export panel note on a ready terrain product', () => {
  it('shows under its button, and stays after an export', async () => {
    const { p, root } = await panel();
    const note = 'Leaves out classified noise (7, 18), set in Contour Studio.';
    p.setTerrainExports({ ready: () => true, status: (k) => ({ ready: true, reason: '', ...(k === 'dem' ? { note } : {}) }), run: () => ({ ok: true }) });
    const hint = (product: string) => root.find((e) => e.dataset.product === product)!.find((e) => e.hasClass('olv-export-fullres-hint'))!.textContent;
    expect(hint('terrain-dem')).toBe(note);
    expect(hint('contours')).toBe('');
    root.find((e) => e.dataset.product === 'terrain-dem')!.find((e) => e.tagName === 'button')!.fire('click');
    expect(hint('terrain-dem')).toBe(note);
  });
});

describe('Export panel terrain readiness row', () => {
  it('reads the run once the terrain lane arrives', async () => {
    let analysed = false;
    const { p, root } = await panel({
      exportHealth: () => buildExportHealth({ pointCount: 10, surfaceTier: analysed ? 'Good' : undefined }),
    });
    p.refresh();
    expect(root.textContent).toContain('Not analysed');
    analysed = true;
    p.setTerrainExports(lane);
    expect(root.textContent).not.toContain('Not analysed');
    expect(root.textContent).toContain('Export-ready');
  });
});

describe('Export panel terrain lane refusals', () => {
  const productButton = (root: FakeEl, product: string): FakeEl =>
    root.find((e) => e.dataset.product === product)!.find((e) => e.tagName === 'button')!;
  const hintOf = (root: FakeEl, product: string): string =>
    root.find((e) => e.dataset.product === product)!.find((e) => e.hasClass('olv-export-fullres-hint'))!.textContent;

  it('disables a product that cannot run and says why', async () => {
    const reason = 'No contours at this interval to export.';
    const { p, root } = await panel();
    p.setTerrainExports({
      ready: () => true,
      status: (kind) => (kind === 'contours' ? { ready: false, reason } : { ready: true, reason: '' }),
      run: () => ({ ok: true }),
    });
    const btn = productButton(root, 'contours');
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe(reason);
    expect(hintOf(root, 'contours')).toBe(reason);
    expect(productButton(root, 'terrain-dem').disabled).toBe(false);
  });

  it('shows the reason when a product refuses at click time', async () => {
    const reason = 'Run a terrain analysis first.';
    const { p, root } = await panel();
    p.setTerrainExports({ ready: () => true, run: () => ({ ok: false, reason }) });
    productButton(root, 'terrain-dem').fire('click');
    expect(hintOf(root, 'terrain-dem')).toBe(reason);
  });

  it('shows the gate reason when a product refuses after it starts', async () => {
    const reason = 'The selected area has too much unsupported surface.';
    const { p, root } = await panel();
    p.setTerrainExports({ ready: () => true, run: () => Promise.resolve({ ok: false, reason }) });
    productButton(root, 'contours').fire('click');
    await Promise.resolve();
    await Promise.resolve();
    expect(hintOf(root, 'contours')).toBe(reason);
  });
});

describe('Export panel terrain lane before a run', () => {
  const waiting = 'DEM package (ZIP), Contour map sheet (PDF) and Contour map (PNG) show here once a terrain run exists. Run a terrain analysis first.';
  const elsewhere = 'Other files are made in Analyse: the Drainage sheet (PDF) and package in Flow Pulse, the Terrain Access package in Terrain Access, and the Space report (PDF), Object report (PDF) and Floor plan preview (interior scans) in Objects & Space. A profile sheet comes from Export PDF on a profile in Measure.';

  it('says what the terrain lane holds and why it is empty, with no lane or a lane not ready', async () => {
    const { p, root } = await panel({ runAction: () => {} });
    p.refresh();
    expect(root.textContent).toContain(waiting);
    p.setTerrainExports({ ready: () => false, run: () => {} });
    expect(root.textContent).toContain(waiting);
    expect(root.find((e) => e.dataset.product === 'terrain-dem')).toBeUndefined();
  });

  it('drops the waiting line once the run is ready, and always says where the other files are made', async () => {
    const { p, root } = await panel({ runAction: () => {} });
    p.refresh();
    expect(root.textContent).toContain(elsewhere);
    p.setTerrainExports(lane);
    expect(root.textContent).not.toContain(waiting);
    expect(root.textContent).toContain(elsewhere);
  });
});
