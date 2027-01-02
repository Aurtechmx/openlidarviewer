/**
 * A traced plan of walls whose thickness is known. Its line width comes from
 * the raster, so the sheet gives it as a line width and never as the thickness
 * of a wall, and the space inside a wall is not a room.
 */
import { describe, expect, it } from 'vitest';
import { EXPORT_LANGUAGES, languageInfo, type ExportLanguage } from '../src/i18n/languages';
import { FLOOR_PLAN_TEXT } from '../src/i18n/deliverables/floorPlan';
import { extractFloorPlan, type FloorPlanParams } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';

/** Two 4 x 5 m rooms. Every wall is `t` metres thick and scanned on both faces. */
function building(t: number): Float32Array {
  const p: number[] = [];
  const w = 8 + t;
  const alongX = (y: number, x0: number, x1: number): void => { for (let x = x0; x <= x1; x += 0.03) for (let z = 0; z <= 2.5; z += 0.05) p.push(x, y, z); };
  const alongY = (x: number, y0: number, y1: number): void => { for (let y = y0; y <= y1; y += 0.03) for (let z = 0; z <= 2.5; z += 0.05) p.push(x, y, z); };
  for (const [x0, x1] of [[0, 4], [4 + t, w]] as const) {
    for (let x = x0; x <= x1; x += 0.05) for (let y = 0; y <= 5; y += 0.05) p.push(x, y, 0, x, y, 2.5);
    alongX(0, x0, x1); alongX(5, x0, x1); alongY(x0, 0, 5); alongY(x1, 0, 5);
  }
  alongX(-t, -t, w + t); alongX(5 + t, -t, w + t); alongY(-t, -t, 5 + t); alongY(w + t, -t, 5 + t);
  return Float32Array.from(p);
}

const TRACED: readonly Partial<FloorPlanParams>[] = [{ snapMode: 'off' }, { adaptiveBand: false }];
const NOT_MEASURED: Record<ExportLanguage, string> = {
  en: 'wall thickness was not measured', es: 'el grosor del muro no se midió', pt: 'a espessura da parede não foi medida',
  fr: "l'épaisseur du mur n'a pas été mesurée", de: 'die Wandstärke wurde nicht gemessen',
};
const text = (svg: string): string => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(' ').replaceAll('&#39;', "'").replaceAll('&apos;', "'");

describe('a traced floor plan', () => {
  it.each(TRACED)('gives its line width as a line width, in every language: %o', (options) => {
    for (const t of [0.1, 0.3]) {
      const plan = extractFloorPlan(building(t), { upAxis: 'z', ...options });
      for (const { id } of EXPORT_LANGUAGES) {
        const sheet = text(floorPlanSvg(plan, { locale: { lang: id, numberStyle: languageInfo(id).numberStyle } }));
        expect(sheet.toLowerCase(), id).toContain(NOT_MEASURED[id].toLowerCase());
        expect(sheet, id).not.toMatch(/measured (?:wall )?thickness|grosor medido|espessura medida|épaisseur mesurée|gemessene Stärke/);
      }
    }
  });

  it('names the cell beside the line width it prints', () => {
    const plan = extractFloorPlan(building(0.3), { upAxis: 'z', snapMode: 'off' });
    expect(text(floorPlanSvg(plan))).toContain('traced line width ~0.05 m (cell 0.05 m)');
  });

  it.each(EXPORT_LANGUAGES.map((l) => l.id))('has no note that calls the line width a measured thickness: %s', (lang) => {
    for (const key of ['pocheMin', 'echo', 'wallGraph'] as const) expect(FLOOR_PLAN_TEXT[lang][key].toLowerCase(), key).toContain(NOT_MEASURED[lang].toLowerCase());
  });

  it.each(TRACED)('lists the two rooms and not the inside of their 30 cm walls: %o', (options) => {
    const { rooms } = extractFloorPlan(building(0.3), { upAxis: 'z', ...options });
    expect(rooms.map((r) => Math.round(r.areaM2))).toEqual([19, 19]);
  });
});
