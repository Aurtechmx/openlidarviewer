/**
 * A footprint share printed next to a limit never reads as the limit while
 * the verdict treats it as past it. A share past the 25% or 50% interpolated
 * limit, or past the lasso grid's 90% and 60% inside the scan (10% and 40%
 * outside), that would round onto the limit prints one decimal, or the limit
 * with ">" when one decimal still rounds onto it. A share at the limit, or on
 * the limit's own side, prints as before.
 */
import { describe, expect, it } from 'vitest';
import { checkedVolumeRecord } from '../src/render/measure/volumeRecordCheck';
import { volumeCaveatClauses } from '../src/render/measure/format';
import {
  interpolatedPreviewReason,
  interpolatedSharePercent,
  interpolationVerdict,
  outsideSharePercent,
} from '../src/render/measure/volumeSupportRules';
import { measurementsToFindings } from '../src/export/measurementReport';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import type { Measurement, Vec3, VolumeRecord } from '../src/render/measure/types';

const UP: Vec3 = [0, 0, 1];
const RING: Vec3[] = [[0, 0, 0], [4, 0, 0], [8, 6, 0], [0, 6, 0]];
const CUT_FILL = methodTag(methodRef('olv.volume.stockpile'));

const rec = (extra: Partial<VolumeRecord>): VolumeRecord => ({
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: CUT_FILL, ...extra,
});

describe('the 50% withhold limit', () => {
  it.each([
    [0.502, '50.2%'], [0.5004, '>50%'], [0.5049, '50.5%'], [0.506, '51%'], [0.62, '62%'],
  ])('%s withheld prints %s', (x, pct) => {
    const v = interpolationVerdict(x);
    expect(v.verdict).toBe('withheld');
    expect(v.reason).toBe(`${pct} of the footprint interpolated, above the 50% limit`);
  });

  it('at the limit and just below it the share is not withheld and reads as 50%', () => {
    expect(interpolationVerdict(0.5).verdict).toBe('low-confidence');
    expect(interpolatedSharePercent(0.5)).toBe('50%');
    expect(interpolatedSharePercent(0.4996)).toBe('50%');
  });
});

describe('the 25% low-confidence limit', () => {
  it.each([
    [0.252, '25.2%'], [0.2504, '>25%'], [0.254, '25.4%'], [0.256, '26%'],
  ])('%s low confidence prints %s', (x, pct) => {
    expect(interpolationVerdict(x).verdict).toBe('low-confidence');
    expect(interpolatedPreviewReason(x)).toBe(`${pct} interpolated, low confidence`);
    expect(volumeCaveatClauses(rec({ interpolatedFraction: x }))).toEqual([`${pct} interpolated (low confidence)`]);
  });

  it('at the limit and just below it the share is not low confidence and reads as 25%', () => {
    for (const x of [0.25, 0.2496]) {
      expect(interpolationVerdict(x).verdict).toBe('ok');
      expect(volumeCaveatClauses(rec({ interpolatedFraction: x }))).toEqual(['25% interpolated']);
    }
  });
});

describe('the lasso grid limits of 90% and 60% inside the scan', () => {
  it.each([
    [0.102, '10.2%'], [0.1004, '>10%'], [0.402, '40.2%'], [0.4004, '>40%'],
  ])('%s outside prints %s', (x, pct) => {
    expect(outsideSharePercent(x)).toBe(pct);
    expect(volumeCaveatClauses(rec({ excludedFraction: x }))).toEqual([`${pct} outside scan, left out`]);
  });

  it('at the limit and on its side the share reads as the limit', () => {
    for (const [x, pct] of [[0.1, '10%'], [0.0996, '10%'], [0.4, '40%'], [0.3996, '40%']] as const) {
      expect(outsideSharePercent(x)).toBe(pct);
    }
  });

  it('a lasso record just past 90% inside is a preview and does not say 10% outside', () => {
    const grid = methodTag(methodRef('olv.volume.stockpile-area-grid'));
    const c = checkedVolumeRecord(rec({
      method: grid, gridAuthority: 'measured', coverageFraction: 0.8996, interpolatedFraction: 0, excludedFraction: 0.1004,
    }), RING, UP);
    expect(c.gridAuthority).toBe('preview');
    expect(volumeCaveatClauses(c).join(' · ')).toContain('>10% outside scan, left out');
    expect(volumeCaveatClauses(c).join(' · ')).not.toMatch(/(^|[^>.\d])10% outside/);
  });
});

describe('the report caveats', () => {
  const caveatText = (volume: VolumeRecord): string => {
    const measurements = [{ id: 'v', kind: 'volume', name: 'v', closed: true, points: RING, volume }] as unknown as Measurement[];
    return (measurementsToFindings(measurements, UP, 1)[0].caveats ?? []).join(' ');
  };

  it('prints the interpolated and outside shares against the limits it states', () => {
    const text = caveatText(rec({ coverageFraction: 0.646, interpolatedFraction: 0.252, excludedFraction: 0.102 }));
    expect(text).toContain('25.2% interpolated from neighbouring cells');
    expect(text).toContain('10.2% outside the scanned extent and left out');
    expect(text).toContain('Above 25% interpolated the volume is low-confidence');
  });

  it('a withheld figure gives the share past the limit', () => {
    const text = caveatText(rec({ coverageFraction: 0.398, interpolatedFraction: 0.502, excludedFraction: 0.1 }));
    expect(text).toContain('50.2% of the footprint interpolated, above the 50% limit');
    expect(text).not.toMatch(/(^|[^.\d])50% of the footprint interpolated/);
  });
});
