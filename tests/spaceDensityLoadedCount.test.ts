/**
 * spaceDensityLoadedCount.test.ts
 *
 * A clip box or Withheld points make the measured subset stand for fewer points
 * than the viewer holds. Density scales to that smaller count, but the panel and
 * the report still show every loaded point as loaded, and the caveat names both
 * counts in each export language.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { FakeEl } from './support/objectPanelDom';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { buildSpaceReportContent, noteText, spaceReportWords } from '../src/terrain/space/spaceReportLayout';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';

function room(W = 14, D = 29, H = 5, step = 0.5): Float32Array {
  const t: number[] = [];
  const push = (x: number, y: number, z: number): void => { t.push(x, y, z); };
  for (let x = 0; x <= W; x += step)
    for (let y = 0; y <= D; y += step) { push(x, y, 0); push(x, y, H); }
  for (let z = 0; z <= H; z += step)
    for (let x = 0; x <= W; x += step) { push(x, 0, z); push(x, D, z); }
  for (let z = 0; z <= H; z += step)
    for (let y = 0; y <= D; y += step) { push(0, y, z); push(W, y, z); }
  return Float32Array.from(t);
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

const pos = room();
const n = pos.length / 3;
const i0 = (v: number): string => v.toLocaleString('en-US');

function measure(clipped: boolean) {
  // The viewer holds 4n points; the measured n stand for 3n of them.
  return spaceMetrics(pos, {
    upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: true,
    sourcePointCount: 4 * n, densitySourceCount: 3 * n, densitySourceClipped: clipped,
  });
}

describe('density scales to the points the subset stands for, not to every loaded point', () => {
  it.each([false, true])('clipped %s: density uses the smaller count, loaded stays every point', (clipped) => {
    const m = measure(clipped);
    expect(m.quality.sampledPointCount).toBe(n);
    expect(m.quality.sourcePointCount).toBe(4 * n);
    expect(m.quality.densityPerM2).toBeCloseTo((3 * n) / m.floorAreaM2, 6);
  });

  it('the report rows show every loaded point as loaded', () => {
    const c = buildSpaceReportContent({ space: measure(false), name: 'Room' });
    const row = c.sections.flatMap((s) => s.rows).find((r) => r.label.startsWith('Points'))!;
    expect(row.value).toBe(`${i0(n)} measured / ${i0(4 * n)} loaded`);
    expect(c.provenanceLines.find((l) => l.startsWith('Points'))).toContain(`${i0(n)} measured / ${i0(4 * n)} loaded in viewer`);
  });

  it('the panel row shows every loaded point as loaded', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const panel = new ObjectPanel();
    panel.showSpace(measure(true), { kind: 'interior', up: 'z', reasons: [] } as never);
    expect((panel.element as unknown as FakeEl).textContent).toContain(`${i0(n)} · ${i0(4 * n)}`);
  });

  it('the caveat never calls the smaller count the loaded sample', () => {
    const withheld = measure(false).reasons.find((r) => /scaled from a/.test(r))!;
    expect(withheld).toContain(`to ${i0(3 * n)} of the ${i0(4 * n)} loaded points: the ones not marked Withheld`);
    expect(withheld).not.toContain(`${i0(3 * n)}-point loaded sample`);
    const clip = measure(true).reasons.find((r) => /scaled from a/.test(r))!;
    expect(clip).toContain('the ones the clip box keeps, less any marked Withheld');
  });

  it('every coded note, said in English, is the sentence the metrics wrote', () => {
    const w = spaceReportWords();
    for (const m of [measure(false), measure(true)]) {
      expect(m.notes!.map((x) => noteText(x, w))).toEqual(m.reasons);
    }
  });

  it.each(EXPORT_LANGUAGES.map((l) => l.id))('%s names both counts in the caveat', (lang) => {
    const w = spaceReportWords({ lang, numberStyle: 'point' });
    for (const clipped of [false, true]) {
      const note = measure(clipped).notes!.find((x) => x.code === 'density-scaled')!;
      const text = noteText(note, w);
      expect(text).toContain(i0(3 * n));
      expect(text).toContain(i0(4 * n));
      expect(text).toContain('Withheld');
      expect(text).not.toMatch(/\{\w+\}/);
    }
  });
});

/**
 * The dimensions and footprint come from the same strided subset as the
 * density, so a far edge the stride skipped is missing from them. The caveat
 * says so in every language and for every form of the note.
 */
describe('the subset caveat covers dimensions and footprint', () => {
  const DIMS: Record<string, RegExp> = {
    en: /Dimensions and footprint are measured on the same subset, so they can read slightly short of the full extent\./,
    es: /Las dimensiones y el área ocupada se miden en el mismo subconjunto/,
    pt: /As dimensões e a área ocupada são medidas no mesmo subconjunto/,
    fr: /Les dimensions et l'emprise sont mesurées sur ce même sous-ensemble/,
    de: /Abmessungen und Grundfläche werden an derselben Teilmenge gemessen/,
  };
  const unscaled = spaceMetrics(pos, { upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: true, sourcePointCount: 4 * n });
  const notes = [unscaled, measure(false), measure(true)].map((m) => m.notes!.find((x) => x.code === 'density-scaled')!);

  it('the English caveat the metrics write names the dimensions', () => {
    for (const m of [unscaled, measure(false), measure(true)]) {
      expect(m.reasons.find((r) => /scaled from a/.test(r))).toMatch(DIMS.en!);
    }
  });

  it.each(EXPORT_LANGUAGES.map((l) => l.id))('%s: every form of the note names the dimensions', (lang) => {
    const w = spaceReportWords({ lang, numberStyle: 'point' });
    for (const note of notes) expect(noteText(note, w)).toMatch(DIMS[lang]!);
  });
});
