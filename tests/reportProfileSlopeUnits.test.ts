/**
 * The report's profile slope detail (Max / Min / Avg grade) must use the same
 * per-axis units as its summary line. On a compound CRS (metre eastings over
 * foot heights) the slope line read the native samples as if both axes shared
 * one unit, so a 10 m run rising 10 ft printed +100% beside a 30.48% summary.
 */
import { describe, expect, it } from 'vitest';
import type { Measurement, ProfileChartSample, Vec3 } from '../src/render/measure/types';
import { computeCivilProfileStats, formatEndpointGradient, formatGradePercent } from '../src/render/measure/civilProfileStats';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';

const FOOT = 0.3048;

function profile(a: Vec3, b: Vec3, samples: { distance: number; height: number }[]): Measurement {
  return { id: 'p', kind: 'profile', name: '', points: [a, b], profileChart: samples } as Measurement;
}

/** 11 native samples with height equal to distance (a uniform 1:1 native slope). */
const SAMPLES = Array.from({ length: 11 }, (_, i) => ({ distance: i, height: i }));

function extras(m: Measurement, f: number, vf: number, up: Vec3 = [0, 0, 1]) {
  const row = buildMeasurementRows([m], 'metric', f, up, vf, true)[0];
  return row.profileExtras!;
}

function slopePcts(line: string): number[] {
  return [...line.matchAll(/([+-]?[\d.]+)%/g)].map((x) => Number(x[1]));
}

describe('report profile slope line: per-axis units', () => {
  const zUp = profile([0, 0, 0], [10, 0, 10], SAMPLES);

  it('metre horizontal over foot vertical reads 30.48%, matching the summary', () => {
    const e = extras(zUp, 1, FOOT);
    expect(e.summary).toContain('30.48% grade');
    expect(slopePcts(e.slopeSummary)).toEqual([30.48, 30.48, 30.48]);
  });

  it('foot horizontal over metre vertical reads 328.08%', () => {
    const e = extras(zUp, FOOT, 1);
    expect(e.summary).toContain('328.08% grade');
    expect(slopePcts(e.slopeSummary)).toEqual([328.08, 328.08, 328.08]);
  });

  it('a single-unit CRS is unchanged', () => {
    expect(slopePcts(extras(zUp, 1, 1).slopeSummary)).toEqual([100, 100, 100]);
    expect(slopePcts(extras(zUp, FOOT, FOOT).slopeSummary)).toEqual([100, 100, 100]);
  });

  it('a Y-up scan applies the vertical factor along Y', () => {
    const yUp = profile([0, 0, 0], [10, 10, 0], SAMPLES);
    const e = extras(yUp, 1, FOOT, [0, 1, 0]);
    expect(e.summary).toContain('30.48% grade');
    expect(slopePcts(e.slopeSummary)).toEqual([30.48, 30.48, 30.48]);
  });

  it('with no samples, the station heights get the same correction', () => {
    const bare = profile([0, 0, 0], [10, 0, 10], []);
    expect(slopePcts(extras(bare, 1, FOOT).slopeSummary)).toEqual([30.48, 30.48, 30.48]);
    expect(slopePcts(extras(bare, 1, 1).slopeSummary)).toEqual([100, 100, 100]);
  });
});

