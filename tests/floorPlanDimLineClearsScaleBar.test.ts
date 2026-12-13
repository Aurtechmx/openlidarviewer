/**
 * floorPlanDimLineClearsScaleBar.test.ts
 *
 * The traced-wall extent line under the plan shares its row with the scale
 * bar at the right edge. Its estimated end must stay left of the bar in every
 * export language and both unit systems; a line too long for that space is
 * fitted with textLength.
 */
import { describe, expect, it } from 'vitest';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { estimatedWidth, floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import type { ExportLanguage } from '../src/i18n/languages';

function room(W: number, D: number, step: number, H = 2.5): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
  for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  return Float32Array.from(t);
}

const MODELS = {
  '10 x 8 m': extractFloorPlan(room(10, 8, 0.1), { upAxis: 'z' }),
  '40 x 20 m': extractFloorPlan(room(40, 20, 0.1), { upAxis: 'z' }),
};
const LANGS: ExportLanguage[] = ['en', 'es', 'pt', 'fr', 'de'];

function unescape(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

describe('floor plan extent line stays left of the scale bar', () => {
  for (const [name, model] of Object.entries(MODELS)) {
    for (const unitSystem of ['metric', 'imperial'] as const) {
      it.each(LANGS)(`${name}, ${unitSystem}, %s`, (lang) => {
        const svg = floorPlanSvg(model, { unitSystem, locale: { lang, numberStyle: 'point' }, dateText: '2026-06-12' });
        const bar = svg.match(/<rect x="([\d.]+)" y="[\d.]+" width="[\d.]+" height="6"/);
        expect(bar).not.toBeNull();
        const barX = Number(bar![1]);
        const dim = svg.match(/<text x="([\d.]+)" y="[\d.]+" font-size="12" fill="[^"]+"(?: textLength="([\d.]+)" lengthAdjust="spacingAndGlyphs")?>([^<]+)<\/text>/);
        expect(dim).not.toBeNull();
        const x = Number(dim![1]);
        const width = dim![2] != null ? Number(dim![2]) : estimatedWidth(unescape(dim![3]), 12);
        expect(x + width).toBeLessThan(barX);
      });
    }
  }
});
