/**
 * inspectCardEase.test.ts: the Inspect card and hint bar.
 *
 *   - A click that misses the cloud keeps the point being read; only the hint changes.
 *   - Move view hands the pointer back to the camera without leaving Inspect,
 *     and its pressed state follows the viewer.
 *   - The card shows the height once (World), hides a UTM group that repeats a
 *     UTM source, says "derived" when the zone differs, and folds Local away.
 *   - The title names the layer; Ctrl or Cmd+C copies the point while a pick is
 *     held, unless a field has focus or text is selected.
 *   - The copied text carries the CRS, axis names, units and the datum-aware
 *     height label the card shows.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { InspectTool } from '../src/render/InspectTool';
import { makePointInfo, pointInfoCopyText, type PointInfo } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
});

function utm(epsg: number, name: string): ResolvedCrs {
  return { kind: 'projected', name, epsg, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false };
}

function info(local: [number, number, number], origin: [number, number, number] = [0, 0, 0]): PointInfo {
  return makePointInfo({ layer: 'survey.laz', index: 1, local, origin, distance: 0, intensity: null, classification: null, rgb: null });
}

function tool(cb: Partial<ConstructorParameters<typeof InspectTool>[2]> = {}): InspectTool {
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  return new InspectTool(camera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn(), ...cb });
}

const hintText = (t: InspectTool) => (t.hint as unknown as FakeEl).querySelector('.olv-measure-hint-text')!.textContent;
const cardOf = (t: InspectTool) => t.card as unknown as FakeEl;
const headings = (t: InspectTool) => cardOf(t).querySelectorAll('.olv-inspect-group').map((g) => g.textContent);
const labels = (t: InspectTool) => cardOf(t).querySelectorAll('.olv-inspect-row').map((r) => r.querySelector('.olv-inspect-row-label')?.textContent ?? '');

describe('a missed click', () => {
  it('keeps the card and the pick, and says how to carry on', () => {
    const t = tool();
    t.setActive(true);
    t.showPoint(info([1, 2, 3]), new THREE.Vector3(0, 0, -5));
    t.showPoint(null, null);
    expect(cardOf(t).classList.contains('olv-hidden')).toBe(false);
    expect(t.selectionForExport()).not.toBeNull();
    expect(hintText(t)).toBe('No point there. Click on the point cloud, or Esc to finish.');
  });
});

describe('Move view', () => {
  it('asks the viewer to pause and shows the pressed state it is given back', () => {
    const onMoveView = vi.fn();
    const t = tool({ onMoveView });
    t.setActive(true);
    const btn = (t.hint as unknown as FakeEl).querySelectorAll('.olv-inspect-move')[0];
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.click();
    expect(onMoveView).toHaveBeenCalledWith(true);
    t.setMoveView(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(hintText(t)).toMatch(/^Moving the view\./);
    btn.click();
    expect(onMoveView).toHaveBeenLastCalledWith(false);
    t.setMoveView(false);
    expect(hintText(t)).toBe('Click a point to read it · hold Space to orbit · Esc to finish');
  });

  it('starts with a hint that names orbiting and finishing', () => {
    const t = tool();
    t.setActive(true);
    expect(hintText(t)).toBe('Click a point to read it · hold Space to orbit · Esc to finish');
  });
});

describe('a shorter card', () => {
  it('shows the height once, in the World group', () => {
    const t = tool();
    const crs = utm(32613, 'WGS 84 / UTM zone 13N');
    t.setCoordinateContext({ crs });
    (t as unknown as { _fillCard(i: PointInfo): void })._fillCard(info([500000, 4400000, 1601.2]));
    expect(labels(t).filter((l) => l === 'Height (datum unknown)')).toHaveLength(1);
  });

  it('hides a UTM group that repeats a UTM source in the same zone', () => {
    const t = tool();
    t.setCoordinateContext({ crs: utm(32613, 'WGS 84 / UTM zone 13N') });
    (t as unknown as { _fillCard(i: PointInfo): void })._fillCard(info([500000, 4400000, 1601.2]));
    expect(headings(t).some((h) => h.startsWith('UTM'))).toBe(false);
    expect(headings(t)).toContain('Geographic (WGS 84)');
  });

  it('names a derived zone that differs from the source zone', () => {
    const t = tool();
    // Easting 830000 in zone 13N lies east of the zone edge, in zone 14N.
    t.setCoordinateContext({ crs: utm(32613, 'WGS 84 / UTM zone 13N') });
    (t as unknown as { _fillCard(i: PointInfo): void })._fillCard(info([830000, 4400000, 1601.2]));
    expect(headings(t)).toContain('UTM (zone 14N, derived; source is 13N)');
  });

  it('keeps the UTM group for a geographic source', () => {
    const t = tool();
    t.setCoordinateContext({ crs: { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } });
    (t as unknown as { _fillCard(i: PointInfo): void })._fillCard(makePointInfo({
      layer: 'g.laz', index: 1, local: [-105.2, 40.1, 1600], origin: [0, 0, 0], distance: 0,
      geographicHorizontal: true, intensity: null, classification: null, rgb: null,
    }));
    expect(headings(t).some((h) => h.startsWith('UTM (zone 13N'))).toBe(true);
  });

  it('folds the Local group into a closed disclosure', () => {
    const t = tool();
    t.setCoordinateContext({ origin: [500000, 4400000, 0], crs: utm(32613, 'WGS 84 / UTM zone 13N') });
    (t as unknown as { _fillCard(i: PointInfo): void })._fillCard(info([10, 20, 30], [500000, 4400000, 0]));
    const local = cardOf(t).querySelectorAll('details.olv-inspect-local')[0];
    expect(local).toBeTruthy();
    expect(local.open).toBe(false);
    expect(local.querySelectorAll('summary')[0].textContent).toBe('Render-local coordinates');
    expect(headings(t)).not.toContain('Local');
  });
});

describe('the card title and keyboard copy', () => {
  it('names the layer in the title, with the full name in a tooltip', () => {
    const t = tool();
    t.setActive(true);
    t.showPoint(info([1, 2, 3]), new THREE.Vector3(0, 0, -5));
    const title = cardOf(t).querySelectorAll('.olv-inspect-card-title')[0];
    expect(title.textContent).toBe('Point · survey.laz');
    expect(title.title).toBe('survey.laz');
    expect(cardOf(t).querySelectorAll('.olv-inspect-copy')[0].title).toBe('Copy point data (Ctrl+C or ⌘C)');
  });

  const key = (over: Record<string, unknown> = {}): KeyboardEvent => {
    const e = { key: 'c', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, target: null, defaultPrevented: false, ...over };
    return Object.assign(e, { preventDefault: () => { e.defaultPrevented = true; } }) as unknown as KeyboardEvent;
  };

  it('copies on Ctrl+C or Cmd+C while a point is held', () => {
    const t = tool();
    const copy = vi.spyOn(t as unknown as { _copy(): Promise<void> }, '_copy').mockResolvedValue();
    t.setActive(true);
    expect(t.copyKey(key())).toBe(false); // nothing picked yet
    t.showPoint(info([1, 2, 3]), new THREE.Vector3(0, 0, -5));
    const e = key({ key: 'C', ctrlKey: false, metaKey: true });
    expect(t.copyKey(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it('leaves a field, a text selection and other chords to the browser', () => {
    const t = tool();
    const copy = vi.spyOn(t as unknown as { _copy(): Promise<void> }, '_copy').mockResolvedValue();
    t.setActive(true);
    t.showPoint(info([1, 2, 3]), new THREE.Vector3(0, 0, -5));
    expect(t.copyKey(key({ target: { tagName: 'INPUT' } }))).toBe(false);
    expect(t.copyKey(key({ shiftKey: true }))).toBe(false);
    expect(t.copyKey(key({ ctrlKey: false }))).toBe(false);
    const g = globalThis as unknown as { getSelection?: () => { toString(): string } };
    g.getSelection = () => ({ toString: () => 'picked text' });
    try {
      expect(t.copyKey(key())).toBe(false);
    } finally {
      delete g.getSelection;
    }
    expect(copy).not.toHaveBeenCalled();
  });
});

describe('the copied text', () => {
  it('states the CRS, axis names, units and the height label', () => {
    const p = info([482301.123, 4421876.456, 1601.2]);
    const text = pointInfoCopyText(p, undefined, { crs: utm(26913, 'NAD83 / UTM zone 13N') });
    const lines = text.split('\n');
    expect(lines).toContain('CRS: NAD83 / UTM zone 13N (EPSG:26913)');
    expect(lines).toContain('Easting: 482301.123 m');
    expect(lines).toContain('Northing: 4421876.456 m');
    expect(lines).toContain('Height (datum unknown): 1601.2 m');
    expect(lines.some((l) => /^[XYZ]: /.test(l))).toBe(false);
  });

  it('states the EPSG code once when the CRS name already carries it', () => {
    const text = pointInfoCopyText(info([1, 2, 3]), undefined, { crs: utm(26913, 'NAD83 / UTM zone 13N (EPSG:26913)') });
    expect(text.split('\n')).toContain('CRS: NAD83 / UTM zone 13N (EPSG:26913)');
  });

  it('keeps X, Y, Z and no CRS line for a local frame', () => {
    const text = pointInfoCopyText(info([1, 2, 3]), undefined, { crs: undefined });
    expect(text).not.toMatch(/^CRS:/m);
    expect(text).toMatch(/^X: 1$/m);
    expect(text).toMatch(/^Z: 3$/m);
  });

  it('never adds a metre suffix to degrees', () => {
    const geo: ResolvedCrs = { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false };
    const p = makePointInfo({ layer: 'g.laz', index: 1, local: [-105.25, 40.5, 1600], origin: [0, 0, 0], distance: 0, geographicHorizontal: true, intensity: null, classification: null, rgb: null });
    const text = pointInfoCopyText(p, undefined, { crs: geo });
    expect(text).toMatch(/^Longitude: -105\.25°$/m);
    expect(text).toMatch(/^Latitude: 40\.5°$/m);
  });

  it('the Copy button sends the framed text', async () => {
    const t = tool();
    t.setCoordinateContext({ crs: utm(32613, 'WGS 84 / UTM zone 13N') });
    t.setActive(true);
    t.showPoint(info([500000, 4400000, 10]), new THREE.Vector3(0, 0, -5));
    const writes: string[] = [];
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (s: string) => { writes.push(s); } } }, configurable: true });
    (globalThis as unknown as { window: unknown }).window = { setTimeout, clearTimeout };
    try {
      await (t as unknown as { _copy(): Promise<void> })._copy();
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
    }
    expect(writes[0]).toMatch(/^CRS: WGS 84 \/ UTM zone 13N \(EPSG:32613\)$/m);
    expect(writes[0]).toMatch(/^Easting: 500000 m$/m);
  });
});
