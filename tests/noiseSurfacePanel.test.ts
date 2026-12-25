/**
 * noiseSurfacePanel.test.ts: the Analyse panel states what returns classed as
 * noise (7, 18) do to the above-ground height, and the DEM package option that
 * leaves them out.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { analyseContours, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { noiseFreeSurface } from '../src/terrain/surface/noiseFreeSurface';
import { canopyScale } from '../src/ui/noiseSurfaceControls';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { noiseScene, sceneReturns, LONE_NOISE, LOW_NOISE, OPEN_NOISE, ROOF_NOISE } from './helpers/noiseSurfaceScene';
import { textOf } from './helpers/zipReader';

const hoisted = vi.hoisted(() => ({ downloads: [] as { name: string; blob: Blob }[] }));
vi.mock('../src/io/download', () => ({
  triggerDownload: (blob: Blob, name: string) => { hoisted.downloads.push({ name, blob }); },
  downloadBytes: () => {},
}));

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => { hoisted.downloads.length = 0; });

async function shown(r: AnalyseContoursResult, verticalUnitToMetres = 1, more: { scan?: () => string; onStaleChange?: () => void } = {}) {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const panel = new AnalysePanel({
    getActiveScanId: more.scan ?? (() => 'scan-a'),
    ...(more.onStaleChange ? { onStaleChange: more.onStaleChange } : {}),
    getExportBasename: () => 'site',
    getMapContext: () => ({ worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre' as const, verticalUnitToMetres }),
  });
  panel.update(r);
  const root = panel.element as unknown as FakeEl;
  const label = root.findByText('Leave out classified noise (7, 18)')[0]!.parent!;
  return {
    panel, root,
    stats: root.findByClass('olv-analyse-surface-stat').map((n) => n.ownText),
    canopy: root.findByText('Canopy height (CHM)').find((n) => n.tagName !== 'option')?.parent?.findByClass('olv-analyse-caption')[0]?.ownText,
    label,
    check: label.children[0] as unknown as FakeEl & { checked: boolean },
    off: () => label.children[0]!.getAttribute('aria-disabled') === 'true',
    helpEl: () => label.parent!.children[label.parent!.children.indexOf(label) + 1]!,
    help: () => label.parent!.children[label.parent!.children.indexOf(label) + 1]!.ownText,
    exportDem: () => (panel as unknown as { _exportDemPackage(b: unknown): Promise<void> })._exportDemPackage(new FakeEl('button')),
  };
}

describe('the above-ground height tile', () => {
  it('gives the maximum without noise beside a maximum that includes it', async () => {
    const p = await shown(noiseScene([ROOF_NOISE, OPEN_NOISE]));
    expect(p.stats[0]).toMatch(/^Above-ground height: p95 .* · max 40\.0 m · max without noise 3\.0 m$/);
    expect(p.stats[1]).toBe('The p95 and max include returns classed as noise (7, 18), which change 2 cells.');
    expect(p.canopy).toBe('Above ground. Includes returns classed as noise (7, 18). Colours run from 0 to 3.0 m, the maximum without them. Higher cells have the last colour.');
  });

  it('prints both maxima in feet on a foot file', async () => {
    const FT = 1200 / 3937;
    const p = await shown(noiseScene([ROOF_NOISE], { params: { verticalUnitToMetres: FT, horizontalUnitToMetres: FT } }), FT);
    expect(p.stats[0]).toMatch(/max 40\.0 ft · max without noise 3\.0 ft$/);
  });

  it('is the same with low noise, with no noise and with no classes', async () => {
    const none = await shown(noiseScene([]));
    expect(none.stats.join('\n')).not.toMatch(/noise/);
    expect(none.canopy).toBe('Above ground');
    const low = await shown(noiseScene([LOW_NOISE]));
    expect([low.stats, low.canopy]).toEqual([none.stats, none.canopy]);
    const bare = await shown(noiseScene([], { classes: false }));
    expect(bare.stats.join('\n')).not.toMatch(/noise/);
  });

  it('says the maximum without noise is not known when the result lacks that surface', async () => {
    const r = noiseScene([ROOF_NOISE]);
    const p = await shown({ ...r, surface: { ...r.surface, obstructionGrid: null } });
    expect(p.stats[0]).not.toContain('without noise');
    expect(p.stats[1]).toMatch(/may include returns classed as noise \(7, 18\)\. The maximum without them is not known\./);
    expect(p.off()).toBe(true);
  });

  it('is unchanged when noise lands only where there is no above-ground height', async () => {
    const pts: [number, number, number, number][] = [];
    for (let x = 0; x < 80; x++) for (let y = 0; y < 80; y++) if (x < 15 || y < 15) pts.push([x + 0.5, y + 0.5, 100, 2]);
    pts.push([10.5, 10.5, 103, 6], [75.5, 75.5, 140, 18]);
    const p = await shown(analyseContours(pts.map(([x, y, z]) => ({ x, y, z })), {
      cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1, classification: Uint8Array.from(pts, (q) => q[3]),
    }));
    expect(p.stats.join('\n')).not.toMatch(/noise/);
    expect(p.canopy).toBe('Above ground');
  });

  it('says the maximum is the same when noise changes other cells only', async () => {
    const p = await shown(noiseScene([[2.5, 2.5, 101, 18]]));
    expect(p.stats[0]).toMatch(/max 3\.0 m$/);
    expect(p.stats[1]).toMatch(/^Returns classed as noise \(7, 18\) change 1 cell\. The maximum reads the same without them/);
    expect(p.canopy).toBe('Above ground. Includes returns classed as noise (7, 18).');
  });
});

describe('the colour scale of the canopy tile', () => {
  const height = (v: number): string => `${v.toFixed(1)} m`;
  const scaleOf = (r: AnalyseContoursResult) => canopyScale(noiseFreeSurface(r), r.surface!.canopy, height);

  it('is not stretched by a noise return, and the heights keep it', () => {
    const r = noiseScene([ROOF_NOISE, OPEN_NOISE]);
    const before = Array.from(r.surface!.canopy.heightM);
    expect(scaleOf(r).top).toBeCloseTo(3, 5);
    expect(Array.from(r.surface!.canopy.heightM)).toEqual(before);
    expect(r.surface!.canopy.maxHeightM).toBeCloseTo(40, 5);
  });

  it('ends at the maximum when noise does not raise it, or when the maximum without it is not known', () => {
    const plain = noiseScene([]);
    expect(scaleOf(plain)).toEqual({ top: plain.surface!.canopy.maxHeightM, note: '' });
    const r = noiseScene([ROOF_NOISE]);
    const unknown = { ...r, surface: { ...r.surface, obstructionGrid: null } } as AnalyseContoursResult;
    expect(scaleOf(unknown)).toEqual({ top: r.surface!.canopy.maxHeightM, note: '' });
  });

  it('is what the tile draws and its legend states', async () => {
    const drawn: Uint8ClampedArray[] = [];
    const ctx = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: (i: { data: Uint8ClampedArray }) => { drawn.push(i.data); } };
    const spy = vi.spyOn(FakeEl.prototype, 'getContext').mockReturnValue(ctx as never);
    try {
      const tile = async (extra: Parameters<typeof noiseScene>[0]) => {
        drawn.length = 0;
        const legend = (await shown(noiseScene(extra))).root.findByText('3.0 m').length;
        return { legend, pixels: drawn[0]! };
      };
      const [plain, noisy] = [await tile([]), await tile([ROOF_NOISE])];
      const changed = [];
      for (let i = 0; i < plain.pixels.length; i += 4) if ([0, 1, 2, 3].some((k) => plain.pixels[i + k] !== noisy.pixels[i + k])) changed.push(i);
      expect(plain.legend).toBeGreaterThan(0);
      expect(noisy.legend).toBe(plain.legend);
      // The one cell the noise return raised can differ; every other cell keeps its colour.
      expect(changed.length).toBeLessThanOrEqual(1);
      expect(plain.pixels.some((v) => v > 0)).toBe(true);
    } finally { spy.mockRestore(); }
  });
});

describe('Leave out classified noise (7, 18)', () => {
  it('is off by default, and then writes the package with every return', async () => {
    const p = await shown(noiseScene([ROOF_NOISE]));
    expect([p.check.checked, p.off()]).toEqual([false, false]);
    await p.exportDem();
    expect(hoisted.downloads.map((d) => d.name)).toEqual(['site-dem.zip']);
    const readme = textOf(new Uint8Array(await hoisted.downloads[0]!.blob.arrayBuffer()), 'site-README.txt');
    expect(readme).toContain('returns classed as noise (7, 18) read: 1');
  });

  it('writes the DSM and CHM without noise, under its own ZIP name', async () => {
    const p = await shown(noiseScene([ROOF_NOISE]));
    p.check.checked = true;
    await p.exportDem();
    expect(hoisted.downloads.map((d) => d.name)).toEqual(['site-dem-noise-excluded.zip']);
    const readme = textOf(new Uint8Array(await hoisted.downloads[0]!.blob.arrayBuffer()), 'site-README.txt');
    expect(readme).toContain('left out of the DSM and CHM: 1');
  });

  it('turns off with the reason when the next result has no classes', async () => {
    const p = await shown(noiseScene([ROOF_NOISE]));
    p.check.checked = true;
    p.panel.update(noiseScene([ROOF_NOISE], { classes: false }));
    expect([p.check.checked, p.off()]).toEqual([false, true]);
    expect(p.help()).toBe('Not available. The points read have no classes, so noise cannot be told apart.');
    await p.exportDem();
    expect(hoisted.downloads.map((d) => d.name)).toEqual(['site-dem.zip']);
  });

  it('says when a result read no noise', async () => {
    const p = await shown(noiseScene([]));
    expect(p.off()).toBe(false);
    expect(p.help()).toContain('No return read is classed as noise');
  });

  it('is refused when some returns have no class, which the heights count', async () => {
    const part = (extra: Parameters<typeof noiseScene>[0]) => {
      const cls = Uint8Array.from(sceneReturns(extra), (q, i) => (i < 5 ? 255 : q[3]));
      return noiseScene(extra, { params: { classification: cls } });
    };
    const none = await shown(part([]));
    expect([none.off(), none.help()]).toEqual([true, 'Not available. Some points read have no class, so noise among them cannot be told apart.']);
    const p = await shown(part([ROOF_NOISE]));
    expect(p.stats[1]).toContain('5 returns read have no class, and both figures keep them.');
  });

  it('counts what it changes before the download, and says when the classes are not the file’s own', async () => {
    const p = await shown(noiseScene([ROOF_NOISE, LONE_NOISE, LOW_NOISE]));
    expect(p.help()).toContain('Returns left out: 2 of class 7 and 1 of class 18. DSM cells with another height: 1. DSM cells left with no height: 1.');
    const set = (classOrigin?: string) => p.panel.setContourFrame({ classOrigin } as never);
    set('source');
    expect(p.help()).toMatch(/no height: 1\.$/);
    set('derived');
    expect(p.help()).toMatch(/The classes were worked out by OpenLiDARViewer, not read from the file\.$/);
  });

  it('writes no package when another result replaced the one it was asked for', async () => {
    const p = await shown(noiseScene([ROOF_NOISE]));
    p.check.checked = true;
    const running = p.exportDem();
    p.panel.update(noiseScene([OPEN_NOISE]));
    await running;
    expect(hoisted.downloads).toEqual([]);
    expect(p.root.findByText('The terrain result changed before the DEM package was written. Export it again.')).toHaveLength(1);
  });

  it('is refused on a scan where every point is class 0', async () => {
    const all0 = new Uint8Array(sceneReturns([ROOF_NOISE]).length);
    const p = await shown(noiseScene([ROOF_NOISE], { params: { classification: all0 } }));
    expect(p.off()).toBe(true);
    expect(p.help()).toBe('Not available. No point read has a class other than 0 or 1, so noise cannot be told apart.');
  });

  it('stays in the Tab order when refused, names its reason and ignores a press', async () => {
    const a = await shown(noiseScene([ROOF_NOISE], { classes: false }));
    const b = await shown(noiseScene([ROOF_NOISE]));
    expect(a.check.disabled).toBe(false);
    const ids = [a, b].map((p) => p.helpEl() as unknown as { id: string }).map((h) => h.id);
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    expect([a, b].map((p) => p.check.getAttribute('aria-describedby'))).toEqual(ids);
    expect([a, b].map((p) => p.label.className.includes('is-unavailable'))).toEqual([true, false]);
    const stopped = [a, b].map((p) => { const preventDefault = vi.fn(); p.check.fire('click', { preventDefault }); return preventDefault.mock.calls.length; });
    expect(stopped).toEqual([1, 0]);
  });

  it('keeps the choice for a new run of the same scan and drops it for another scan or a clear', async () => {
    let scan = 'scan-a';
    const p = await shown(noiseScene([ROOF_NOISE]), 1, { scan: () => scan });
    p.check.checked = true;
    p.panel.update(noiseScene([OPEN_NOISE]));
    expect(p.check.checked).toBe(true);
    scan = 'scan-b';
    p.panel.update(noiseScene([OPEN_NOISE]));
    expect(p.check.checked).toBe(false);
    p.check.checked = true;
    p.panel.update(null);
    expect(p.check.checked).toBe(false);
    p.panel.update(noiseScene([ROOF_NOISE]));
    expect(p.check.checked).toBe(false);
  });

  it('is stated beside the DEM package in the Export tab, and a change re-renders it', async () => {
    const onStaleChange = vi.fn();
    const p = await shown(noiseScene([ROOF_NOISE]), 1, { onStaleChange });
    expect(p.panel.exportProductStatus('dem')).toEqual({ ready: true, reason: '' });
    onStaleChange.mockClear();
    p.check.checked = true;
    p.check.fire('change');
    expect(onStaleChange).toHaveBeenCalledTimes(1);
    expect(p.panel.exportProductStatus('dem')).toEqual({ ready: true, reason: '', note: 'Leaves out classified noise (7, 18), set in Contour Studio.' });
    expect(p.panel.exportProductStatus('contours')).not.toHaveProperty('note');
  });

  it('sits under a heading that names options, not additions', async () => {
    const p = await shown(noiseScene([]));
    expect(p.label.parent!.children[0]!.ownText).toBe('DEM (ZIP) options');
  });
});
