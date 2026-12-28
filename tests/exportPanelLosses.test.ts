/**
 * The Export panel's information-loss block: the list of the loaded scan, the
 * check, strict mode, ticks that end with their request, and the saved list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exportStatus, FakeEl, installFakeDom, pickFormat, pressExport, setCheckbox, settleTicks, tickShown } from './helpers/exportPanelHarness';
import { buildSpectralLas, spectralGrid } from './helpers/spectralLas';
import { buildLas, readLas } from './helpers/rawLas';
import { decodeFull } from '../src/convert/decodeFull';
import { loadLas } from '../src/io/loadLas';
import { ATTR_INTENSITY_INVALID, PointCloud, type PointCloudOptions } from '../src/model/PointCloud';

const rec = vi.hoisted(() => ({ downloads: [] as { name: string; bytes: Uint8Array }[], failChunk: false }));
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  downloadBytes: (name: string, bytes: Uint8Array) => { rec.downloads.push({ name, bytes }); },
}));
vi.mock('../src/lazyChunks', async (orig) => {
  const real = await orig<typeof import('../src/lazyChunks')>();
  return { ...real, loadExportLosses: () => (rec.failChunk ? Promise.reject(new Error('chunk')) : real.loadExportLosses()) };
});

installFakeDom();
beforeEach(() => { rec.downloads = []; rec.failChunk = false; });

const N = spectralGrid().length;
const las = (): ArrayBuffer => buildSpectralLas(8, spectralGrid()).slice().buffer as ArrayBuffer;
const full = (): Promise<PointCloud> => decodeFull(las(), 's.las');
const display = (): Promise<PointCloud> => loadLas(las(), 'las', 's.las');
const text = (root: FakeEl, cls: string): string => root.findByClass(cls).map((e) => e.textContent).join(' | ');
const REDUCED = 'Allow a reduced copy';
const STRICT = 'Stop on information loss';

/** The panel behind an element from {@link shown}, to draw it again as the host does after a change. */
const panels = new WeakMap<FakeEl, { refresh(): void }>();
const small = (o: Partial<PointCloudOptions> = {}): PointCloud =>
  new PointCloud({ positions: Float32Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2), origin: [0, 0, 0], sourceFormat: 'las', name: 's.las', ...o });
const tickOf = (root: FakeEl, label: string): FakeEl => root.findByClass('olv-export-fullres-label').find((l) => l.textContent.includes(label))!.children[0];

async function shown(cloud: PointCloud, extra: Record<string, unknown> = {}): Promise<FakeEl> {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const panel = new ExportPanel({
    getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null), getActiveScanId: () => 'a', ...extra,
  });
  panel.setVisible(true);
  const root = panel.element as unknown as FakeEl;
  await vi.waitFor(() => expect(root.findByClass('olv-loss')).toHaveLength(1));
  panels.set(root, panel);
  return root;
}
async function check(root: FakeEl): Promise<void> {
  const before = exportStatus(root).textContent;
  root.findByClass('olv-loss-check')[0].fire('click');
  await vi.waitFor(() => {
    expect(exportStatus(root).textContent).not.toBe(before);
    expect(root.findByClass('olv-export-btn')[0].textContent).toBe('Export');
  }, { timeout: 5000 });
}

