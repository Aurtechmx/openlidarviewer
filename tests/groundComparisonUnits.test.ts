/**
 * The ground comparison reads in the Measurements panel's unit system: metres,
 * feet, or US survey feet on a scan whose heights are in them. A 1 US ft
 * difference on a US ft scan reads "+1.00 US ft"; the CSV columns name the unit.
 */
import { describe, it, expect } from 'vitest';
import {
  groundComparisonCsv, groundComparisonLegend, groundComparisonRows, groundReading, groundReadingAt,
  type GroundComparison,
} from '../src/render/measure/groundComparisonDisplay';
import { groundComparisonNoteRows } from '../src/render/measure/profileSheetGround';

const US_FT = 1200 / 3937;

const comparison = (over: Partial<GroundComparison> = {}): GroundComparison => ({
  chainage: Float64Array.from([0.5, 1.5]), firstEdge: 0, lineLength: 2,
  publisher: Float64Array.from([100, 100]), olv: Float64Array.from([101, 100.5]),
  verticalToMetres: US_FT, horizontalToMetres: US_FT, scanName: 'tile.laz', provider: null, cellSize: 1, aggregation: 'median',
  settings: { maxWindowCells: 8, slope: 0.2, elevationThresholdM: 0.5 * US_FT },
  margin: 10, returns: 100, publisherReturns: 60, olvReturns: 70, withheldExcluded: 2, ...over,
});

const usFt = { system: 'imperial', foot: 'us' } as const;

describe('ground comparison units', () => {
  it('reads a difference in the panel system', () => {
    expect(groundReading(100, 101, US_FT, usFt)).toBe('+1.00 US ft');
    expect(groundReading(100, 101, 0.3048, { system: 'imperial' })).toBe('+1.00 ft');
    expect(groundReading(100, 101, US_FT)).toBe('+0.30 m');
    expect(groundReadingAt(comparison(), 0.5, usFt)).toBe('OLV minus publisher +1.00 US ft');
  });

  it('writes the rows, the legend and the sheet notes in US survey feet', () => {
    const c = comparison();
    const rows = groundComparisonRows(c, usFt);
    expect(rows[0]!.value).toBe('+0.50 US ft to +1.00 US ft at 2 of 2 stations');
    expect(rows[1]!.label).toBe('0.0 to 2.0 US ft');
    expect(rows.find((r) => r.label === 'Both methods')!.value).toContain('10.00 US ft around the line');
    expect(rows.find((r) => r.label === 'OLV ground')!.value).toContain('cell 1.00 US ft');
    expect(groundComparisonLegend(c, 200, usFt).caption).toBe('OLV minus publisher: +0.50 US ft to +1.00 US ft at 2 of 2 stations');
    expect(groundComparisonNoteRows(c, usFt)[0]!.value).toBe('+0.50 US ft to +1.00 US ft at 2 of 2 stations');
    expect(groundComparisonRows(c)[0]!.value).toBe('+0.15 m to +0.30 m at 2 of 2 stations');
  });

  it('names the CSV unit and writes its figures in it', () => {
    const [head, first] = groundComparisonCsv(comparison(), usFt).split('\n');
    expect(head).toBe('chainage_us_ft,publisher_height_us_ft,olv_height_us_ft,olv_minus_publisher_us_ft,reading');
    expect(first).toBe('0.500000,100.000000,101.000000,1.000000,+1.00 US ft');
    expect(groundComparisonCsv(comparison()).split('\n')[0]).toBe('chainage_m,publisher_height_m,olv_height_m,olv_minus_publisher_m,reading');
  });
});
