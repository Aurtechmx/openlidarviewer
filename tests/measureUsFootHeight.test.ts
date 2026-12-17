/**
 * An imperial height on a US survey foot scan reads in the scan's own foot
 * and names it, in the live readout and in the report. A 5,000 US ft rise is
 * 1524.003048 m; in the international foot it would print 5000.01 ft.
 * International-foot and metre scans read as before.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import type { Measurement } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;

type Headline = { _headlineText(m: unknown): string };

async function controller(h: number, v: number, system: 'imperial' | 'metric'): Promise<Headline> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const c = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  c.setContext({ worldUp: [0, 0, 1], origin: null });
  c.setCrsKnown(true);
  c.setUnitToMetres(h);
  if (v !== h) {
    c.setVerticalUnitToMetres(v);
    c.setVerticalUnitKnown(true);
  }
  c.setUnitSystem(system);
  return c as unknown as Headline;
}

const height = (rise: number) => ({ id: 'h', kind: 'height', name: 'H', points: [[0, 0, 0], [0, 0, rise]] });

describe('US survey foot heights', () => {
  it('reads a 5,000 US ft height as 5000.00 US ft', async () => {
    expect((await controller(US_FT, US_FT, 'imperial'))._headlineText(height(5000))).toBe('5000.00 US ft');
  });

  it('reads an international-foot height as before', async () => {
    expect((await controller(0.3048, 0.3048, 'imperial'))._headlineText(height(5000))).toBe('5000.00 ft');
  });

  it('reads a metre height as before', async () => {
    expect((await controller(1, 1, 'imperial'))._headlineText(height(1524))).toBe('5000.00 ft');
    expect((await controller(1, 1, 'metric'))._headlineText(height(1524))).toBe('1.5240 km');
  });

  it('picks the foot from the height unit on a compound CRS', async () => {
    expect((await controller(1, US_FT, 'imperial'))._headlineText(height(5000))).toBe('5000.00 US ft');
    expect((await controller(US_FT, 0.3048, 'imperial'))._headlineText(height(5000))).toBe('5000.00 ft');
  });

  it('prints the report height in the scan foot', () => {
    const m = height(5000) as unknown as Measurement;
    expect(buildMeasurementRows([m], 'imperial', US_FT)[0]!.value).toBe('5000.00 US ft');
    expect(buildMeasurementRows([m], 'imperial', 0.3048)[0]!.value).toBe('5000.00 ft');
    expect(buildMeasurementRows([height(1524) as unknown as Measurement], 'imperial', 1)[0]!.value).toBe('5000.00 ft');
    expect(buildMeasurementRows([height(1524) as unknown as Measurement], 'metric', 1)[0]!.value).toBe('1.5240 km');
  });
});