describe('the Export panel list', () => {
  it('names what the loaded scan would lose in each format', async () => {
    const root = await shown(await full());
    pickFormat(root, 'LAS 1.2');
    expect(text(root, 'olv-loss-row')).toContain(`Near-infrared not written · ${N} points`);
    pickFormat(root, 'ASC');
    for (const label of ['Colour not written', 'Classes not written', 'Return numbers not written']) expect(text(root, 'olv-loss-row')).toContain(label);
    pickFormat(root, 'XYZ');
    expect(text(root, 'olv-loss-row')).toContain('Intensity not written');
  });

  it('exports as before when the block cannot be loaded, and tries it again', async () => {
    rec.failChunk = true;
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = await full();
    const panel = new ExportPanel({ getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null) });
    panel.setVisible(true);
    await settleTicks();
    const root = panel.element as unknown as FakeEl;
    expect(root.findByClass('olv-loss')).toHaveLength(0);
    pickFormat(root, 'LAS 1.2');
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
    rec.failChunk = false;
    panel.setVisible(true);
    await vi.waitFor(() => expect(root.findByClass('olv-loss')).toHaveLength(1));
  });

  it('writes the same LAS bytes with and without the block, the write time apart', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
    try {
      const cloud = await full();
      const reducedExport = async (el: FakeEl): Promise<void> => {
        pickFormat(el, 'LAS 1.2');
        setCheckbox(el, REDUCED, true);
        await pressExport(el);
      };
      await reducedExport(await shown(cloud));
      rec.failChunk = true;
      const { ExportPanel } = await import('../src/ui/ExportPanel');
      const plain = new ExportPanel({ getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null), getActiveScanId: () => 'a' });
      await reducedExport(plain.element as unknown as FakeEl);
      expect(rec.downloads).toHaveLength(2);
      expect(rec.downloads[0].bytes).toEqual(rec.downloads[1].bytes);
    } finally { vi.useRealTimers(); }
  });
});

describe('the check of an export', () => {
  it('reads the source, lists exact counts and writes nothing', async () => {
    const source = await full();
    const root = await shown(await display(), { hasFullSource: () => true, getFullCloud: () => Promise.resolve(source) });
    pickFormat(root, 'LAS 1.2');
    await check(root);
    expect(rec.downloads).toEqual([]);
    expect(exportStatus(root).textContent).toMatch(/^Checked\. .*Nothing was written\.$/);
    expect(text(root, 'olv-loss-basis')).toBe(`Counted in every point read (${N} points).`);
  });

  it('shows no list of a request that changed while it ran', async () => {
    const source = await full();
    let release!: (c: PointCloud) => void;
    const root = await shown(await display(), { hasFullSource: () => true, getFullCloud: () => new Promise((r) => { release = r; }) });
    pickFormat(root, 'LAS 1.2');
    const before = exportStatus(root).textContent;
    root.findByClass('olv-loss-check')[0].fire('click');
    await settleTicks();
    expect(root.findByClass('olv-loss-check')[0].attrs['aria-disabled']).toBe('true');
    pickFormat(root, 'XYZ');
    release(source);
    await vi.waitFor(() => expect(exportStatus(root).textContent).not.toBe(before), { timeout: 5000 });
    await vi.waitFor(() => expect(exportStatus(root).textContent).toContain('Check again'));
    expect(text(root, 'olv-loss-basis')).not.toContain('Counted in every point');
  });

  it('writes nothing and keeps no list when another scan is opened meanwhile', async () => {
    let id = 'a';
    const source = await full();
    const root = await shown(await display(), { hasFullSource: () => true, getActiveScanId: () => id, getFullCloud: () => { id = 'b'; return Promise.resolve(source); } });
    await check(root);
    expect(rec.downloads).toEqual([]);
    expect(exportStatus(root).textContent).not.toMatch(/^Checked/);
    expect(text(root, 'olv-loss-basis')).not.toContain('Counted in every point');
  });
});