describe('the net grade of a profile that crosses a gap', () => {
  // 2 % up to chainage 50, 8 % after it, and no ground from 50 to 64 m.
  const samples = (gap: boolean): ProfileChartSample[] => Array.from({ length: 64 }, (_, i) => {
    const distance = (i * 120) / 63, missing = gap && distance > 50 && distance < 64;
    const height = 1500 + (distance <= 50 ? 0.02 : 0.08) * (distance - 50);
    return { distance, height: missing ? Number.NaN : height, count: missing ? 0 : 9 };
  });
  const slope = (chart: ProfileChartSample[], unit = 1, vertical = unit): string => {
    const m = { id: 'p', kind: 'profile', name: 'P', points: [[0, 0, 1499], [120, 0, 1505.6]], profileChart: chart } as unknown as Measurement;
    return buildMeasurementRows([m], 'metric', unit, [0, 0, 1], vertical)[0]!.profileExtras!.slopeSummary;
  };

  it('is the endpoint gradient of the profile sheet, with the missing stations stated', () => {
    const chart = samples(true), stats = computeCivilProfileStats(chart);
    expect(stats.meanGradeGaps).toBeGreaterThan(0);
    const line = slope(chart);
    expect(line).toContain(`Net +${formatGradePercent(stats.meanGrade)} (total rise ÷ total run, spans ${stats.meanGradeGaps} missing of 64 sampled stations)`);
    expect(formatEndpointGradient(stats.meanGrade, stats.meanGradeGaps)).toContain(formatGradePercent(stats.meanGrade));
  });

  it('is the same grade as the line with no gap, and that line states no missing station', () => {
    const net = (line: string): string => /Net (\S+)/.exec(line)![1]!;
    expect(net(slope(samples(true)))).toBe(net(slope(samples(false))));
    expect(slope(samples(false))).toMatch(/\(total rise ÷ total run\)$/);
  });

  for (const every of [2, 3]) {
    it(`is stated when every ${every === 2 ? 'second' : 'third'} station is missing`, () => {
      const chart = samples(false).map((s, i) => (i % every === 1 ? { ...s, height: Number.NaN, count: 0 } : s));
      const stats = computeCivilProfileStats(chart);
      expect(stats.meanGrade).not.toBeNull();
      expect(slope(chart)).toBe(
        'Max and min unavailable: no two neighbouring listed stations both have a sampled height. ' +
        // Every second one leaves the last station out; every third one does not.
        `Net +${formatGradePercent(stats.meanGrade)} (total rise ÷ total run${every === 2 ? ', 0.00 m to 118.10 m of 120.00 m' : ''}, spans ${stats.meanGradeGaps} missing of 64 sampled stations)`,
      );
    });
  }

  it('is not stated when only one station has a height', () => {
    const chart = samples(false).map((s, i) => (i === 5 ? s : { ...s, height: Number.NaN, count: 0 }));
    expect(slope(chart)).toBe('Slope summary unavailable: fewer than two sampled stations have a height.');
  });

  describe('states the covered part of the line when an end has no ground', () => {
    // 100 long, 5 % up throughout, a station every 2, and ground from `from` to `to`.
    const net = (from: number, to: number, system: 'metric' | 'imperial', unit = 1, verified = true): string => {
      const chart = Array.from({ length: 51 }, (_, i) => {
        const distance = i * 2, on = distance >= from && distance <= to;
        return { distance, height: on ? distance * 0.05 : Number.NaN, count: on ? 9 : 0 };
      });
      const m = { id: 'p', kind: 'profile', name: 'P', points: [[0, 0, 0], [100, 0, 5]], profileChart: chart } as unknown as Measurement;
      return /Net .*$/.exec(buildMeasurementRows([m], system, unit, [0, 0, 1], unit, verified)[0]!.profileExtras!.slopeSummary)![0];
    };

    it.each([
      ['both ends', 10, 90, '10.000 m to 90.000 m of 100.00 m'],
      ['the end', 0, 54, '0.00 m to 54.000 m of 100.00 m'],
      ['the start', 20, 100, '20.000 m to 100.00 m of 100.00 m'],
    ] as const)('in metres, missing at %s', (_n, from, to, range) => {
      expect(net(from, to, 'metric')).toBe(`Net +5.00% (total rise ÷ total run, ${range})`);
    });

    it('in feet, US survey feet and unverified units', () => {
      expect(net(10, 90, 'imperial', 0.3048)).toBe('Net +5.00% (total rise ÷ total run, 10.000 ft to 90.000 ft of 100.00 ft)');
      expect(net(10, 90, 'imperial', 1200 / 3937)).toBe('Net +5.00% (total rise ÷ total run, 10.000 US ft to 90.000 US ft of 100.00 US ft)');
      expect(net(10, 90, 'metric', 1, false)).toBe('Net +5.00% (total rise ÷ total run, 10.000 source units to 90.000 source units of 100.00 source units)');
    });

    it('says nothing when both ends have ground', () => {
      expect(net(0, 100, 'metric')).toBe('Net +5.00% (total rise ÷ total run)');
    });
  });

  it('reads feet over metres on a compound CRS', () => {
    const stats = computeCivilProfileStats(samples(true));
    expect(slope(samples(true), 1, 0.3048)).toContain(`Net +${formatGradePercent(stats.meanGrade! * 0.3048)} `);
  });
});
