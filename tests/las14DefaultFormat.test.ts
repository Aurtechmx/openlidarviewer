/**
 * las14DefaultFormat.test.ts
 *
 * LAS 1.4 stores the CRS as WKT, and a code with no WKT1 definition (EPSG:6201,
 * NAD27 / Michigan Central) cannot be written that way. The Export panel and
 * the batch converter ask the writer's own CRS plan before Export: LAS 1.4 is
 * disabled with the reason, LAS 1.2 is selected, and the default export
 * succeeds. A pill the user chose is never undone. State Plane and national
 * grid codes keep LAS 1.4. Node environment via a recording DOM stub.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { FakeEl as BaseFakeEl } from './helpers/exportPanelPillDomFake';
import { parseLasHeader } from '../src/io/lasHeader';
import { PointCloud } from '../src/model/PointCloud';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { las14Availability, las14OutputEpsg } from '../src/convert/las14Availability';
import { wktForEpsg } from '../src/io/epsgWkt';
import { convertCloud } from '../src/convert/convertCloud';

const rec = vi.hoisted(() => ({
  downloads: [] as Array<{ name: string; bytes: Uint8Array }>,
  decode: null as null | ((name: string) => unknown),
  results: [] as Array<Array<{ file: { filename: string; bytes: Uint8Array } | null; report: { ok: boolean; log: Array<{ message: string }> } }>>,
}));
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  downloadBytes: (name: string, bytes: Uint8Array) => rec.downloads.push({ name, bytes }),
}));
vi.mock('../src/convert/decodeFull', () => ({
  decodeFull: async (_buf: ArrayBuffer, name: string) => rec.decode!(name),
}));
vi.mock('../src/convert/convertRunner', async (orig) => {
  const real = await orig<typeof import('../src/convert/convertRunner')>();
  return {
    ...real,
    runBatch: async (...args: Parameters<typeof real.runBatch>) => {
      const results = await real.runBatch(...args);
      rec.results.push(results as never);
      return results;
    },
  };
});

class FakeEl extends BaseFakeEl {
  private readonly _listeners: Record<string, (() => void)[]> = {};
  override addEventListener(type: string, handler: () => void): void {
    (this._listeners[type] ??= []).push(handler);
  }
  fire(type: string): void {
    for (const h of this._listeners[type] ?? []) h();
  }
  click(): void {
    this.fire('click');
  }
  /** Type into an input the way the browser does. */
  enter(text: string): void {
    this.value = text;
    this.fire('input');
  }
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

beforeEach(() => {
  rec.downloads.length = 0;
  rec.results.length = 0;
});

const crs = (epsg: number, unit: 'metre' | 'us-survey-foot', toM: number, name: string): ResolvedCrs => ({
  kind: 'projected', name, epsg, linearUnit: unit, linearUnitToMetres: toM,
  source: 'user-override', confidence: 'high', userConfirmed: true,
} as ResolvedCrs);
const UTM13N = crs(32613, 'metre', 1, 'WGS 84 / UTM zone 13N');
const STATE_PLANE = crs(2229, 'us-survey-foot', 1200 / 3937, 'NAD83 / California zone 5 (ftUS)');
/** Its projection method has no WKT1 form, so this build holds no definition. */
const NO_WKT = crs(6201, 'us-survey-foot', 1200 / 3937, 'NAD27 / Michigan Central');

function scan(): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin: [6000000, 2000000, 100],
    sourceFormat: 'las',
    name: 'survey.las',
  });
}