describe('the list held against the written file', () => {
  it('withholds an export that loses more than the check listed, and shows the new list', async () => {
    const good = await full();
    // The second read of the same scan brings a field the first did not report.
    const more = await full();
    Object.assign(more, { metadata: { ...more.metadata, spectral: { ...more.metadata!.spectral, waveform: true } } });
    let reads = 0;
    const root = await shown(await display(), { hasFullSource: () => true, isReduced: () => true, getFullCloud: () => Promise.resolve(reads++ === 0 ? good : more) });
    pickFormat(root, 'LAS 1.2');
    setCheckbox(root, 'Convert at full resolution', true);
    await check(root);
    expect(text(root, 'olv-loss-row')).not.toContain('Waveform');
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads).toEqual([]);
    expect(exportStatus(root).textContent).toContain('More is lost than the list showed: Waveform packet references not written (not listed before');
    expect(text(root, 'olv-loss-row')).toContain('Waveform packet references not written');
  });

  it('writes a stream whose loaded points grew after the list was drawn', async () => {
    const cloud = await full();
    const root = await shown(cloud, {
      summaryInfo: () => ({ pointCount: 10, hasRgb: true, hasGpsTime: true, crsName: null, hasWkt: false, classProvenance: 'source', spectral: cloud.metadata!.spectral }),
    });
    pickFormat(root, 'LAS 1.2');
    expect(text(root, 'olv-loss-row')).toContain('Near-infrared not written · count not known');
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
  });
});

describe('strict mode, ticks and the saved list in the Export panel', () => {
  it('withholds an allowed loss while strict mode is on and writes it once it is off', async () => {
    const root = await shown(await full());
    pickFormat(root, 'LAS 1.2');
    setCheckbox(root, STRICT, true);
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads).toEqual([]);
    expect(exportStatus(root).textContent).toContain('Near-infrared not written');
    setCheckbox(root, STRICT, false);
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads.map((d) => d.name)).toEqual([expect.stringMatching(/\.las$/)]);
  });

  it('clears a tick when the target CRS, the options or strict mode change', async () => {
    const root = await shown(await full());
    pickFormat(root, 'LAS 1.2');
    const box = (): FakeEl => root.findByClass('olv-export-fullres-label').find((l) => l.textContent.includes(REDUCED))!.children[0];
    for (const change of [
      () => setCheckbox(root, STRICT, true),
      () => pickFormat(root, 'Assign EPSG'),
      () => pickFormat(root, 'Keep'),
    ]) {
      setCheckbox(root, REDUCED, true);
      expect(box().checked).toBe(true);
      change();
      expect(box().checked).toBe(false);
      expect(text(root, 'olv-loss-status')).toContain('unticked');
    }
  });

  it('saves the list beside a written export, and for one that was withheld', async () => {
    const root = await shown(await full());
    pickFormat(root, 'LAS 1.2');
    setCheckbox(root, 'Save conversion-losses.json', true);
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads.map((d) => d.name)).toEqual([expect.stringMatching(/\.las$/), 'conversion-losses.json']);
    expect(exportStatus(root).textContent).toContain('conversion-losses.json saved');
    expect(text(root, 'olv-export-notes')).toContain('Near-infrared not written');
    setCheckbox(root, STRICT, true);
    await pressExport(root);
    expect(rec.downloads).toHaveLength(3);
    const last = JSON.parse(new TextDecoder().decode(rec.downloads[2].bytes)) as { files: { outcome: string; stopOnLoss: boolean }[] };
    expect(last.files[0]).toMatchObject({ outcome: 'withheld', stopOnLoss: true });
  });
});

