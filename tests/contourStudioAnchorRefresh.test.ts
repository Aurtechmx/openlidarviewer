/**
 * contourStudioAnchorRefresh.test.ts: the Contour Studio's GeoJSON tooltip and
 * the reason line under its exports follow the anchor step after the layers
 * change. A run lands with the active-scan step; hiding the scan analysed and
 * then closing it repaints both with the step that works in that state.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { defaultContourShapeStyle } from '../src/terrain/contour/contourShapeStyle';
import { mountContourStudio, refreshContourStudioRefusals } from '../src/ui/contourStudioMount';
import { LONLAT_ANCHOR_NOT_ANALYSED, LONLAT_ANCHOR_HIDDEN, LONLAT_ANCHOR_CLOSED } from '../src/export/lonLatMapper';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(() => { installLiveFakeDom(); });

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let j = 0; j < 60; j++) for (let i = 0; i < 60; i++) {
    const x = i / 2, y = j / 2;
    pts.push({ x, y, z: 5 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 120) });
  }
  return pts;
}
const result = contoursFromCore(computeTerrainCore(hill(), { cellSizeM: 1, crs: 'EPSG:32610' }), { intervalM: 1, shapeStyle: defaultContourShapeStyle });
const ctx = { streaming: false, crsProjected: true, verticalUnitsKnown: true, verticalUnitToMetres: 1, verticalUnitLabel: 'm', precision: null };

function studio(): FakeEl {
  const deliverableHost = document.createElement('div') as unknown as FakeEl;
  Object.assign(deliverableHost, { prepend: (n: FakeEl) => deliverableHost.append(n) });
  mountContourStudio({
    result, ctx, launcherHost: document.createElement('div'), deliverableHost: deliverableHost as unknown as HTMLElement,
    onLaunch: () => {}, onExport: () => {}, lonLatRefused: { reason: LONLAT_ANCHOR_NOT_ANALYSED },
  });
  return deliverableHost;
}
const geojsonTitle = (h: FakeEl): string | null | undefined => {
  const b = h.findAll((e) => e.hasClass('olv-cs-export-btn')).find((e) => e.textContent === 'GeoJSON');
  return (b as unknown as { title?: string } | undefined)?.title ?? b?.getAttribute('title');
};
const notes = (h: FakeEl): string[] => h.findAll((e) => e.hasClass('olv-cs-export-refusal')).map((e) => e.textContent ?? '');

describe('the Studio GeoJSON reason after the layers change', () => {
  it('names the hidden step once the scan analysed is hidden, and the reopen step once it is closed', () => {
    const h = studio();
    expect(geojsonTitle(h)).toBe(LONLAT_ANCHOR_NOT_ANALYSED);
    expect(notes(h)).toEqual([LONLAT_ANCHOR_NOT_ANALYSED]);

    refreshContourStudioRefusals(result, () => ({ reason: LONLAT_ANCHOR_HIDDEN }));
    expect(geojsonTitle(h)).toBe(LONLAT_ANCHOR_HIDDEN);
    expect(notes(h)).toEqual([LONLAT_ANCHOR_HIDDEN]);

    refreshContourStudioRefusals(result, () => ({ reason: LONLAT_ANCHOR_CLOSED }));
    expect(geojsonTitle(h)).toBe(LONLAT_ANCHOR_CLOSED);
    expect(notes(h)).toEqual([LONLAT_ANCHOR_CLOSED]);
  });

  it('enables GeoJSON when the frame converts again, and leaves a result with no Studio alone', () => {
    const h = studio();
    refreshContourStudioRefusals(result, () => null);
    expect(geojsonTitle(h)).toBe('Export the contour lines as GeoJSON.');
    expect(notes(h)).toEqual([]);
    let asked = false;
    refreshContourStudioRefusals({ ...result }, () => { asked = true; return null; });
    expect(asked).toBe(false);
  });
});