describe('las14Availability', () => {
  it('accepts a CRS whose WKT the build holds', () => {
    expect(las14Availability({ mode: 'keep', sourceEpsg: 32613, sourceWkt: null, targetEpsg: null })).toEqual({ ok: true });
  });

  it.each([2229, 28992, 3006, 6677, 31983])('accepts EPSG:%i from its code alone', (epsg) => {
    expect(las14Availability({ mode: 'keep', sourceEpsg: epsg, sourceWkt: null, targetEpsg: null })).toEqual({ ok: true });
  });

  it.each([6201, 6247, 5513])('refuses EPSG:%i, which has no stored WKT, and names it', (epsg) => {
    expect(wktForEpsg(epsg)).toBeNull();
    const a = las14Availability({ mode: 'keep', sourceEpsg: epsg, sourceWkt: null, targetEpsg: null });
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.epsg).toBe(epsg);
      expect(a.message).toContain(`EPSG:${epsg}`);
      expect(a.message).toContain('LAS 1.2');
    }
  });

  it('accepts a kept code with no stored WKT when the source carries a usable WKT', () => {
    const wkt = wktForEpsg(32613)!;
    expect(las14Availability({ mode: 'keep', sourceEpsg: 6201, sourceWkt: wkt, targetEpsg: null }).ok).toBe(true);
  });

  it('judges assign and reproject by the target code; the source WKT does not describe the output', () => {
    const wkt = wktForEpsg(32613)!;
    expect(las14Availability({ mode: 'assign', sourceEpsg: 32613, sourceWkt: wkt, targetEpsg: 6201 }).ok).toBe(false);
    expect(las14Availability({ mode: 'reproject', sourceEpsg: 2229, sourceWkt: null, targetEpsg: 32613 }).ok).toBe(true);
    expect(las14OutputEpsg({ mode: 'reproject', sourceEpsg: 2229, targetEpsg: 32613 })).toBe(32613);
  });

  it('judges a reprojection to the same code as the converter does: the coordinates stay in the source unit', () => {
    const known = { ...UTM13N, verticalEpsg: 5703, verticalLinearUnit: 'metre', verticalUnitToMetres: 1 } as ResolvedCrs;
    // EPSG:32613 is in metres and the file states another unit.
    const contradicted = { ...known, linearUnit: 'unknown' } as ResolvedCrs;
    for (const [sourceCrs, ok] of [[known, true], [contradicted, false]] as const) {
      const request = { mode: 'reproject', sourceEpsg: 32613, sourceWkt: null, targetEpsg: 32613, sourceCrs } as const;
      const written = (format: 'las14' | 'las') =>
        convertCloud(scan(), { format, crsMode: 'reproject', targetEpsg: 32613, resolvedSourceCrs: sourceCrs }).file !== null;
      expect([las14Availability(request).ok, written('las14'), written('las')]).toEqual([ok, ok, true]);
    }
  });

  it('requires a usable WKT or a representable EPSG for LAS 1.4', () => {
    expect(las14Availability({ mode: 'keep', sourceEpsg: null, sourceWkt: null, targetEpsg: null }).ok).toBe(false);
    expect(las14Availability({ mode: 'assign', sourceEpsg: null, sourceWkt: null, targetEpsg: null }).ok).toBe(false);
  });
});

type PanelInternals = {
  _format: string;
  _export(): Promise<void>;
  setCrsKnown(known: boolean): void;
  whenLas14Checked(): Promise<void>;
  element: FakeEl;
};

async function makePanel(resolved: ResolvedCrs | null): Promise<PanelInternals> {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const cloud = scan();
  const panel = new ExportPanel({
    getCloud: () => cloud,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
    getResolvedSourceCrs: () => resolved,
  });
  const p = panel as unknown as PanelInternals;
  p.setCrsKnown(resolved != null);
  await p.whenLas14Checked();
  return p;
}

const pillOf = (root: FakeEl, label: string): FakeEl => root.findOwnText(label)[0] as FakeEl;

