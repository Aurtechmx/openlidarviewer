/**
 * On a scan in US survey feet the floor plan, as the SVG sheet and inside the
 * space report PDF, prints US survey feet beside metres, as the object panel
 * and the report's rows do. A scan in metres keeps the international foot.
 */
import { describe, expect, it } from 'vitest';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import { buildSpaceReportPdf } from '../src/render/measure/spaceReportPdf';
import { UNIT_FACTORS, knownUnit } from '../src/units/units';
import { boxRoom } from './helpers/boxRoom';

const US = UNIT_FACTORS.M_PER_US_FT;

// About 6.1 m by 4.9 m, stored in US survey feet.
const usPos = boxRoom(20, 16, 8, 0.33);
const usSpace = spaceMetrics(usPos, { upAxis: 'z', spaceKind: 'interior', maxSamples: 4_000, unitToMetres: US, unitKnown: true });
const usPlan = extractFloorPlan(usPos, { upAxis: 'z', unitToMetres: US, unitKnown: true });

describe('floor plan in US survey feet', () => {
  it('the SVG sheet names the US survey foot in dimensions, areas and the scale bar', () => {
    const imperial = floorPlanSvg(usPlan, { unitSystem: 'imperial', linearUnit: knownUnit(US) });
    expect(imperial).toMatch(/[\d.]+ US ft \([\d.]+ m\)/);
    expect(imperial).toMatch(/[\d,]+ US ft²/);
    expect(imperial).not.toMatch(/\d ft\b/);
    expect(imperial).not.toMatch(/sq ft/);
    const metric = floorPlanSvg(usPlan, { unitSystem: 'metric', linearUnit: knownUnit(US) });
    expect(metric).toMatch(/[\d.]+ m \([\d.]+ US ft\)/);
  });

  it('the width in US survey feet is the width in metres times 3937/1200', () => {
    const svg = floorPlanSvg(usPlan, { unitSystem: 'imperial', linearUnit: knownUnit(US) });
    const expected = (usPlan.widthM * 3937 / 1200).toFixed(1);
    expect(svg).toContain(`${expected} US ft (${usPlan.widthM.toFixed(1)} m)`);
  });

  it('a scan in metres keeps the international foot', () => {
    const svg = floorPlanSvg(usPlan, { unitSystem: 'imperial', linearUnit: knownUnit(1) });
    expect(svg).toMatch(/[\d.]+ ft \([\d.]+ m\)/);
    expect(svg).not.toContain('US ft');
    expect(floorPlanSvg(usPlan, { unitSystem: 'imperial' })).not.toContain('US ft');
  });

  it('the space report PDF prints the plan extent in US survey feet', async () => {
    const { pdfText } = await import('./e2e/pdfText');
    const bytes = await buildSpaceReportPdf({ space: usSpace, name: 'Room', generatedAt: '2026-06-05T12:00:00.000Z', floorPlan: usPlan, unitSystem: 'imperial' });
    const text = (await pdfText(bytes)).replace(/\s+/g, ' ');
    expect(text).toMatch(/Extent of traced walls: W [\d.]+ US ft \([\d.]+ m\) x D [\d.]+ US ft/);
  });
});
