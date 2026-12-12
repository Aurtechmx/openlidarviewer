/**
 * mainChannelGround.test.ts: the main-channel profile carries the ground (the
 * original DTM) beside the filled drainage surface, on one vertical reference:
 * heights above the outlet's filled level.
 *
 *   on an unfilled channel the two traces coincide
 *   a 1 m pit shows 1 m of conditioning rise at its own station
 *   the rise is read from the epsilon-free spill level
 *   an interpolated cell is marked; a cell with no ground height breaks the ground trace
 *   without a vertical unit in metres there is no height at all
 */
import { describe, expect, it } from 'vitest';

import { catchmentFrom, FLOW_PULSE_DEFAULTS, runFlowPulse, type FlowConditioning } from '../src/simulation/flowPulse/flowPulseRunner';
import { edgeContamination } from '../src/simulation/flowPulse/edgeContamination';
import { mainChannel, profileSupport } from '../src/simulation/flowPulse/watershed/mainChannel';
import { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } from './helpers/flowFixtures';

/** A one-row valley draining east; the 2 at column 4 is a 1 m pit below its downstream neighbour at 3. */
const PIT_VALLEY = [
  [20, 20, 20, 20, 20, 20, 20, 20],
  [9, 8, 7, 6, 2, 3, 2, 1],
  [20, 20, 20, 20, 20, 20, 20, 20],
];
const SMOOTH_VALLEY = [
  [20, 20, 20, 20, 20, 20, 20, 20],
  [9, 8, 7, 6, 5, 4, 2, 1],
  [20, 20, 20, 20, 20, 20, 20, 20],
];
const OUTLET = 1 * 8 + 7;
const PIT = 1 * 8 + 4;

function channelOf(rows: number[][], conditioning: FlowConditioning, verticalToMetres: number | null = 1) {
  const dtm = flowDtmOf(rows);
  const r = runFlowPulse(dtm, FLOW_PROJECTED_SCALE, { ...FLOW_PULSE_DEFAULTS, conditioning }, FLOW_TEST_IDENTITY, 'm');
  if (!r.ok) throw new Error(r.code);
  const mask = catchmentFrom(r, OUTLET);
  const ec = edgeContamination(r.grid, r.routed);
  return mainChannel({
    grid: r.grid, routed: r.routed, outlet: OUTLET, mask, complete: ec.contaminated[OUTLET] === 0,
    verticalToMetres, coverage: dtm.coverage,
    ground: { z: dtm.z, spill: r.conditioned?.spillLevel ?? null },
  });
}

describe('ground and filled profile together', () => {
  it('coincide on a channel nothing filled', () => {
    const ch = channelOf(SMOOTH_VALLEY, 'priority-flood');
    const { elevationM, groundM, riseM } = ch.profile;
    expect(groundM).toBeDefined();
    for (let k = 0; k < elevationM.length; k++) {
      expect(groundM![k]).toBeCloseTo(elevationM[k]!, 9);
      expect(riseM![k]).toBeCloseTo(0, 12);
    }
  });

  it('shows 1 m of rise at the pit station and none elsewhere', () => {
    const ch = channelOf(PIT_VALLEY, 'priority-flood');
    const k = Array.from(ch.cells).indexOf(PIT);
    expect(k).toBeGreaterThan(0);
    expect(ch.profile.riseM![k]).toBeCloseTo(1, 9);
    expect(ch.profile.groundM![k]).toBeCloseTo(ch.profile.elevationM[k]! - 1, 9);
    // The pit sits 1 m above the outlet on the ground, 2 m on the filled surface.
    expect(ch.profile.groundM![k]).toBeCloseTo(1, 9);
    ch.profile.riseM!.forEach((r, i) => { if (i !== k) expect(r).toBeCloseTo(0, 9); });
  });

  it('reads the rise from the spill level, so the epsilon never counts', () => {
    const ch = channelOf(PIT_VALLEY, 'priority-flood');
    const k = Array.from(ch.cells).indexOf(PIT);
    expect(ch.profile.riseM![k]).toBe(1);
  });

  it('has no rise on a raw run, where the ground is the routed surface', () => {
    const ch = channelOf(PIT_VALLEY, 'raw');
    for (const r of ch.profile.riseM!) expect(r).toBe(0);
  });

  it('marks interpolated cells and leaves a cell without a ground height out of the ground trace', () => {
    const interpolated = 1 * 8 + 3;
    const missing = 1 * 8 + 2;
    const dtm = flowDtmOf(SMOOTH_VALLEY);
    dtm.coverage[interpolated] = 1;
    const r = runFlowPulse(dtm, FLOW_PROJECTED_SCALE, FLOW_PULSE_DEFAULTS, FLOW_TEST_IDENTITY, 'm');
    if (!r.ok) throw new Error(r.code);
    const groundZ = Float64Array.from(dtm.z);
    groundZ[missing] = NaN;
    const ch = mainChannel({
      grid: r.grid, routed: r.routed, outlet: OUTLET, mask: catchmentFrom(r, OUTLET), complete: true,
      verticalToMetres: 1, coverage: dtm.coverage, ground: { z: groundZ, spill: r.conditioned!.spillLevel },
    });
    const cells = Array.from(ch.cells);
    const kMissing = cells.indexOf(missing);
    expect(kMissing).toBeGreaterThan(-1);
    expect(Number.isNaN(ch.profile.groundM![kMissing]!)).toBe(true);
    expect(Number.isNaN(ch.profile.riseM![kMissing]!)).toBe(true);
    expect(profileSupport(ch, cells.indexOf(interpolated))).toBe('interpolated');
    expect(profileSupport(ch, cells.length - 1)).toBe('measured');
  });

  it('gives no heights without a vertical unit in metres', () => {
    const ch = channelOf(PIT_VALLEY, 'priority-flood', null);
    for (const g of ch.profile.groundM!) expect(Number.isNaN(g)).toBe(true);
    for (const r of ch.profile.riseM!) expect(Number.isNaN(r)).toBe(true);
  });

  it('converts vertical feet', () => {
    const ch = channelOf(PIT_VALLEY, 'priority-flood', 0.3048);
    const k = Array.from(ch.cells).indexOf(PIT);
    expect(ch.profile.riseM![k]).toBeCloseTo(0.3048, 9);
  });

  it('leaves the ground out when the caller supplies none', () => {
    const dtm = flowDtmOf(PIT_VALLEY);
    const r = runFlowPulse(dtm, FLOW_PROJECTED_SCALE, FLOW_PULSE_DEFAULTS, FLOW_TEST_IDENTITY, 'm');
    if (!r.ok) throw new Error(r.code);
    const ch = mainChannel({
      grid: r.grid, routed: r.routed, outlet: OUTLET, mask: catchmentFrom(r, OUTLET), complete: true,
      verticalToMetres: 1, coverage: dtm.coverage,
    });
    expect(ch.profile.groundM).toBeUndefined();
  });
});
