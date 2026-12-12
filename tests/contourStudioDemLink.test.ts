/**
 * contourStudioDemLink.test.ts
 *
 * A blocked Contour Studio card links to the DEM package in Export, which
 * needs no contours. The link is offered only where it leads somewhere: the
 * scan has a surface to package (the test that enables the DEM row in
 * Export), and something here opens Export (the results shelf listens).
 * A press that opens nothing says so instead of doing nothing.
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { computeTerrainCore, contoursFromCore, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { defaultContourShapeStyle } from '../src/terrain/contour/contourShapeStyle';
import { demPackageAvailable, mountContourStudio } from '../src/ui/contourStudioMount';
import { DEM_EXPORT_NOT_OPENED } from '../src/ui/contourStudioLauncher';
import { onOpenExportRequest } from '../src/app/results/openExportRequest';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(() => {
  installLiveFakeDom();
});

let stopListening: (() => void) | null = null;
afterEach(() => {
  stopListening?.();
  stopListening = null;
});

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let j = 0; j < 60; j++) for (let i = 0; i < 60; i++) {
    const x = i / 2, y = j / 2;
    pts.push({ x, y, z: 5 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 120) });
  }
  return pts;
}

const base = contoursFromCore(computeTerrainCore(hill(), { cellSizeM: 1, crs: 'EPSG:32610' }), {
  intervalM: 1, shapeStyle: defaultContourShapeStyle,
});
const ctx = { streaming: false, crsProjected: true, verticalUnitsKnown: true, verticalUnitToMetres: 1, verticalUnitLabel: 'm', precision: null };

/** A surface the quality gate blocked: contours are refused, the DEM package is not. */
const gateBlocked: AnalyseContoursResult = { ...base, quality: { ...base.quality, readiness: 'blocked', reasons: ['The surface failed the quality gate.'] } };

/** No covered cell and no measured top: nothing for the DEM package to write. */
const noSurface: AnalyseContoursResult = {
  ...base,
  cellStatusTally: { ...base.cellStatusTally, measured: 0, interpolated: 0, lowConfidence: 0, edgeRisk: 0, empty: base.cellStatusTally.total },
  dtm: { ...base.dtm, coverage: new Uint8Array(base.dtm.coverage.length) },
  surface: { ...base.surface, dsm: { ...base.surface.dsm, coveredCells: 0 } },
};

function card(result: AnalyseContoursResult): FakeEl {
  const launcherHost = document.createElement('div') as unknown as FakeEl;
  const deliverableHost = Object.assign(document.createElement('div'), { querySelector: () => null, prepend: () => {} });
  mountContourStudio({ result, ctx, launcherHost: launcherHost as unknown as HTMLElement, deliverableHost, onLaunch: () => {} });
  const c = launcherHost.children[0];
  expect(c?.hasClass('is-unavailable')).toBe(true);
  return c!;
}
const demLink = (c: FakeEl): FakeEl | undefined => c.find((e) => e.hasClass('olv-contour-launcher-dem'));

describe('the DEM link on a blocked Contour Studio card', () => {
  it('is offered when the surface exists and Export can be opened, and asks for the DEM package', () => {
    const asked: string[] = [];
    stopListening = onOpenExportRequest((p) => { asked.push(p); });
    expect(demPackageAvailable(gateBlocked)).toBe(true);
    const link = demLink(card(gateBlocked));
    expect(link).toBeDefined();
    link!.fire('click');
    expect(asked).toEqual(['terrain-dem']);
  });

  it('is not offered when there is no surface, where the DEM row in Export is off too', () => {
    stopListening = onOpenExportRequest(() => {});
    expect(demPackageAvailable(noSurface)).toBe(false);
    expect(demLink(card(noSurface))).toBeUndefined();
  });

  it('is not offered when nothing here opens Export', () => {
    expect(demLink(card(gateBlocked))).toBeUndefined();
  });

  it('says so when Export did not open by the time it is pressed', () => {
    stopListening = onOpenExportRequest(() => {});
    const c = card(gateBlocked);
    stopListening();
    stopListening = null;
    const link = demLink(c)!;
    link.fire('click');
    expect(link.disabled).toBe(true);
    expect(c.find((e) => e.hasClass('olv-contour-launcher-dem-note'))?.ownText).toBe(DEM_EXPORT_NOT_OPENED);
  });
});
