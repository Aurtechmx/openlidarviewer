/**
 * The panel's grade rows say what they are taken over, in the sheet's words,
 * and carry the sheet's figure over 10 m or more when the sheet prints it.
 */
import { describe, it, expect } from 'vitest';
import type { ProfileChartSample } from '../src/render/measure/types';
import { computeProfileSummary, formatStation, profileSummaryRows } from '../src/render/measure/profileSummary';
import { steepestGradeOverBase } from '../src/render/measure/profileSheetLayout';

/** Stations 0.5 m apart on a 9.5% slope, with one noisy station near the middle. */
function slope(lengthM: number): ProfileChartSample[] {
  const out: ProfileChartSample[] = [];
  for (let d = 0; d <= lengthM + 1e-9; d += 0.5) {
    out.push({ distance: d, height: 100 + 0.095 * d + (Math.abs(d - 4) < 1e-9 ? 0.04 : 0), count: 20 });
  }
  return out;
}

const rowsOf = (samples: ProfileChartSample[]) =>
  new Map(profileSummaryRows(computeProfileSummary(samples), 'metric', 'orthometric').map((r) => [r.label, r]));

describe('profile panel grade rows', () => {
  it('say the max grade and steepest section are over one station pair', () => {
    const rows = rowsOf(slope(20));
    expect(rows.get('Max grade')?.note).toBe(
      'Grade over one station pair of 0.50 m, sensitive to canopy and noise. ' +
        'Neighbouring pairs can read very differently; it is not a measure of buildability.',
    );
    expect(rows.get('Steepest section')?.note).toBe('Grade over one station pair of 0.50 m.');
  });

  it('show the grade over 10 m or more, the same figure the sheet prints', () => {
    const samples = slope(20);
    const rows = rowsOf(samples);
    const row = rows.get('Max grade over 10.00 m or more');
    expect(row).toBeDefined();
    const base = steepestGradeOverBase(samples.map((s) => ({ chainage: s.distance, height: s.height })), 10)!;
    expect(row!.value).toBe(
      `${(base.grade * 100).toFixed(2)}% (${formatStation(base.fromChainage, 'metric')} → ${formatStation(base.toChainage, 'metric')}, ${(base.toChainage - base.fromChainage).toFixed(2)} m)`,
    );
    expect(row!.note).toBe(
      'Steepest grade between sampled stations at least 10.00 m apart, with no gap station between them. ' +
        'Less sensitive to single-station noise than the pair figure.',
    );
  });

  it('leave out the 10 m row on a profile shorter than 10 m, as the sheet does', () => {
    const rows = rowsOf(slope(8));
    expect([...rows.keys()].some((l) => l.startsWith('Max grade over'))).toBe(false);
    expect(rows.get('Max grade')?.note).toContain('one station pair');
  });
});