describe('losses that depend on the values of a loaded scan', () => {
  const valued = (): PointCloud => small({
    classification: Uint8Array.of(64, 2, 2), returnNumber: Uint8Array.of(6, 0, 1), returnCount: Uint8Array.of(7, 1, 1),
    scanAngle: Float32Array.of(120, 0.5, 0), scannerChannel: Uint8Array.of(1, 0, 0), classificationFlags: Uint8Array.of(8, 0, 0),
  });

  it('are named as open before a check, never left out', async () => {
    const root = await shown(valued());
    pickFormat(root, 'LAS 1.2');
    expect(text(root, 'olv-loss-file-head')).not.toContain('no change found');
    for (const label of [
      'Return number 0 written as 1', 'Return numbers above 5 written as 5', 'Scan angle clipped to 90 degrees', 'Scan angle rounded to whole degrees',
      'Scanner channel not written', 'Overlap flag not written', 'Class numbers that mean something else in the output', 'Coordinates rounded to the output step',
    ]) expect(text(root, 'olv-loss-open')).toContain(label);
    // The panel has counted these for its own preview.
    await vi.waitFor(() => expect(text(root, 'olv-loss-row')).toContain('Classes above 31 written as another class · 1 point'));
    expect(text(root, 'olv-loss-basis')).toContain('From the facts of the loaded scan (3 points).');
  });

  it('say nothing of a coordinate system the scan does not have', async () => {
    const root = await shown(small(), { getResolvedSourceCrs: () => ({ source: 'unknown', name: 'Unknown', linearUnit: 'unknown', linearUnitToMetres: 1 }) });
    pickFormat(root, 'LAS 1.2');
    expect(text(root, 'olv-loss-open')).toBe('Known after a check: Coordinates rounded to the output step.');
  });

  it('writes a scan whose coordinate system is a name and a unit on the first request, with its loss open in the list', async () => {
    const crs = { source: 'geotiff', name: 'NY Local Grid ftUS', linearUnit: 'us-survey-foot', linearUnitToMetres: 0.3048006096012192, isGeographic: false };
    const root = await shown(small({ metadata: { crs } as never }), { getResolvedSourceCrs: () => ({ ...crs, kind: 'projected' }) });
    pickFormat(root, 'LAS 1.2');
    expect(text(root, 'olv-loss-open')).toContain('Coordinate system or height unit not stated as the source states it');
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
    expect(text(root, 'olv-export-notes')).toContain('Coordinate system not recorded');
  });

  it('lists moved coordinates only when the target code is not the code of the scan', async () => {
    const crs = { source: 'geotiff', name: 'Site calibrated UTM12 v7 (EPSG:32612)', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };
    const root = await shown(small({ metadata: { crs } as never }), { getResolvedSourceCrs: () => ({ ...crs, kind: 'projected' }) });
    (panels.get(root) as unknown as { setCrsKnown(known: boolean): void }).setCrsKnown(true);
    pickFormat(root, 'LAS 1.2');
    root.findByClass('olv-bc-pill').find((p) => p.textContent === 'Reproject')!.fire('click');
    expect(text(root, 'olv-loss-open')).toContain('Coordinates computed in the target CRS');
    const target = (code: string): void => {
      const input = root.findByClass('olv-bc-input').at(-1)!;
      input.value = code;
      input.fire('input');
    };
    target('32613');
    expect(text(root, 'olv-loss-row')).toContain('Coordinates computed in the target CRS · 3 points');
    target('32612');
    expect(text(root, 'olv-loss')).not.toContain('Coordinates computed in the target CRS');
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
    expect(text(root, 'olv-export-notes')).toContain('Name the source gives its coordinate system not written');
  });

  it('lists what a source code typed over the code of the scan changes, and writes the file on the first request', async () => {
    const crs = { source: 'las-vlr', kind: 'projected', name: 'WGS 84 / UTM zone 12N (EPSG:32612)', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1 };
    const root = await shown(small({ origin: [500000, 4000000, 0] }), { getResolvedSourceCrs: () => crs });
    pickFormat(root, 'LAS 1.2');
    pickFormat(root, 'Reproject');
    const type = (label: string, code: string): void => {
      const input = root.findByClass('olv-bc-field').find((f) => f.textContent.startsWith(label))!.findByClass('olv-bc-input')[0];
      input.value = code;
      input.fire('input');
    };
    type('Target EPSG', '32612');
    expect(text(root, 'olv-loss')).not.toContain('Coordinates computed in the target CRS');
    type('Override source EPSG', '32611');
    expect(text(root, 'olv-loss-row')).toContain('Coordinates computed in the target CRS · 3 points');
    expect(text(root, 'olv-loss-row')).toContain('Source coordinate system replaced by the EPSG code given · whole file');
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
    type('Override source EPSG', '32612');
    expect(text(root, 'olv-loss')).not.toContain('Coordinates computed in the target CRS');
    expect(text(root, 'olv-loss')).not.toContain('Source coordinate system replaced');
  });

  it('lists a source code typed in the place of a base code or a named system, and none for a scan that states neither', async () => {
    const grid = { source: 'las-vlr', kind: 'projected', linearUnit: 'metre', linearUnitToMetres: 1, verticalLinearUnit: 'metre', verticalUnitToMetres: 1 };
    for (const [crs, listed] of [
      [{ ...grid, name: 'EPSG:4269', epsg: 4269 }, true], [{ ...grid, name: 'County grid' }, true], [{ ...grid, name: 'Unknown CRS' }, false],
    ] as const) {
      const root = await shown(small({ origin: [500000, 4000000, 0] }), { getResolvedSourceCrs: () => crs });
      pickFormat(root, 'LAS 1.2');
      pickFormat(root, 'Reproject');
      const field = (label: string): FakeEl => root.findByClass('olv-bc-field').find((f) => f.textContent.includes(label))!.findByClass('olv-bc-input')[0];
      const type = (label: string, code: string): void => { const input = field(label); input.value = code; input.fire('input'); };
      type('Target EPSG', '4326');
      const REPLACED = 'Source coordinate system replaced by the EPSG code given · whole file';
      expect(text(root, 'olv-loss-row'), crs.name).not.toContain(REPLACED);
      type('ource EPSG', '32612');
      expect(text(root, 'olv-loss-row').includes(REPLACED), crs.name).toBe(listed);
      await pressExport(root);
      expect(rec.downloads.length, exportStatus(root).textContent).toBeGreaterThan(0);
      expect(text(root, 'olv-loss-row').includes('Source coordinate system replaced'), `${crs.name} after the export`).toBe(listed);
    }
  });

  it('shows no reduced copy row and no loss for a scan that holds its 16-bit RGB and measured intensity', async () => {
    const held = small({
      sourceFormat: 'ply', colors: new Uint8Array(9).fill(9), rgb16: new Uint16Array(9).fill(4000), intensity: Uint16Array.of(1, 2, 3), sourceIntensity: Float64Array.of(0.5, 1.5, 2.5),
      metadata: { crs: { source: 'epsg', name: 'EPSG:32612', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }, spectral: { rgb: 'full', intensity: { rounded: 3, clamped: 0, scale: 1 } } },
    });
    const root = await shown(held);
    pickFormat(root, 'LAS 1.4');
    const row = root.findByClass('olv-export-fullres').find((r) => r.textContent.includes(REDUCED))!;
    expect(row.classList.contains('olv-hidden')).toBe(true);
    expect(text(root, 'olv-loss-row')).toBe('Translated Measured intensity kept in an extra bytes field · 3 points Can be undone from the written file.');
  });

  it('lists surface normals with their count', async () => {
    const root = await shown(small({ normals: new Float32Array(9) }));
    pickFormat(root, 'LAS 1.2');
    expect(text(root, 'olv-loss-row')).toContain('Surface normals not written · 3 points');
  });

  it('names the class flags a loaded cloud holds in the XYZ and ASC lists', async () => {
    const root = await shown(small({ classification: Uint8Array.of(2, 2, 2), classificationFlags: Uint8Array.of(4, 0, 0) }));
    for (const format of ['XYZ', 'ASC']) {
      pickFormat(root, format);
      expect(text(root, 'olv-loss-row'), format).toContain('Classes not written · 3 points');
      expect(text(root, 'olv-loss-row'), format).toContain('Class flags not written · 3 points');
    }
  });

  it('shows the box of every loss a check found, and a tick then writes the file', async () => {
    const root = await shown(valued());
    pickFormat(root, 'LAS 1.2');
    const boxes = ['Allow classes above 31 to wrap', 'Allow returns above 5 to be clamped', 'Allow scan angles to clip', 'Allow the overlap flag to be dropped'];
    await check(root);
    expect(text(root, 'olv-loss-row')).toContain('Refused unless its box is ticked');
    for (const label of boxes) tickShown(root, label);
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
    expect(readLas(rec.downloads[0].bytes).cls).toEqual([0, 2, 2]);
  });

  it('shows the reduced copy box when only the check found what it allows', async () => {
    const marked = small({ sourceFormat: 'e57', intensity: Uint16Array.of(5, 6, 7), attributeInvalid: Uint8Array.of(ATTR_INTENSITY_INVALID, 0, 0) });
    const root = await shown(small({ sourceFormat: 'e57', intensity: Uint16Array.of(5, 6, 7) }), { hasFullSource: () => true, isReduced: () => true, getFullCloud: () => Promise.resolve(marked) });
    pickFormat(root, 'LAS 1.2');
    setCheckbox(root, 'Convert at full resolution', true);
    await check(root);
    expect(text(root, 'olv-loss-row')).toContain('Missing intensity written as 0 with no marker · 1 point Refused unless its box is ticked');
    tickShown(root, REDUCED);
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
  });
});

