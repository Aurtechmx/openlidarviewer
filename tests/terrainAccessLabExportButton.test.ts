/**
 * terrainAccessLabExportButton.test.ts — drives the mounted Terrain Access Lab
 * over a live fake DOM: apply a profile, set start and goal from the
 * keyboard, run, and read the Export button's disabled state before and
 * after the run.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => [] as string[]);
vi.mock('../src/io/download', () => ({ downloadBytes: (name: string) => { saved.push(name); } }));
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { dtmProductDigest } from '../src/science/dtmProductDigest';

beforeAll(() => {
  installLiveFakeDom();
  const doc = (globalThis as unknown as { document: { createElement: (t: string) => unknown; createElementNS?: unknown } }).document;
  doc.createElementNS = (_ns: string, tag: string) => doc.createElement(tag);
  // The busy emblem appends text as well as elements.
  const append = FakeEl.prototype.append;
  FakeEl.prototype.append = function (this: FakeEl, ...kids: (FakeEl | string)[]): void {
    append.call(this, ...kids.map((k) => {
      if (typeof k !== 'string') return k;
      const t = new FakeEl('#text');
      t.textContent = k;
      return t;
    }));
  };
});

const { mountTerrainAccessInteractive } = await import('../src/ui/fieldSimulation/terrainAccessLab');

function flatDtm(cols: number, rows: number): DtmGrid {
  const n = cols * rows;
  return {
    z: new Float32Array(n), coverage: new Uint8Array(n).fill(2), confidence: new Float32Array(n).fill(100),
    counts: new Uint32Array(n).fill(1), interpDistanceCells: new Float32Array(n),
    cols, rows, cellSizeM: 1, originH1: 0, originH2: 0,
    crs: 'EPSG:32610', horizontalEpsg: 32610, verticalDatum: null, verticalEpsg: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n,
    analyzedPointCount: n, withheldExcluded: true, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}

const byClass = (root: FakeEl, cls: string): FakeEl => {
  const hit = root.find((e) => e.hasClass(cls));
  if (!hit) throw new Error(`no .${cls}`);
  return hit;
};

const key = (k: string) => ({ key: k, preventDefault: () => {} });

type Lab = ReturnType<typeof mountTerrainAccessInteractive>;

function mount(dsm?: unknown): { lab: Lab; root: FakeEl } {
  const lab = mountTerrainAccessInteractive({
    dtm: flatDtm(4, 3),
    scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true },
    layerId: 'layer-a',
    filename: 'site',
    verticalScaleResolved: true,
    dsm: dsm as never,
  });
  return { lab, root: lab.element as unknown as FakeEl };
}

async function applyProfile(root: FakeEl): Promise<void> {
  const values = ['test', '30', '30', '1', '0', '0'];
  const inputs = root.findAll((e) => e.hasClass('olv-ta-field-input'));
  inputs.forEach((input, i) => { (input as unknown as { value: string }).value = values[i] ?? ''; });
  byClass(root, 'olv-ta-form-submit').fire('click');
  // The map is built off the click: wait for the waiting line to go.
  for (let i = 0; i < 100 && root.find((e) => e.hasClass('olv-flow-busy')); i++) await new Promise((r) => setTimeout(r, 0));
}

function setEndpoints(root: FakeEl): void {
  const canvas = byClass(root, 'olv-ta-grid-canvas');
  canvas.fire('keydown', key('Enter'));
  root.find((e) => e.hasClass('olv-ta-segmented-btn') && e.dataset.value === 'goal')!.fire('click');
  canvas.fire('keydown', key('ArrowRight'));
  canvas.fire('keydown', key('ArrowDown'));
  canvas.fire('keydown', key('Enter'));
}

const runOf = (root: FakeEl) => byClass(root, 'olv-ta-run') as unknown as { onclick: () => Promise<void> };

describe('Terrain Access Lab export button', () => {
  it('is disabled until a run finds a route, then enabled', async () => {
    const { lab, root } = mount();
    await applyProfile(root);
    const exportButton = byClass(root, 'olv-ta-export');
    expect(exportButton.disabled).toBe(true);
    setEndpoints(root);
    expect(exportButton.disabled).toBe(true);
    await runOf(root).onclick();
    expect(byClass(root, 'olv-ta-run-card').textContent).toContain('geometric traversability screening');
    expect(exportButton.disabled).toBe(false);
    lab.dispose();
  });

  it('names the saved file once the package is downloaded', async () => {
    const { lab, root } = mount();
    await applyProfile(root);
    setEndpoints(root);
    await runOf(root).onclick();
    byClass(root, 'olv-ta-export').fire('click');
    for (let i = 0; i < 50 && saved.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(saved.at(-1)).toBe('site-terrain-access.zip');
    expect(root.textContent).toContain('Terrain Access package downloaded as site-terrain-access.zip.');
    lab.dispose();
  });

  it('moving the start or goal clears the route, its card and the export', async () => {
    const { lab, root } = mount();
    await applyProfile(root);
    setEndpoints(root);
    await runOf(root).onclick();
    const exportButton = byClass(root, 'olv-ta-export');
    expect(exportButton.disabled).toBe(false);
    root.find((e) => e.hasClass('olv-ta-segmented-btn') && e.dataset.value === 'start')!.fire('click');
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('Enter'));
    expect(exportButton.disabled).toBe(true);
    expect(byClass(root, 'olv-ta-run-card').textContent).not.toContain('geometric traversability screening');
    lab.dispose();
  });
});

describe('Terrain Access Lab endpoints after a profile edit', () => {
  it('the first click after the profile is applied again sets the start', async () => {
    const { lab, root } = mount();
    await applyProfile(root);
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    // Place the start with the default mode; the mode moves on to Set goal.
    canvas.fire('keydown', key('Enter'));
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('Enter'));
    await runOf(root).onclick();
    byClass(root, 'olv-ta-retry').fire('click');
    await applyProfile(root);
    byClass(root, 'olv-ta-grid-canvas').fire('keydown', key('Enter'));
    expect(byClass(root, 'olv-ta-live').textContent).toMatch(/^Start set to/);
    lab.dispose();
  });
});

describe('Terrain Access Lab failures', () => {
  // A terrain whose elevations throw once armed stands in for an internal failure.
  function trap(): { dtm: DtmGrid; arm: () => void } {
    let armed = false;
    const dtm = new Proxy(flatDtm(4, 3), {
      get(target, prop) {
        if (armed && prop === 'z') throw new Error('boom');
        return (target as unknown as Record<string | symbol, unknown>)[prop];
      },
    });
    return { dtm, arm: () => { armed = true; } };
  }

  function mountTrapped(dtm: DtmGrid): { lab: Lab; root: FakeEl } {
    const lab = mountTerrainAccessInteractive({
      dtm,
      scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true },
      layerId: 'layer-a', filename: 'site', verticalScaleResolved: true,
    });
    return { lab, root: lab.element as unknown as FakeEl };
  }

  it('a run that throws restores the controls and shows a failure card', async () => {
    const t = trap();
    const { lab, root } = mountTrapped(t.dtm);
    await applyProfile(root);
    setEndpoints(root);
    t.arm();
    await runOf(root).onclick();
    const card = byClass(root, 'olv-ta-run-card').textContent;
    expect(card).toContain('Terrain Access did not run');
    expect(card).toContain('could not finish: boom');
    expect((byClass(root, 'olv-ta-run') as unknown as { disabled: boolean }).disabled).toBe(false);
    lab.dispose();
  });

  it('a preview that throws shows a failure and a way back to the form', async () => {
    const t = trap();
    const { lab, root } = mountTrapped(t.dtm);
    t.arm();
    await applyProfile(root);
    expect(root.textContent).toContain('could not finish: boom');
    expect(byClass(root, 'olv-ta-retry')).toBeTruthy();
    lab.dispose();
  });
});

describe('Terrain Access Lab above-ground obstruction control', () => {
  it('is disabled, with the reason, when no aligned above-ground evidence is supplied', () => {
    const { lab, root } = mount();
    const toggle = byClass(root, 'olv-ta-obstacle-toggle') as unknown as { disabled: boolean };
    expect(toggle.disabled).toBe(true);
    expect(root.textContent).toContain('Above-ground evidence unavailable; this constraint cannot be evaluated.');
    lab.dispose();
  });

  it('is disabled for a supplied surface that is not aligned to the terrain', () => {
    const { lab, root } = mount({ z: new Float32Array(4), coverage: new Uint8Array(4), cols: 2, rows: 2, cellSizeM: 1, originH1: 0, originH2: 0 });
    expect((byClass(root, 'olv-ta-obstacle-toggle') as unknown as { disabled: boolean }).disabled).toBe(true);
    lab.dispose();
  });

  const alignedTo = (terrainDigest?: string) => ({
    z: new Float32Array(12), coverage: new Uint8Array(12).fill(1), cols: 4, rows: 3, cellSizeM: 1, originH1: 0, originH2: 0,
    frame: { crs: 'EPSG:32610', horizontalEpsg: 32610, verticalUnitToMetres: 1, orientation: 'rows-north-from-origin' },
    ...(terrainDigest !== undefined ? { terrainDigest } : {}),
  });

  it('is enabled when an aligned surface bound to this terrain is supplied', () => {
    const { lab, root } = mount(alignedTo(dtmProductDigest(flatDtm(4, 3))));
    expect((byClass(root, 'olv-ta-obstacle-toggle') as unknown as { disabled: boolean }).disabled).toBe(false);
    expect(root.textContent).not.toContain('Above-ground evidence unavailable');
    lab.dispose();
  });

  it('is disabled for an aligned surface bound to no terrain, or to another one', () => {
    for (const dsm of [alignedTo(), alignedTo('0'.repeat(64))]) {
      const { lab, root } = mount(dsm);
      expect((byClass(root, 'olv-ta-obstacle-toggle') as unknown as { disabled: boolean }).disabled).toBe(true);
      lab.dispose();
    }
  });
});
