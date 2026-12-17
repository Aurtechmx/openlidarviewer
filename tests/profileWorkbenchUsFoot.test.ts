/**
 * The profile workbench and the returns CSV write imperial stations in the
 * foot the profile's station table uses. A return 5000 US ft along the line is
 * station 50+00.00 in US survey feet and 50+00.01 in international feet
 * (5000 US ft = 1524.003048 m = 5000.010 ft).
 */
import { describe, it, expect } from 'vitest';
import { ProfileSectionBuilder, type ProfileSectionPoints } from '../src/render/measure/profileSectionBuilder';
import { profileHoverReadout } from '../src/render/measure/profilePointLink';
import { buildProfilePointDetail, profileDetailRow } from '../src/render/measure/profilePointDetail';
import { buildProfileReturnsCsv, type ProfileReturnsCsvOptions } from '../src/render/measure/profileReturnsCsv';

const US_FT = 1200 / 3937;

function section(): ProfileSectionPoints {
  const b = new ProfileSectionBuilder();
  b.beginSource(0, null, 1);
  b.push(0, 5000, 1000, 0);
  return b.finish();
}

const SOURCES = [{ slot: 0, layerId: 'L0', layerName: 'scan.laz' }];

function csvOptions(foot?: 'us' | 'intl'): ProfileReturnsCsvOptions {
  return {
    measurementId: 'm-1',
    measurementName: 'Section A',
    a: [0, 0, 0],
    b: [5000, 0, 0],
    up: [0, 0, 1],
    corridorHalfWidth: 1,
    verticalReference: 'orthometric',
    sources: SOURCES,
    generatedAt: '2026-12-17T00:00:00.000Z',
    system: 'imperial',
    unitToMetres: US_FT,
    unitName: 'US survey foot',
    ...(foot ? { foot } : {}),
  };
}

describe('profile workbench stations on a US survey foot scan', () => {
  it('writes the hover station in US survey feet', () => {
    expect(profileHoverReadout(section(), 0, { unitToMetres: US_FT, system: 'imperial', foot: 'us' })).toContain('Station 50+00.00');
    expect(profileHoverReadout(section(), 0, { unitToMetres: US_FT, system: 'imperial' })).toContain('Station 50+00.01');
  });

  it('writes the point card station in US survey feet', () => {
    const row = (foot?: 'us') =>
      profileDetailRow(buildProfilePointDetail(section(), 0, { sources: SOURCES, unitToMetres: US_FT, system: 'imperial', ...(foot ? { foot } : {}) })!, 'station');
    expect(row('us')?.value).toBe('50+00.00');
    expect(row()?.value).toBe('50+00.01');
  });

  it('writes the returns CSV station in US survey feet and names the foot', () => {
    const us = buildProfileReturnsCsv(section(), csvOptions('us'));
    expect(us.csv.split('\n')[1]!.startsWith('50+00.00,')).toBe(true);
    expect(us.receipt.units.stationFoot).toBe('Imperial values are in US survey feet (1 US ft = 1200/3937 m).');
    const intl = buildProfileReturnsCsv(section(), csvOptions());
    expect(intl.csv.split('\n')[1]!.startsWith('50+00.01,')).toBe(true);
    expect(intl.receipt.units.stationFoot).toBe('Imperial values are in international feet (1 ft = 0.3048 m).');
  });

  it('keeps metric stations unchanged', () => {
    const metric = buildProfileReturnsCsv(section(), { ...csvOptions('us'), system: 'metric' });
    expect(metric.csv.split('\n')[1]!.startsWith('1+524.00,')).toBe(true);
  });
});

describe('profile PDF marked points on a US survey foot scan', () => {
  it('reads a typed station in the foot of the station table', async () => {
    const { parseChainage } = await import('../src/ui/profileExportDialog');
    expect(parseChainage('50+00.00', 'imperial', 'us')).toBeCloseTo(5000 * US_FT, 9);
    expect(parseChainage('5000', 'imperial', 'us')).toBeCloseTo(1524.003048, 7);
    expect(parseChainage('5000', 'imperial')).toBeCloseTo(1524, 9);
    expect(parseChainage('5000', 'metric', 'us')).toBe(5000);
  });
});
