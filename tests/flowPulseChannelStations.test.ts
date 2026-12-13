/**
 * flowPulseChannelStations.test.ts: with a catchment and the ground, the Flow
 * Pulse package lists the main channel station by station: distance from the
 * divide end, ground and filled heights above the outlet's filled level, the
 * conditioning rise, and what the ground height rests on.
 */
import { describe, expect, it } from 'vitest';

import { buildFlowPulsePackage } from '../src/export/flowPulsePackage';
import { catchmentFrom, FLOW_PULSE_DEFAULTS, runFlowPulse, type FlowConditioning } from '../src/simulation/flowPulse/flowPulseRunner';
import { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } from './helpers/flowFixtures';
import { extractEntry, textOf } from './helpers/zipReader';

/** A one-row valley draining east; the 2 at column 4 is a 1 m pit below its downstream neighbour at 3. */
const PIT_VALLEY = [
  [20, 20, 20, 20, 20, 20, 20, 20],
  [9, 8, 7, 6, 2, 3, 2, 1],
  [20, 20, 20, 20, 20, 20, 20, 20],
];
const OUTLET = 1 * 8 + 7;
const STATIONS = 'flow-main-channel-stations.csv';

function zipOf(conditioning: FlowConditioning, o: { ground?: boolean; unit?: 'm' | 'units'; interpolatedAt?: number } = {}) {
  const dtm = flowDtmOf(PIT_VALLEY);
  if (o.interpolatedAt !== undefined) dtm.coverage[o.interpolatedAt] = 1;
  const unit = o.unit ?? 'm';
  const r = runFlowPulse(dtm, FLOW_PROJECTED_SCALE, { ...FLOW_PULSE_DEFAULTS, conditioning }, FLOW_TEST_IDENTITY, unit);
  if (!r.ok) throw new Error(r.code);
  return buildFlowPulsePackage(r, {
    basename: 'flow', verticalUnitLabel: unit,
    catchment: { mask: catchmentFrom(r, OUTLET), outletCell: OUTLET },
    ...(o.ground === false ? {} : { ground: { z: dtm.z, coverage: dtm.coverage } }),
  });
}

function table(zip: Uint8Array): Record<string, string>[] {
  const [head, ...rows] = textOf(zip, STATIONS).trim().split('\n');
  const keys = head!.split(',');
  return rows.map((r) => Object.fromEntries(r.split(',').map((v, i) => [keys[i]!, v])));
}

describe('main channel stations', () => {
  it('lists every station from the divide end to the outlet', () => {
    const rows = table(zipOf('priority-flood'));
    expect(Object.keys(rows[0]!)).toEqual([
      'station', 'distanceM', 'groundAboveOutletM', 'filledAboveOutletM', 'conditioningRiseM', 'support', 'col', 'row',
    ]);
    expect(rows[0]!.distanceM).toBe('0');
    const last = rows[rows.length - 1]!;
    expect([last.col, last.row]).toEqual(['7', '1']);
    expect(Number(last.groundAboveOutletM)).toBe(0);
    expect(Number(last.filledAboveOutletM)).toBe(0);
  });

  it('shows the 1 m pit as 1 m of rise at its own station, and none elsewhere', () => {
    const rows = table(zipOf('priority-flood'));
    const pit = rows.find((r) => r.col === '4' && r.row === '1')!;
    expect(Number(pit.conditioningRiseM)).toBe(1);
    expect(Number(pit.groundAboveOutletM)).toBe(1);
    expect(Number(pit.filledAboveOutletM)).toBeCloseTo(2, 6);
    for (const r of rows) if (r !== pit) expect(Number(r.conditioningRiseM)).toBe(0);
  });

  it('has the ground and filled heights coincide on a raw run', () => {
    for (const r of table(zipOf('raw'))) {
      expect(r.groundAboveOutletM).toBe(r.filledAboveOutletM);
      expect(Number(r.conditioningRiseM)).toBe(0);
    }
  });

  it('names the support of each station', () => {
    const rows = table(zipOf('priority-flood', { interpolatedAt: 1 * 8 + 5 }));
    expect(rows.find((r) => r.col === '5')!.support).toBe('interpolated');
    expect(rows.find((r) => r.col === '6')!.support).toBe('measured');
  });

  it('leaves the heights empty when the vertical unit is not known in metres', () => {
    const zip = zipOf('priority-flood', { unit: 'units' });
    for (const r of table(zip)) {
      expect(r.distanceM).not.toBe('');
      expect([r.groundAboveOutletM, r.filledAboveOutletM, r.conditioningRiseM]).toEqual(['', '', '']);
    }
    expect(textOf(zip, 'flow-README.txt')).toContain('heights are empty: the vertical unit is not known in metres');
  });

  it('is written only with a catchment and the ground, and the README names it', () => {
    expect(extractEntry(zipOf('priority-flood', { ground: false }), STATIONS)).toBeNull();
    const zip = zipOf('priority-flood');
    expect(textOf(zip, 'flow-README.txt')).toContain('flow-main-channel-stations.csv');
    expect(textOf(zip, 'SHA256SUMS.txt')).toContain('flow-main-channel-stations.csv');
  });
});
