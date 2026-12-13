/**
 * On a foot scan the Contour readiness card and the line under it state one
 * recommended interval: the interval gate's, in the scan's vertical unit, not
 * the grid recommender's metre-ladder interval. The card reading "1 ft" and the
 * line "Recommended contour interval: 0.5 m" would contradict each other.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { computeTerrainReadiness } from '../src/terrain/contour/terrainReadiness';
import { installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });

const US_FT = 1200 / 3937;

/** A 120 m square with about 7 m of relief, in US survey feet. */
function footSite(): Float32Array {
  const out: number[] = [];
  const step = 1 / US_FT;
  const side = 120 / US_FT;
  for (let x = 0; x <= side; x += step) {
    for (let y = 0; y <= side; y += step) out.push(x, y, 0.06 * x);
  }
  return new Float32Array(out);
}

async function lines(vm: number) {
  const result = analyseContours(footSite(), {
    cellSizeM: 2 / US_FT, crs: 'EPSG:2229', verticalDatum: 'EPSG:6360',
    horizontalUnitToMetres: US_FT, verticalUnitToMetres: vm,
  });
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const p = new AnalysePanel({
    getActiveScanId: () => 'scan-a',
    getMapContext: () => ({ verticalUnitToMetres: vm }) as never,
  });
  p.update(result);
  const row = (p as unknown as { _recommendRow: { children: Array<{ textContent: string }> } })._recommendRow;
  const card = computeTerrainReadiness(result, { verticalUnitToMetres: vm }).contourReadiness.value;
  return { result, card, texts: row.children.map((c) => c.textContent) };
}

describe('one recommended contour interval on a foot scan', () => {
  it('the line states the card interval in feet with the metre equivalent', async () => {
    const { result, card, texts } = await lines(US_FT);
    const rec = result.gate.recommendedM!;
    expect(rec).not.toBeNull();
    // The two recommenders disagree on this site, so the old line would differ.
    expect(result.gridRecommendation!.contourIntervalM).not.toBeCloseTo(rec * US_FT, 3);
    expect(card).toBe(`${rec} ft`);
    const metres = Number.parseFloat((rec * US_FT).toFixed(3)).toString();
    expect(texts).toContain(`Recommended contour interval: ${rec} ft (${metres} m)`);
  });

  it('the grid rationale no longer carries a second, metre-ladder interval', async () => {
    const { result } = await lines(US_FT);
    expect(result.gridRecommendation!.reasons.join(' ')).not.toMatch(/contour interval/i);
  });
});
