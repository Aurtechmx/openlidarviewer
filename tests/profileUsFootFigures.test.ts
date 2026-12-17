/**
 * Profile chainage, stations, elevations and summary figures on a scan whose
 * heights are in US survey feet read in that foot, labelled "US ft", as the
 * Height measurement does. Expected values (python3): 5000 US ft = 1524.003048 m,
 * which is 5000.010 international feet; 1000 US ft = 304.8006096 m, which is
 * 1000.002 international feet.
 */
import { describe, it, expect } from 'vitest';
import { buildProfileCsv, computeProfileSummary, formatStation, profileStationRows, profileSummaryRows } from '../src/render/measure/profileSummary';

const US_FT = 1200 / 3937;
const SAMPLES = [
  { distance: 0, height: 1000 * US_FT, count: 3 },
  { distance: 5000 * US_FT, height: 1000 * US_FT, count: 3 },
];
const value = (rows: ReturnType<typeof profileSummaryRows>, label: string): string | undefined => rows.find((r) => r.label === label)?.value;

describe('profile figures on a US survey foot scan', () => {
  it('reads 1000 US ft of chainage as 1000.00 US ft', () => {
    expect(formatStation(1000 * US_FT, 'imperial', 'us')).toBe('10+00.00');
    expect(profileStationRows([{ distance: 0, height: 0 }, { distance: 1000 * US_FT, height: 0 }], 'imperial', 'us')[1]!.chainage).toBe('1000.00');
  });

  it('reads stations, chainage and elevations in US survey feet', () => {
    expect(profileStationRows(SAMPLES, 'imperial', 'us')[1]).toMatchObject({ station: '50+00.00', chainage: '5000.00', elevation: '1000.000' });
  });

  it('labels the summary figures US ft', () => {
    const rows = profileSummaryRows(computeProfileSummary(SAMPLES), 'imperial', 'orthometric', 'us');
    expect(value(rows, 'Length')).toBe('5000.00 US ft');
    expect(value(rows, 'Highest elevation')).toBe('1000.00 US ft at 0+00.00');
    expect(value(rows, 'Feet')).toBe('US survey (1 US ft = 1200/3937 m)');
  });

  it('writes the CSV in US survey feet and says so', () => {
    const lines = buildProfileCsv(SAMPLES, 'imperial', 'orthometric', null, null, 'us').trimEnd().split('\n');
    expect(lines[0]).toBe('# Imperial values are in US survey feet (1 US ft = 1200/3937 m).');
    expect(lines[1]).toBe('station,chainage_usft,elevation_usft,points,grade_to_next_pct');
    expect(lines[3]).toBe('50+00.00,5000.00,1000.000,3,');
  });

  it('keeps the international foot when the scan does not state the US survey foot', () => {
    expect(profileStationRows(SAMPLES, 'imperial')[1]).toMatchObject({ station: '50+00.01', chainage: '5000.01', elevation: '1000.002' });
    expect(profileStationRows(SAMPLES, 'imperial', 'intl')[1]!.chainage).toBe('5000.01');
    const lines = buildProfileCsv(SAMPLES, 'imperial', 'orthometric', null, null, 'intl').split('\n');
    expect(lines[1]).toBe('station,chainage_ft,elevation_ft,points,grade_to_next_pct');
    expect(value(profileSummaryRows(computeProfileSummary(SAMPLES), 'imperial', 'orthometric', 'intl'), 'Length')).toBe('5000.01 ft');
  });

  it('keeps metres unchanged', () => {
    expect(profileStationRows(SAMPLES, 'metric', 'us')[1]).toMatchObject({ chainage: '1524.00', elevation: '304.801' });
    expect(value(profileSummaryRows(computeProfileSummary(SAMPLES), 'metric', 'orthometric', 'us'), 'Length')).toBe('1.5240 km');
    expect(buildProfileCsv(SAMPLES, 'metric', 'orthometric', null, null, 'us').split('\n')[0]).toBe('station,chainage_m,elevation_m,points,grade_to_next_pct');
  });
});
