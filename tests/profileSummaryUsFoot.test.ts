/**
 * The profile summary's Highest and Lowest rows on a US survey foot scan read
 * in the scan's own foot, as the volume base level does. Expected values:
 * 606.228 m x 3937/1200 = 1988.933 US ft (prints 1988.93); in the
 * international foot 606.228 / 0.3048 = 1988.937 (prints 1988.94).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: vi.fn() }));

import { profileSummaryRows, profileStationRows, computeProfileSummary } from '../src/render/measure/profileSummary';
import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import type { ProfileChartSample } from '../src/render/measure/types';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;
const CHART: ProfileChartSample[] = [
  { distance: 0, height: 600, count: 5 },
  { distance: 10, height: 606.228, count: 8 },
  { distance: 20, height: 603, count: 3 },
];
const value = (rows: ReturnType<typeof profileSummaryRows>, label: string): string => rows.find((r) => r.label === label)!.value;

describe('profile summary elevations on a US survey foot scan', () => {
  it('the rows read in the foot they are given', () => {
    const s = computeProfileSummary(CHART);
    const us = profileSummaryRows(s, 'imperial', 'orthometric', 'us');
    expect(value(us, 'Highest elevation')).toMatch(/^1988\.93 US ft at /);
    expect(value(us, 'Lowest elevation')).toMatch(/^1968\.50 US ft at /);
    expect(value(profileSummaryRows(s, 'imperial', 'orthometric'), 'Highest elevation')).toMatch(/^1988\.94 ft at /);
    expect(value(profileSummaryRows(s, 'metric', 'orthometric', 'us'), 'Highest elevation')).toMatch(/^606\.23 m at /);
  });

  it('the Feet row names only the rows in US survey feet; the station table is international', () => {
    // The station table and the CSV share one row model in the international
    // foot: 606.228 / 0.3048 = 1988.937. Only Highest and Lowest use the US foot.
    const us = profileSummaryRows(computeProfileSummary(CHART), 'imperial', 'orthometric', 'us');
    expect(value(us, 'Feet')).toBe('international (1 ft = 0.3048 m), station table included; Highest and Lowest rows in US survey feet');
    expect(value(us, 'Feet')).not.toMatch(/; elevations in US survey feet/);
    expect(profileStationRows(CHART, 'imperial')[1]!.elevation).toBe('1988.937');
    expect(value(profileSummaryRows(computeProfileSummary(CHART), 'imperial', 'orthometric'), 'Feet')).toBe('international (1 ft = 0.3048 m)');
  });

  it('the controller states the scan foot on a profile summary', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const make = (h: number, v?: number) => {
      const c = new MeasureController({ onExit: () => {}, getPickRay: () => null, getPointAt: () => null } as unknown as ConstructorParameters<typeof MeasureController>[0]);
      c.setContext({ worldUp: [0, 0, 1], origin: null });
      c.setCrsKnown(true);
      c.setUnitToMetres(h);
      if (v !== undefined) { c.setVerticalUnitToMetres(v); c.setVerticalUnitKnown(true); }
      c.setUnitSystem('imperial');
      return c as unknown as { _summaryOf(m: unknown): MeasurementSummary };
    };
    const m = { id: 'p', kind: 'profile', name: 'P', points: [[0, 0, 0], [20, 0, 0]] };
    expect(make(US_FT)._summaryOf(m).profileFoot).toBe('us');
    expect(make(0.3048)._summaryOf(m).profileFoot).toBe('intl');
    // US-ft eastings over international-foot heights: the height unit decides.
    expect(make(US_FT, 0.3048)._summaryOf(m).profileFoot).toBe('intl');
  });

  it('the Measure panel prints US ft for the extremes of a US foot profile', () => {
    const summary: MeasurementSummary = {
      id: 'p1', kind: 'profile', name: 'Section A', value: '65.62 ft',
      profileChart: CHART, profileDatumKnown: true, profileFoot: 'us',
    };
    const panel = new MeasurePanel({
      onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {},
      getUnitSystem: () => 'imperial',
      getProfileExportContext: () => ({ crs: 'EPSG:2229', verticalDatum: 'NAVD88' }),
    });
    panel.update([summary]);
    const root = panel.element as unknown as FakeEl;
    const dd = root.querySelectorAll('dd.olv-mp-summary-value').map((d) => d.textContent);
    expect(dd.some((t) => t.startsWith('1988.93 US ft at '))).toBe(true);
    expect(dd.some((t) => t.startsWith('1968.50 US ft at '))).toBe(true);
  });
});
