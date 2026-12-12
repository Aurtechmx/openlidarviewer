/**
 * flowDrainageSheetDialog.test.ts: the Drainage sheet dialog's checkboxes
 * decide the sections the builder draws, and the Lab offers the button.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

class FakeEl {
  className = ''; textContent = ''; type = ''; value = ''; hidden = false; checked = false; disabled = false; tagName: string;
  readonly dataset: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  private readonly handlers: Record<string, (() => void)[]> = {};
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  setAttribute(): void {}
  getAttribute(): string | null { return null; }
  append(...kids: (FakeEl | string)[]): void { for (const c of kids) if (typeof c !== 'string') this.children.push(c); }
  addEventListener(t: string, h: () => void): void { (this.handlers[t] ??= []).push(h); }
  fire(t: string): void { for (const h of this.handlers[t] ?? []) h(); }
  all(): FakeEl[] { return this.children.flatMap((c) => [c, ...c.all()]); }
}

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (t: string) => new FakeEl(t) };
  g.HTMLInputElement = FakeEl;
  g.HTMLAnchorElement = class {};
});

import { DRAINAGE_SHEET_LANGUAGES } from '../src/export/flowDrainageSheetUnits';
import { setExportLanguage, setExportNumberStyle } from '../src/i18n/exportLocale';
import { CATALOG } from '../src/simulation/flowPulse/watershed/watershedStrings';

const { drainageSheetDialog, drainageSheetOptions, exportDrainageSheet, terrainSampleScaleOf } = await import('../src/ui/fieldSimulation/flowDrainageSheetDialog');

function open(hasPath: boolean, catchmentReason: string | null = null) {
  let picked: Record<string, boolean> | null = null;
  const root = drainageSheetDialog({ hasPath, hasCatchment: false, catchmentReason, onExport: (s) => { picked = s; }, onCancel: () => {} }) as unknown as FakeEl;
  const boxes = root.all().filter((e) => e.className === 'olv-flow-drainage-opt');
  const exportBtn = root.all().find((e) => e.className === 'olv-flow-drainage-export')!;
  return { boxes, exportBtn, picked: () => picked, root };
}

describe('the drainage sheet dialog', () => {
  it('ticks every available section and exports what stays ticked', () => {
    const d = open(true);
    expect(d.boxes.map((b) => [b.dataset.section, b.checked])).toEqual([
      ['map', true], ['summary', true], ['catchment', true], ['traced', true], ['depressions', true],
    ]);
    d.boxes[3]!.checked = false;
    d.exportBtn.fire('click');
    expect(d.picked()).toEqual({ map: true, summary: true, catchment: true, traced: false, depressions: true });
  });

  it('disables the traced and catchment boxes with their reasons', () => {
    const d = open(false, 'The run uses raw terrain; switch to Priority-Flood conditioned.');
    const traced = d.boxes.find((b) => b.dataset.section === 'traced')!;
    const catchment = d.boxes.find((b) => b.dataset.section === 'catchment')!;
    expect(traced.disabled && !traced.checked).toBe(true);
    expect(catchment.disabled && !catchment.checked).toBe(true);
    const reasons = d.root.all().filter((e) => e.className === 'olv-flow-drainage-reason').map((e) => e.textContent);
    expect(reasons.join(' ')).toContain('Trace a path');
    expect(reasons.join(' ')).toContain('raw terrain');
  });

  it('disables Export when nothing is ticked', () => {
    const d = open(true);
    for (const b of d.boxes) { b.checked = false; b.fire('change'); }
    expect(d.exportBtn.disabled).toBe(true);
  });

  it('passes the ticked sections to the builder and refuses a stale run', () => {
    const sections = { map: false, summary: true, catchment: false, traced: false, depressions: true };
    const base = { outcome: { ok: false } as never, stale: false, path: null, catchment: null, basename: 's', georef: null, rainfall: null, snappedFrom: null, linearUnit: 'metre' as const, sections };
    expect(drainageSheetOptions(base).ok).toBe(false);
    const ok = drainageSheetOptions({ ...base, outcome: { ok: true, grid: { cols: 3 } } as never });
    expect(ok.ok && ok.options.sections).toEqual(sections);
    expect(drainageSheetOptions({ ...base, outcome: { ok: true, grid: { cols: 3 } } as never, stale: true }).ok).toBe(false);
  });

  it('carries the terrain run sample scale to the builder', () => {
    const sections = { map: false, summary: true, catchment: true, traced: false, depressions: false };
    const base = { outcome: { ok: true, grid: { cols: 3 } } as never, stale: false, path: null, catchment: null, basename: 's', georef: null, rainfall: null, snappedFrom: null, linearUnit: 'metre' as const, sections };
    const scale = terrainSampleScaleOf({ pointsRead: 247843, sourcePoints: 991369 }, { withheldExcludedCount: 0 });
    expect(scale).toBeCloseTo(991369 / 247843, 12);
    const o = drainageSheetOptions({ ...base, groundCountScale: scale });
    expect(o.ok && o.options.groundCountScale).toBeCloseTo(991369 / 247843, 12);
    expect(drainageSheetOptions(base).ok && (drainageSheetOptions(base) as { options: { groundCountScale: unknown } }).options.groundCountScale).toBeNull();
    // Withheld points the gather read count as read, as the terrain runner counts them.
    expect(terrainSampleScaleOf({ pointsRead: 900, sourcePoints: 4000 }, { withheldExcludedCount: 100 })).toBe(4);
    expect(terrainSampleScaleOf({ pointsRead: 1000, sourcePoints: 1000 }, null)).toBe(1);
    expect(terrainSampleScaleOf({ pointsRead: null, sourcePoints: 1000 }, null)).toBeNull();
    expect(terrainSampleScaleOf(undefined, null)).toBeNull();
  });

  it('passes the terrain sample scale from the Lab and labels raw sinks on the card', () => {
    const lab = readFileSync(new URL('../src/ui/fieldSimulation/flowPulseLab.ts', import.meta.url), 'utf8');
    expect(lab).toContain('groundCountScale: terrainSampleScaleOf(input.result.surface?.obstructionBasis, input.result.dtm)');
    expect(lab).toContain("row('Sinks on raw terrain', String(s.sinkCount))");
  });

  it('takes the vertical unit from the terrain run, as the storage figures do, so a metre frame with foot heights converts', async () => {
    const { flowVerticalToMetres } = await import('../src/ui/fieldSimulation/flowPulseLab');
    const lab = readFileSync(new URL('../src/ui/fieldSimulation/flowPulseLab.ts', import.meta.url), 'utf8');
    const sheetCall = lab.slice(lab.indexOf('announce(await exportDrainageSheet({'), lab.indexOf('buildFlowDrainageSheetPdf, downloadBytes'));
    expect(sheetCall).toContain('verticalToMetres: flowVerticalToMetres(input),');
    const run = (verticalUnitToMetres: number | null, verticalScaleResolved?: boolean) =>
      ({ resolvedUnitToMetres: 1, result: { verticalScaleResolved, dtm: { verticalUnitToMetres } } }) as never;
    expect(flowVerticalToMetres(run(1200 / 3937))).toBeCloseTo(1200 / 3937, 12);
    expect(flowVerticalToMetres(run(0.3048))).toBe(0.3048);
    expect(flowVerticalToMetres(run(1))).toBe(1);
    expect(flowVerticalToMetres(run(null))).toBeNull();
    expect(flowVerticalToMetres(run(1200 / 3937, false))).toBeNull();
  });
});

describe('the sheet orientation', () => {
  const run = { outcome: { ok: true, grid: { cols: 3 } } as never, stale: false, path: null, catchment: null, basename: 's', georef: null, rainfall: null, snappedFrom: null, linearUnit: 'metre' as const, sections: {} as never };
  const orient = (root: FakeEl) => root.all().find((e) => e.className === 'olv-modal-input olv-flow-drainage-orientation')!;
  function openWith() {
    let got: unknown = null;
    const root = drainageSheetDialog({ hasPath: true, hasCatchment: false, onExport: (_s, o) => { got = o; }, onCancel: () => {} }) as unknown as FakeEl;
    return { root, got: () => got, exportBtn: root.all().find((e) => e.className === 'olv-flow-drainage-export')! };
  }

  it('offers Portrait and Landscape, Portrait as before unless another was exported', () => {
    const d = openWith();
    expect(orient(d.root).children.map((o) => [o.value, o.textContent])).toEqual([['portrait', 'Portrait'], ['landscape', 'Landscape']]);
    expect(orient(d.root).value).toBe('portrait');
    d.exportBtn.fire('click');
    expect(d.got()).toBe('portrait');
  });

  it('exports the orientation picked and opens on it next time in this tab', () => {
    const d = openWith();
    orient(d.root).value = 'landscape';
    d.exportBtn.fire('click');
    expect(d.got()).toBe('landscape');
    expect(orient(openWith().root).value).toBe('landscape');
    const back = openWith();
    orient(back.root).value = 'portrait';
    back.exportBtn.fire('click');
    expect(orient(openWith().root).value).toBe('portrait');
  });

  it('hands the builder a landscape page only when Landscape was picked', async () => {
    const seen: unknown[] = [];
    const build = (async (_r: unknown, _o: unknown, render?: unknown) => { seen.push(render); return new Uint8Array(); }) as never;
    await exportDrainageSheet(run, build, () => {});
    await exportDrainageSheet({ ...run, orientation: 'landscape' }, build, () => {});
    expect(seen).toEqual([undefined, { orientation: 'landscape' }]);
  });
});

describe('the sheet language', () => {
  const run = { outcome: { ok: true, grid: { cols: 3 } } as never, stale: false, path: null, catchment: null, basename: 's', georef: null, rainfall: null, snappedFrom: null, linearUnit: 'metre' as const, sections: {} as never };
  const localeOf = () => { const o = drainageSheetOptions(run); return o.ok ? o.options.locale : null; };
  const select = (root: FakeEl) => root.all().find((e) => e.tagName === 'SELECT')!;
  const notes = (root: FakeEl) => root.all().filter((e) => e.className === 'olv-object-note' && !e.hidden).map((e) => e.textContent);
  afterEach(() => setExportLanguage('en'));

  it('offers all five export languages, English first, the others marked as drafts', () => {
    const { root } = open(true);
    expect(select(root).children.map((o) => [o.value, o.textContent])).toEqual([
      ['en', 'English'], ['es', 'Español (México) (draft)'], ['pt', 'Português (Brasil) (draft)'], ['fr', 'Français (draft)'], ['de', 'Deutsch (draft)'], ['', ''],
    ]);
    expect([...DRAINAGE_SHEET_LANGUAGES].sort()).toEqual(Object.keys(CATALOG).sort());
    expect(localeOf()).toEqual({ lang: 'en', numberStyle: 'point' });
  });

  it('hands the builder the chosen language and number style', () => {
    const { root } = open(true);
    select(root).value = 'es';
    select(root).fire('change');
    expect(localeOf()).toEqual({ lang: 'es', numberStyle: 'point' });
    setExportNumberStyle('comma');
    expect(localeOf()).toEqual({ lang: 'es', numberStyle: 'comma' });
  });

  it('writes the sheet in the session language for each of Portuguese, French and German', async () => {
    const { root } = open(true);
    for (const lang of ['pt', 'fr', 'de'] as const) {
      setExportLanguage(lang);
      expect(select(root).value).toBe(lang);
      expect(notes(root).join(' ')).not.toContain('Not available');
      expect(localeOf()).toEqual({ lang, numberStyle: 'comma' });
      expect(await exportDrainageSheet(run, (async () => new Uint8Array()) as never, () => {})).toBe('Drainage sheet downloaded as s-drainage.pdf.');
    }
    setExportLanguage('es');
    expect(notes(root).join(' ')).not.toContain('Not available');
    expect(await exportDrainageSheet(run, (async () => new Uint8Array()) as never, () => {})).toBe('Drainage sheet downloaded as s-drainage.pdf.');
  });
});

describe('the Lab', () => {
  it('offers Drainage sheet (PDF) first in the row that holds Drainage in 3D, loaded lazily', () => {
    const src = readFileSync('src/ui/fieldSimulation/flowPulseLab.ts', 'utf8');
    expect(src).toContain("button('Drainage sheet (PDF)', 'olv-flow-drainage-sheet olv-lt-go'");
    expect(src).toMatch(/drainageButton,\s*exportButton,\s*\.\.\.\(overlayHost \? \[overlayToggle\] : \[\]\),/);
    expect(src).toContain('await loadFlowDrainageSheet()');
    expect(src).not.toMatch(/from '\.\.\/\.\.\/export\/flowDrainageSheetPdf'/);
  });
});
