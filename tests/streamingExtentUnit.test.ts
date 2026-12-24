/**
 * streamingExtentUnit.test.ts — the Streaming panel's Extent row names its unit.
 *
 * On a foot COPC (EPSG:2992, international ft, heights in US survey ft) the row
 * printed "3426 × 4656 × 209" with no unit, directly above a Root node spacing
 * the panel had converted to metres. Read as metres, each side was about 3.28x
 * too large. The extent now follows the same unit gates as the spacing row and
 * the streaming scan report: metres when the frame states its units, source
 * units (said so) when it does not.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { extentRowFor } from '../src/ui/StreamingPanel';
import { crsFromEpsg, crsFromWkt } from '../src/io/crs';
import type { CrsInfo } from '../src/io/crs';
import { FakeEl, installPanelDom } from './support/streamingPanelDom';

beforeAll(installPanelDom);

/** Header spans of a COPC scan, in source feet. */
const W = 3425.94, D = 4655.51, H = 209.12;
const US_FT = 1200 / 3937;

const OREGON_FT: CrsInfo = {
  source: 'epsg', name: 'NAD83 / Oregon GIC Lambert (ft)', epsg: 2992,
  linearUnit: 'foot', linearUnitToMetres: 0.3048, isGeographic: false,
  verticalEpsg: 6360, verticalUnitToMetres: US_FT, verticalLinearUnit: 'us-survey-foot',
};

describe('extentRowFor', () => {
  it('converts a foot frame to metres and says so (1044 x 1419 x 63.7 m)', () => {
    const r = extentRowFor(W, D, H, OREGON_FT);
    // 3425.94 ft x 0.3048 = 1044.2 m; 4655.51 ft = 1419.0 m; 209.12 US ft = 63.74 m.
    expect(r.value).toBe('1044 × 1419 × 63.7 m');
    expect(r.title).toMatch(/metres/);
  });

  it('a metre frame reads in metres', () => {
    const utm: CrsInfo = { source: 'epsg', name: 'WGS 84 / UTM zone 10N', epsg: 32610, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalEpsg: 5703, verticalUnitToMetres: 1, verticalLinearUnit: 'metre' };
    expect(extentRowFor(250, 12.04, 18.26, utm).value).toBe('250 × 12.0 × 18.3 m');
  });

  it('no CRS: the extent stays in source units and says so, never "m"', () => {
    const r = extentRowFor(W, D, H, null);
    expect(r.value).toBe('3426 × 4656 × 209 (source units)');
    expect(r.value).not.toMatch(/\bm\b/);
  });

  it('a foot frame that declares no vertical unit converts the footprint and leaves the height in source units', () => {
    const noVertical: CrsInfo = { ...OREGON_FT, verticalEpsg: undefined, verticalUnitToMetres: undefined, verticalLinearUnit: undefined };
    const r = extentRowFor(W, D, H, noVertical);
    expect(r.value).toBe('1044 m × 1419 m × 209 source units (vertical unit not declared)');
  });
});

describe('the Extent tooltip gives the reason for each unit', () => {
  it('Web Mercator with a metre vertical datum: footprint refused as a grid, height in metres', () => {
    // EPT and COPC datasets are often published in EPSG:3857. The height
    // converts (NAVD88, metres) while the grid spans do not.
    const merc = crsFromEpsg(3857, { verticalEpsg: 5703 });
    const r = extentRowFor(W, D, H, merc);
    expect(r.value).toBe('3426 (source units) × 4656 (source units) × 209 m');
    expect(r.title).not.toMatch(/no declared vertical unit/);
    expect(r.title).toMatch(/Web Mercator/);
    expect(r.title).toMatch(/Height is in metres/);
  });

  it('a geocentric frame states metres yet keeps every span in source units, and says why', () => {
    const geoc = crsFromWkt('GEOCCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["metre",1],AXIS["Geocentric X",OTHER],AXIS["Geocentric Y",OTHER],AXIS["Geocentric Z",NORTH],AUTHORITY["EPSG","4978"]]');
    const r = extentRowFor(W, D, H, geoc);
    expect(r.value).toBe('3426 × 4656 × 209 (source units)');
    expect(r.title).not.toMatch(/states no unit/);
    expect(r.title).toMatch(/Geocentric/);
    expect(r.title).toMatch(/not a height/);
  });

  it('a foot frame with no vertical unit names that gap for the height only', () => {
    const r = extentRowFor(W, D, H, crsFromEpsg(2992));
    expect(r.title).toMatch(/Width and depth are in metres/);
    expect(r.title).toMatch(/no vertical unit is declared/);
  });

  it('an invalid declared vertical unit is named as invalid, not as missing', () => {
    const invalid: CrsInfo = { ...OREGON_FT, verticalUnitToMetres: 0 };
    const r = extentRowFor(W, D, H, invalid);
    expect(r.value).toBe('1044 m × 1419 m × 209 source units (declared vertical unit is invalid)');
    expect(r.title).toMatch(/declared vertical unit is invalid/);
    expect(r.title).not.toMatch(/no vertical unit is declared/);
  });
});

describe('the Streaming panel Extent row', () => {
  it('shows the foot scan in metres, matching the spacing row beneath it', async () => {
    const { StreamingPanel } = await import('../src/ui/StreamingPanel');
    const panel = new StreamingPanel({
      onColorMode() {}, onQuality() {}, onPauseToggle() {}, onClearCache() {}, onRetryMissing() {}, onGradeFullCloud() {}, onCancelGrade() {},
    });
    panel.setSummary({ fileName: 'survey.copc.laz', pointFormat: 6, sourcePoints: 10, width: W, depth: D, height: H, spacing: 36.371, octreeDepth: 2, nodeCount: 3, format: 'copc', crs: OREGON_FT });
    const root = panel.element as unknown as FakeEl;
    expect(root.findContaining('1044 × 1419 × 63.7 m')).toBeDefined();
    expect(root.findContaining('3426 × 4656 × 209')).toBeUndefined();
    expect(root.findContaining('11.09 m')).toBeDefined();
  });
});
