/**
 * An imperial elevation on a US survey foot scan reads in the scan's own foot
 * and names it. Expected values: 606.228 m x 3937/1200 = 1988.933 US ft
 * (prints 1988.93); in the international foot 606.228 / 0.3048 = 1988.937
 * (prints 1988.94), which the readout must not show as plain "ft".
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { formatElevation, isUsSurveyFoot } from '../src/render/measure/format';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;

describe('US survey foot elevations', () => {
  it('formats an elevation in the named foot', () => {
    expect(formatElevation(606.228, 'imperial', 'us')).toBe('1988.93 US ft');
    expect(formatElevation(606.228, 'imperial')).toBe('1988.94 ft');
    expect(formatElevation(606.228, 'metric', 'us')).toBe('606.23 m');
  });

  it('recognises the US survey foot factor only', () => {
    expect(isUsSurveyFoot(US_FT)).toBe(true);
    expect(isUsSurveyFoot(0.3048006096)).toBe(true);
    expect(isUsSurveyFoot(0.3048)).toBe(false);
    expect(isUsSurveyFoot(1)).toBe(false);
    expect(isUsSurveyFoot(null)).toBe(false);
  });

  it('reads the volume base level in US survey feet on a US foot scan', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const make = (unitToMetres: number) => {
      const c = new MeasureController({
        onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
      } as unknown as ConstructorParameters<typeof MeasureController>[0]);
      c.setContext({ worldUp: [0, 0, 1], origin: null });
      c.setCrsKnown(true);
      c.setUnitToMetres(unitToMetres);
      c.setUnitSystem('imperial');
      return c as unknown as { _volumeBaseLevel(m: unknown): string | undefined };
    };
    const m = (f: number) => ({ id: 'v', kind: 'volume', points: [], volume: { referenceZ: 606.228 / f } });
    expect(make(US_FT)._volumeBaseLevel(m(US_FT))).toContain('1988.93 US ft');
    expect(make(0.3048)._volumeBaseLevel(m(0.3048))).toContain('1988.94 ft');
  });

  it('picks the foot from the height unit on a compound CRS', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const make = (h: number, v: number) => {
      const c = new MeasureController({
        onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
      } as unknown as ConstructorParameters<typeof MeasureController>[0]);
      c.setContext({ worldUp: [0, 0, 1], origin: null });
      c.setCrsKnown(true);
      c.setUnitToMetres(h);
      c.setVerticalUnitToMetres(v);
      c.setVerticalUnitKnown(true);
      c.setUnitSystem('imperial');
      return c as unknown as { _volumeBaseLevel(m: unknown): string | undefined };
    };
    const m = (v: number) => ({ id: 'v', kind: 'volume', points: [], volume: { referenceZ: 606.228 / v } });
    // US-ft eastings over international-foot heights (EPSG:2229 + EPSG:8228).
    const intlHeights = make(US_FT, 0.3048)._volumeBaseLevel(m(0.3048));
    expect(intlHeights).toContain('1988.94 ft');
    expect(intlHeights).not.toContain('US ft');
    // Metre eastings over US-ft heights (EPSG:6346 + EPSG:6360).
    expect(make(1, US_FT)._volumeBaseLevel(m(US_FT))).toContain('1988.93 US ft');
  });
});