describe('a list and a tick end with what they were given for', () => {
  const WRAP = 'Allow classes above 31 to wrap';
  const CLAMP = 'Allow returns above 5 to be clamped';

  it('when the class codes change after a tick, with hand edits there before it', async () => {
    const c = small({ classification: Uint8Array.of(40, 2, 2) });
    const root = await shown(c, { hasClassEdits: () => true });
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    tickShown(root, WRAP);
    c.classification!.set([50, 60], 1);
    await pressExport(root);
    expect(rec.downloads).toEqual([]);
    expect(tickOf(root, WRAP).checked).toBe(false);
    expect(exportStatus(root).textContent).toContain('In 3 points');
  });

  it('when a class edit changes no wrapped code', async () => {
    let revision = 1;
    const c = small({ classification: Uint8Array.of(2, 2, 2), returnNumber: Uint8Array.of(6, 1, 1), returnCount: Uint8Array.of(7, 1, 1) });
    const root = await shown(c, { hasClassEdits: () => true, classRevision: () => revision });
    pickFormat(root, 'LAS 1.2');
    await check(root);
    tickShown(root, CLAMP);
    c.classification![0] = 10;
    revision = 2;
    panels.get(root)!.refresh();
    expect(tickOf(root, CLAMP).checked).toBe(false);
    expect(text(root, 'olv-loss-status')).toContain('unticked');
    expect(text(root, 'olv-loss-basis')).not.toContain('Counted in every point');
  });

  it('when the source coordinate system changes', async () => {
    let crs: unknown = { source: 'wkt', name: 'Local grid', wkt: 'LOCAL_CS["x"]', linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };
    const root = await shown(small({ returnNumber: Uint8Array.of(6, 1, 1), returnCount: Uint8Array.of(7, 1, 1) }), { getResolvedSourceCrs: () => crs });
    pickFormat(root, 'LAS 1.2');
    await check(root);
    expect(text(root, 'olv-loss-row')).toContain('Coordinate system not recorded · whole file');
    tickShown(root, CLAMP);
    crs = null;
    panels.get(root)!.refresh();
    expect(text(root, 'olv-loss-row')).not.toContain('Coordinate system not recorded');
    expect(text(root, 'olv-loss-basis')).not.toContain('Counted in every point');
    expect(tickOf(root, CLAMP).checked).toBe(false);
  });

  const stream = () => {
    const state = { n: 3 };
    const cloud = (): PointCloud => small({
      positions: new Float32Array(state.n * 3).fill(0.0004), intensity: new Uint16Array(state.n).fill(5),
      returnNumber: new Uint8Array(state.n).fill(6), returnCount: new Uint8Array(state.n).fill(7),
    });
    return { state, extra: { getCloud: cloud, summaryInfo: () => ({ pointCount: state.n, hasRgb: false, hasGpsTime: false, crsName: null, hasWkt: false, classProvenance: 'none' }) } };
  };

  it('when a stream loads more points: the check is not held against them', async () => {
    const { state, extra } = stream();
    const root = await shown(small(), extra);
    pickFormat(root, 'XYZ');
    expect(text(root, 'olv-loss-open')).toContain('Intensity not written');
    await check(root);
    expect(text(root, 'olv-loss-row')).toContain('Intensity not written · 3 points');
    state.n = 6;
    panels.get(root)!.refresh();
    expect(text(root, 'olv-loss-basis')).not.toContain('Counted in every point');
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
  });

  it('clears a tick given for a check when a stream loads more points, and keeps one given for an open count', async () => {
    const { state, extra } = stream();
    const root = await shown(small(), extra);
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    tickShown(root, CLAMP);
    state.n = 6;
    panels.get(root)!.refresh();
    expect(tickOf(root, CLAMP).checked).toBe(true);
    await check(root);
    tickShown(root, CLAMP);
    state.n = 9;
    panels.get(root)!.refresh();
    expect(tickOf(root, CLAMP).checked).toBe(false);
  });
});