describe('ExportPanel: the default format can succeed', () => {
  it('keeps LAS 1.4 for a CRS it can write', async () => {
    const p = await makePanel(UTM13N);
    expect(p._format).toBe('las14');
    expect(pillOf(p.element, 'LAS 1.4').disabled).toBe(false);
    expect(pillOf(p.element, 'LAS 1.4').attrs['aria-pressed']).toBe('true');
  });

  it('keeps LAS 1.4 for a State Plane scan with no WKT, and the default export writes one', async () => {
    const p = await makePanel(STATE_PLANE);
    expect(p._format).toBe('las14');
    expect(pillOf(p.element, 'LAS 1.4').disabled).toBe(false);
    await p._export();
    const out = rec.downloads.find((d) => d.name.endsWith('.las'))!;
    expect(out.bytes[25]).toBe(4);
    expect(new TextDecoder().decode(out.bytes)).toContain(wktForEpsg(2229)!);
  });

  it.each([
    // EPSG:2229 is in US survey feet and the file's unit key says metres.
    ['a unit key that contradicts the code', { ...STATE_PLANE, linearUnit: 'unknown', linearUnitToMetres: 1 }, 'EPSG:2229 is defined in US survey feet'],
    // Metre heights with no datum: a WKT reader would take them in feet.
    ['metre heights with no datum', { ...STATE_PLANE, verticalLinearUnit: 'metre', verticalUnitToMetres: 1 }, 'with no vertical datum'],
  ])('selects LAS 1.2 before Export for %s, as the converter would refuse LAS 1.4', async (_l, resolved, reason) => {
    const p = await makePanel(resolved as ResolvedCrs);
    expect(p._format).toBe('las');
    expect(pillOf(p.element, 'LAS 1.4').title).toContain(reason);
    const { file, report } = convertCloud(scan(), { format: 'las14', crsMode: 'keep', resolvedSourceCrs: resolved as ResolvedCrs });
    expect(file).toBeNull();
    expect(report.log.map((l) => l.message).join(' ')).toContain(reason);
  });

  it('selects LAS 1.2 for a scan whose code has no WKT, says why, and the default export writes a file', async () => {
    const p = await makePanel(NO_WKT);
    expect(p._format).toBe('las');
    const las14 = pillOf(p.element, 'LAS 1.4');
    expect(las14.disabled).toBe(true);
    expect(las14.title).toContain('EPSG:6201');
    expect(pillOf(p.element, 'LAS 1.2').attrs['aria-pressed']).toBe('true');
    const note = p.element.findOwnText(`${las14.title} LAS 1.2 is selected.`);
    expect(note).toHaveLength(1);
    await p._export();
    const out = rec.downloads.find((d) => d.name.endsWith('.las'));
    expect(out).toBeDefined();
    // LAS 1.2 header: version minor byte at offset 25.
    expect(String.fromCharCode(...out!.bytes.subarray(0, 4))).toBe('LASF');
    expect(out!.bytes[25]).toBe(2);
  });

  it('follows an assigned target code and returns to LAS 1.4 when it can be written', async () => {
    const p = await makePanel(UTM13N);
    pillOf(p.element, 'Assign EPSG').click();
    await p.whenLas14Checked();
    const input = p.element.findByClass('olv-bc-input')[0] as FakeEl;
    input.enter('6247');
    await p.whenLas14Checked();
    expect(p._format).toBe('las');
    expect(pillOf(p.element, 'LAS 1.4').disabled).toBe(true);
    (p.element.findByClass('olv-bc-input')[0] as FakeEl).enter('32613');
    await p.whenLas14Checked();
    expect(p._format).toBe('las14');
    expect(pillOf(p.element, 'LAS 1.4').disabled).toBe(false);
  });

  it('never undoes a format the user chose', async () => {
    const p = await makePanel(UTM13N);
    pillOf(p.element, 'LAS 1.2').click();
    expect(p._format).toBe('las');
    pillOf(p.element, 'Assign EPSG').click();
    (p.element.findByClass('olv-bc-input')[0] as FakeEl).enter('6247');
    await p.whenLas14Checked();
    (p.element.findByClass('olv-bc-input')[0] as FakeEl).enter('32613');
    await p.whenLas14Checked();
    expect(p._format).toBe('las');
  });

  it('leaves LAS 1.2 selected when the check rules LAS 1.4 out while its button is held down', async () => {
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    try {
      const p = await makePanel(UTM13N);
      pillOf(p.element, 'Assign EPSG').click();
      await p.whenLas14Checked();
      const las14 = pillOf(p.element, 'LAS 1.4');
      (p.element.findByClass('olv-bc-input')[0] as FakeEl).enter('6247');
      p.element.fire('pointerdown');
      await p.whenLas14Checked();
      // The button that was pressed is still the one on the panel.
      expect(pillOf(p.element, 'LAS 1.4')).toBe(las14);
      page.dispatchEvent(new Event('pointerup'));
      page.dispatchEvent(new Event('click'));
      las14.click();
      expect(p._format).toBe('las');
      await new Promise((r) => { setTimeout(r, 0); });
      expect(pillOf(p.element, 'LAS 1.2').attrs['aria-pressed']).toBe('true');
      expect(pillOf(p.element, 'LAS 1.4').disabled).toBe(true);
      expect(pillOf(p.element, 'LAS 1.4').attrs['aria-pressed']).toBe('false');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers a different format for a scan without a CRS', async () => {
    const p = await makePanel(null);
    expect(p._format).toBe('las');
    expect(pillOf(p.element, 'LAS 1.4').disabled).toBe(true);
    expect(pillOf(p.element, 'LAS 1.4').title).toContain('no known CRS');
  });
});

type BatchInternals = {
  element: FakeEl;
  _format: string;
  _files: unknown[];
  _convert(): Promise<void>;
  whenLas14Checked(): Promise<void>;
};

async function makeBatch(): Promise<BatchInternals> {
  const { BatchConverter } = await import('../src/ui/BatchConverter');
  const bc = new BatchConverter(new FakeEl('div') as unknown as HTMLElement) as unknown as BatchInternals;
  bc._files.push({ name: 'survey.las', sizeBytes: 16, bytes: async () => new ArrayBuffer(16) });
  return bc;
}

describe('BatchConverter: the default format can succeed', () => {
  it('selects LAS 1.2 when the code an assign writes has no WKT, and converts on the default path', async () => {
    rec.decode = () => scan();
    const bc = await makeBatch();
    expect(bc._format).toBe('las14');
    pillOf(bc.element, 'Assign EPSG').click();
    (bc.element.findByClass('olv-bc-input')[0] as FakeEl).enter('6201');
    await bc.whenLas14Checked();
    expect(bc._format).toBe('las');
    const las14 = pillOf(bc.element, 'LAS 1.4');
    expect(las14.disabled).toBe(true);
    expect(las14.title).toContain('EPSG:6201');
    expect(bc.element.textContent).toContain(`${las14.title} LAS 1.2 is selected.`);
    await bc._convert();
    expect(rec.results[0][0].report.ok).toBe(true);
    expect(rec.results[0][0].file!.filename).toMatch(/\.las$/);
  });

  it('returns to LAS 1.4 when the target can be written, and in Keep mode', async () => {
    const bc = await makeBatch();
    pillOf(bc.element, 'Assign EPSG').click();
    (bc.element.findByClass('olv-bc-input')[0] as FakeEl).enter('6201');
    await bc.whenLas14Checked();
    expect(bc._format).toBe('las');
    (bc.element.findByClass('olv-bc-input')[0] as FakeEl).enter('32613');
    await bc.whenLas14Checked();
    expect(bc._format).toBe('las14');
    (bc.element.findByClass('olv-bc-input')[0] as FakeEl).enter('6201');
    await bc.whenLas14Checked();
    expect(bc._format).toBe('las');
    pillOf(bc.element, 'Keep').click();
    await bc.whenLas14Checked();
    expect(bc._format).toBe('las14');
    expect(pillOf(bc.element, 'LAS 1.4').disabled).toBe(false);
  });

  it('Keep ignores the source EPSG typed earlier under Reproject', async () => {
    rec.decode = () => scan();
    const bc = await makeBatch();
    pillOf(bc.element, 'LAS 1.2').click();
    pillOf(bc.element, 'Reproject').click();
    (bc.element.findByClass('olv-bc-input')[0] as FakeEl).enter('32612');
    pillOf(bc.element, 'Keep').click();
    await bc.whenLas14Checked();
    await bc._convert();
    const { file, report } = rec.results[0][0];
    expect(report.ok).toBe(true);
    expect(parseLasHeader(file!.bytes.slice().buffer).crs?.epsg ?? null).toBeNull();
  });

  it('a kept file whose code has no WKT is refused per file with the reason and a way forward', async () => {
    rec.decode = () => new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 20, 1]),
      origin: [6000000, 2000000, 100],
      sourceFormat: 'las',
      name: 'survey.las',
      metadata: { crs: { epsg: 6201, name: 'NAD27 / Michigan Central' } as never },
    });
    const bc = await makeBatch();
    await bc._convert();
    const { report, file } = rec.results[0][0];
    expect(report.ok).toBe(false);
    expect(file).toBeNull();
    expect(report.log.map((l) => l.message).join('\n')).toContain('Choose LAS 1.2');
  });
});
