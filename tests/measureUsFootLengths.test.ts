/**
 * On a scan whose horizontal and height units are both US survey feet,
 * distances, areas and volumes read in US survey feet, at every size. A
 * 7000 US ft line is "7000.00 US ft", never miles; a scan in the international
 * foot keeps ft, in and mi.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { formatArea, formatLength, formatVolume } from '../src/render/measure/format';
import { breakdownParts } from '../src/ui/measureBreakdownRow';
import { formatChainResult } from '../src/render/measure/measurementChains';
import { formatAngle, formatGrade, formatLengthInBandOf } from '../src/render/measure/format';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;
const FT = 0.3048;

describe('formatters in the US survey foot', () => {
  it('keeps lengths in US ft at every size', () => {
    expect(formatLength(0.5 * US_FT, 'imperial', 'us')).toBe('0.5000 US ft');
    expect(formatLength(7000 * US_FT, 'imperial', 'us')).toBe('7000.00 US ft');
    expect(formatLength(0.5 * FT, 'imperial')).toBe('6.0000 in');
    expect(formatLength(7000 * FT, 'imperial')).toBe('1.3258 mi');
  });

  it('labels areas and volumes in US survey units', () => {
    expect(formatArea(12.5 * US_FT ** 2, 'imperial', 'us')).toBe('12.500 US ft²');
    expect(formatArea(50000 * US_FT ** 2, 'imperial', 'us')).toBe('1.1478 US survey acre');
    expect(formatVolume(10 * US_FT ** 3, 'imperial', 'us')).toBe('10.000 US ft³');
    expect(formatVolume(2700 * US_FT ** 3, 'imperial', 'us')).toBe('100.00 US yd³');
    expect(formatArea(12.5 * FT ** 2, 'imperial')).toBe('12.500 ft²');
    expect(formatVolume(2700 * FT ** 3, 'imperial')).toBe('100.00 yd³');
  });
});

describe('panel lines in the US survey foot', () => {
  const fmt = { formatLength, formatLengthInBandOf, formatArea, formatGrade, formatAngle };

  it('writes the breakdown in the summary foot', () => {
    const line = { horizontalM: 100 * US_FT, verticalM: 10 * US_FT, length3dM: Math.hypot(100, 10) * US_FT, gradePercent: 10, gradeAngleDeg: 5.7 };
    const us = breakdownParts({ kind: 'distance', lineMetrics: line as never, lengthFoot: 'us' }, 'imperial', fmt)!;
    expect(us.text).toContain('Run 100.00 US ft · Rise 10.000 US ft');
    const intl = breakdownParts({ kind: 'distance', lineMetrics: line as never }, 'imperial', fmt)!;
    expect(intl.text).not.toContain('US ft');
    const area = { horizontalM2: 12.5 * US_FT ** 2, planarM2: 12.5 * US_FT ** 2, perimeterM: 14 * US_FT, vertexCount: 4 };
    expect(breakdownParts({ kind: 'area', areaMetrics: area as never, lengthFoot: 'us' }, 'imperial', fmt)!.text)
      .toBe('Horizontal 12.500 US ft² · Plane 12.500 US ft² · Perimeter 14.000 US ft · 4 vertices');
  });

  it('writes a chain total in the foot it is given', () => {
    const r = { value: 7000 * US_FT, unit: 'm', contributingCount: 2, totalCount: 2, operation: 'sum', dimension: 'length' } as never;
    expect(formatChainResult(r, 'imperial', 'us')).toBe('7000.00 US ft');
    expect(formatChainResult(r, 'imperial')).toMatch(/ mi$/);
  });

  it('reads the controller distance, area and summary foot from both axes', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const make = (h: number, v: number) => {
      const c = new MeasureController({
        onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
      } as unknown as ConstructorParameters<typeof MeasureController>[0]);
      c.setContext({ worldUp: [0, 0, 1], origin: null });
      c.setCrsKnown(true);
      c.setUnitToMetres(h);
      c.setVerticalUnitToMetres(v);
      c.setUnitSystem('imperial');
      return c as unknown as { _headlineText(m: unknown): string; _lengthFoot(): string };
    };
    const d = { id: 'd', kind: 'distance', points: [[0, 0, 0], [7000, 0, 0]] };
    const a = { id: 'a', kind: 'area', points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] };
    expect(make(US_FT, US_FT)._headlineText(d)).toMatch(/^7000\.00 US ft/);
    expect(make(US_FT, US_FT)._headlineText(a)).toBe('100.00 US ft²');
    expect(make(US_FT, US_FT)._lengthFoot()).toBe('us');
    // Heights in another unit: the international foot.
    expect(make(US_FT, 1)._lengthFoot()).toBe('intl');
    expect(make(FT, FT)._headlineText(d)).toMatch(/^1\.3258 mi/);
  });
});

describe('report rows in the US survey foot', () => {
  it('writes a distance and an area in US survey feet', async () => {
    const { buildMeasurementRows } = await import('../src/report/ReportMeasurementSection');
    const d = { id: 'd', kind: 'distance', name: 'D', points: [[0, 0, 0], [7000, 0, 0]] } as never;
    const a = { id: 'a', kind: 'area', name: 'A', closed: true, points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] } as never;
    const [rd, ra] = buildMeasurementRows([d, a], 'imperial', US_FT, [0, 0, 1], US_FT);
    expect(rd!.value).toBe('7000.00 US ft');
    expect(ra!.value).toBe('100.00 US ft²');
    const [id] = buildMeasurementRows([d], 'imperial', FT, [0, 0, 1], FT);
    expect(id!.value).toMatch(/ mi$/);
  });
});
