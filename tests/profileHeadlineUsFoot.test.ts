/**
 * A profile headline on a US survey foot scan reads in that foot, as the
 * profile's chart and station table do. A line 5000 US ft long with a 100 US ft
 * drop is 5001.00 US ft in 3D (sqrt(5000^2 + 100^2) = 5000.9999); in the
 * international foot the same line is 5001.01 ft.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { formatLengthsInSharedUnit, formatProfileHeadline } from '../src/render/measure/format';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;

describe('profile headline on a US survey foot scan', () => {
  it('shares one US ft unit across the line', () => {
    expect(formatLengthsInSharedUnit([5000 * US_FT, 100 * US_FT], 'imperial', 'us')).toEqual(['5000.00 US ft', '100.00 US ft']);
    expect(formatLengthsInSharedUnit([5000 * US_FT, 100 * US_FT], 'imperial')).toEqual(['5000.01 ft', '100.00 ft']);
    expect(formatLengthsInSharedUnit([0.5 * US_FT], 'imperial', 'us')).toEqual(['0.5000 US ft']);
    expect(formatLengthsInSharedUnit([0.1524], 'imperial')).toEqual(['6.0000 in']);
  });

  it('writes the headline in US survey feet only when asked', () => {
    expect(formatProfileHeadline(5000 * US_FT, -100 * US_FT, -2, 'imperial', undefined, 'us')).toBe('3D 5000.00 US ft  · Δh −100.00 US ft  · −2.00%');
    expect(formatProfileHeadline(5000 * US_FT, -100 * US_FT, -2, 'metric', undefined, 'us')).toBe('3D 1524.00 m  · Δh −30.48 m  · −2.00%');
  });

  it('reads the controller headline and note in the scan foot', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const make = (f: number) => {
      const c = new MeasureController({
        onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
      } as unknown as ConstructorParameters<typeof MeasureController>[0]);
      c.setContext({ worldUp: [0, 0, 1], origin: null });
      c.setCrsKnown(true);
      c.setUnitToMetres(f);
      c.setUnitSystem('imperial');
      return c as unknown as { _headlineText(m: unknown): string; _profileNote(m: unknown): string };
    };
    const m = { id: 'p', kind: 'profile', points: [[0, 0, 100], [5000, 0, 0]] };
    expect(make(US_FT)._headlineText(m)).toBe('3D 5001.00 US ft  · Δh −100.00 US ft  · −2.00%');
    expect(make(US_FT)._profileNote(m)).toBe('Between the picked points · horizontal 5000.00 US ft');
    expect(make(0.3048)._headlineText(m)).toBe('3D 5001.00 ft  · Δh −100.00 ft  · −2.00%');
  });
});

describe('report profile rows on a US survey foot scan', () => {
  it('writes the row, the summary and the stations in US survey feet', async () => {
    const { buildMeasurementRows } = await import('../src/report/ReportMeasurementSection');
    const p = { id: 'p', kind: 'profile', name: 'Section', points: [[0, 0, 100], [5000, 0, 0]] } as never;
    const [us] = buildMeasurementRows([p], 'imperial', US_FT, [0, 0, 1], US_FT);
    expect(us!.value).toBe('5001.00 US ft');
    expect(us!.profileExtras!.summary).toContain('Horizontal 5000.00 US ft · 3D 5001.00 US ft · Δh −100.00 US ft');
    expect(us!.profileExtras!.stations).toContain('US ft');
    expect(us!.profileExtras!.stations).not.toMatch(/\d ft/);
    expect(us!.profileExtras!.stationInterval).toContain('US ft');
    const [intl] = buildMeasurementRows([p], 'imperial', 0.3048, [0, 0, 1], 0.3048);
    expect(intl!.value).toBe('5001.00 ft');
    expect(intl!.profileExtras!.stations).not.toContain('US ft');
  });
});
