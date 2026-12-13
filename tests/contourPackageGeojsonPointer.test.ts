import { describe, expect, it } from 'vitest';
import { geojsonPointer } from '../src/terrain/export/contourDeliverableBuild';
import { LONLAT_LOCAL_FRAME, LONLAT_NO_CRS, LONLAT_SHARED_FRAME, LONLAT_UNSUPPORTED_CRS } from '../src/export/lonLatMapper';

describe('Complete (ZIP) README pointer for a left-out lon/lat GeoJSON', () => {
  it('does not name a source-CRS GeoJSON for a scan with no coordinate system', () => {
    const s = geojsonPointer(LONLAT_NO_CRS, false);
    expect(s).not.toMatch(/source-CRS/);
    expect(s).toMatch(/own coordinates, with no CRS/);
  });
  it('names the local frame for a declared local frame', () => {
    expect(geojsonPointer(LONLAT_LOCAL_FRAME, false)).toBe("The contours are in the GeoJSON in the scan's local frame.");
  });
  it('names the local-frame GeoJSON for a shared project frame', () => {
    expect(geojsonPointer(LONLAT_SHARED_FRAME, true)).toBe('The contours are in the local-frame GeoJSON.');
  });
  it('keeps the source-CRS pointer for a CRS with no conversion', () => {
    expect(geojsonPointer(LONLAT_UNSUPPORTED_CRS, false)).toBe('The contours are in the source-CRS GeoJSON.');
  });
});
