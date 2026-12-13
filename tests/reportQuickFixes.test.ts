/**
 * Report figures that must read the way the panel reads them: one unit along a
 * profile's station list, the panel's grade format, and a loaded share that
 * never claims a full or an empty load it does not have.
 */
import { describe, expect, it } from 'vitest';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { loadedPercent } from '../src/report/ReportMetadataSection';
import { formatGrade } from '../src/render/measure/format';

function profile(a: Vec3, b: Vec3): Measurement {
  return { id: 'p', kind: 'profile', name: '', points: [a, b] } as Measurement;
}

describe('profile station list', () => {
  it('holds one unit from station 0 to the end', () => {
    const row = buildMeasurementRows([profile([0, 0, 0], [20, 0, 1])], 'metric', 1, [0, 0, 1], 1, true)[0];
    const line = row.profileExtras!.stations;
    expect(line.startsWith('0.00 m')).toBe(true);
    expect(line).not.toContain('cm');
    expect(line.split(' · ').every((s) => s.endsWith(' m'))).toBe(true);
  });

  it('does not switch to km partway along a long section', () => {
    const row = buildMeasurementRows([profile([0, 0, 0], [2400, 0, 10])], 'metric', 1, [0, 0, 1], 1, true)[0];
    const line = row.profileExtras!.stations;
    expect(line).not.toContain('km');
    expect(line).not.toContain('cm');
  });
});

describe('grade', () => {
  it('the report summary uses the panel formatter', () => {
    const row = buildMeasurementRows([profile([0, 0, 0], [20, 0, 2.47])], 'metric', 1, [0, 0, 1], 1, true)[0];
    expect(row.profileExtras!.summary).toContain(`${formatGrade(12.35)} grade`);
  });
});

describe('loaded share', () => {
  it('rounds a partial load but never to 100 or 0', () => {
    expect(loadedPercent(4_200_000, 15_700_000)).toBe('27');
    expect(loadedPercent(996, 1000)).toBe('99');
    expect(loadedPercent(3, 1000)).toBe('<1');
    expect(loadedPercent(5, 1000)).toBe('1');
    expect(loadedPercent(1000, 1000)).toBe('100');
  });
});
