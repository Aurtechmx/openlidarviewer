/**
 * floorPlanExtentLabel.test.ts
 *
 * The floor plan sheet prints model.widthM x depthM, the extent of the traced
 * walls. It must name it that way (as the space report PDF does) under the
 * plan and in the title block, in every export language, and never as the
 * "overall" size of the space.
 */
import { describe, expect, it } from 'vitest';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import type { ExportLanguage } from '../src/i18n/languages';

function room(W = 10, D = 8, H = 2.5, step = 0.1): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
  for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  return Float32Array.from(t);
}

const model = extractFloorPlan(room(), { upAxis: 'z' });

const LABELS: Record<string, { label: string; old: RegExp }> = {
  en: { label: 'Extent of traced walls: W ', old: /Overall \d/ },
  es: { label: 'Extensión de los muros trazados: An ', old: /Total \d/ },
  pt: { label: 'Extensão das paredes traçadas: L ', old: /Total \d/ },
  fr: { label: 'Étendue des murs tracés : l ', old: /Hors tout \d/ },
  de: { label: 'Ausdehnung der nachgezeichneten Wände: B ', old: /Gesamt \d/ },
};

describe('floor plan sheet names the traced-wall extent', () => {
  it.each(Object.keys(LABELS))('%s: under the plan and in the title block', (lang) => {
    const svg = floorPlanSvg(model, { unitSystem: 'metric', locale: { lang: lang as ExportLanguage, numberStyle: 'point' }, dateText: '2026-06-12' });
    const { label, old } = LABELS[lang];
    expect(svg.split(label).length - 1).toBe(2);
    expect(svg).not.toMatch(old);
    const tb = svg.slice(svg.indexOf('class="title-block"'));
    expect(tb).toContain(label);
  });

  it('the English extent line is fitted to the title block', () => {
    // "Extent of traced walls: W 10.0 m (32.8 ft) x D 8.0 m (26.2 ft)" is
    // estimated wider than the 232 px block, so it is squeezed to fit.
    const svg = floorPlanSvg(model, { unitSystem: 'metric', dateText: '2026-06-12' });
    const tb = svg.slice(svg.indexOf('class="title-block"'));
    expect(tb).toMatch(/textLength="216" lengthAdjust="spacingAndGlyphs">Extent of traced walls: W 10\.0 m/);
  });
});