describe('a loss the first list did not name', () => {
  it('withholds the export without a check, shows it, and writes on the second request', async () => {
    const more = await full();
    Object.assign(more, { metadata: { ...more.metadata, spectral: { ...more.metadata!.spectral, waveform: true } } });
    const root = await shown(await display(), { hasFullSource: () => true, isReduced: () => true, getFullCloud: () => Promise.resolve(more) });
    pickFormat(root, 'LAS 1.2');
    setCheckbox(root, 'Convert at full resolution', true);
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads).toEqual([]);
    expect(exportStatus(root).textContent).toContain('Waveform packet references not written (not listed before');
    expect(text(root, 'olv-loss-row')).toContain('Waveform packet references not written');
    setCheckbox(root, REDUCED, true);
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
  });
});

describe('after a second read of the source that gave nothing', () => {
  /** The panel of a display copy whose second reads give the clouds of `reads`, in turn. */
  const panelReading = async (display_: PointCloud, ...reads: (PointCloud | null)[]): Promise<FakeEl> => {
    const root = await shown(display_, { hasFullSource: () => true, getFullCloud: () => Promise.resolve(reads.shift() ?? null) });
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    expect(exportStatus(root).textContent).toContain('was not read again');
    return root;
  };

  it('lists the reduced copy, and a tick that allows it stays and writes it', async () => {
    const root = await panelReading(await display());
    expect(text(root, 'olv-loss-row')).toContain('Near-infrared not written');
    tickShown(root, REDUCED);
    expect(tickOf(root, REDUCED).checked).toBe(true);
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
  });

  it('clears the tick once for the list of a check, and keeps the one given after it', async () => {
    const root = await panelReading(await display());
    tickShown(root, REDUCED);
    await check(root);
    expect(text(root, 'olv-loss-basis')).toContain('Counted in every point read');
    expect(tickOf(root, REDUCED).checked).toBe(false);
    tickShown(root, REDUCED);
    expect(tickOf(root, REDUCED).checked).toBe(true);
    expect(text(root, 'olv-loss-basis')).toContain('Counted in every point read');
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
  });

  it('writes on the first request that reads the source, with what that read can bring named as open', async () => {
    const bytes = (): ArrayBuffer => buildLas({ version: '1.4', pdrf: 6, points: [{ cls: 2, angle: 10.4 }, { cls: 2 }] }).slice().buffer as ArrayBuffer;
    const root = await panelReading(await loadLas(bytes(), 'las', 's.las'), null, await decodeFull(bytes(), 's.las'));
    await pressExport(root);
    expect(rec.downloads, exportStatus(root).textContent).toHaveLength(1);
    expect(text(root, 'olv-export-notes')).toContain('Scan angle rounded to whole degrees · 1 point');
  });
});
