/**
 * changeSharedCells.test.ts: a comparison of two epochs uses one set of cells
 * for the surfaces and for the hold-out, compares no ground that only one epoch
 * covers, and names what its band leaves out.
 */
import { describe, expect, it } from 'vitest';
import { buildSharedEpochDtms, type EpochCloud } from '../src/terrain/change/compareEpochs';
import { summarizeChange } from '../src/terrain/change/compareDtms';
import { runEpochComparison } from '../src/terrain/change/epochComparison';

const FRAME = { origin: [500000, 3650000, 100] as const, crs: 'EPSG:32612', verticalDatum: 'NAVD88', verticalEpsg: 5703, linearUnitToMetres: 1, verticalUnitToMetres: 1 };
const cloud = (xyz: number[]): EpochCloud => ({ ...FRAME, positions: Float32Array.from(xyz) });
const compare = (before: EpochCloud, after: EpochCloud) => {
  const run = runEpochComparison({
    beforeCloud: before, afterCloud: after, span: 6, verticalUnitToMetres: 1, verticalUnitKnown: true,
    frames: { isGeographic: false, horizontalUnitKnown: true, horizontalUnitToMetres: 1 },
  });
  if (!run.ok) throw new Error('no shared grid');
  return { stats: run.cmp.result.stats, lines: summarizeChange(run.cmp, { registrationSigmaM: 0, horizontalUnitToMetres: 1 }) };
};

/** A step at x = 4.1, sampled every 0.25 m from `start`. */
const step = (start: number): EpochCloud => {
  const xyz: number[] = [];
  for (let i = 0; i < 17; i++) for (let j = 0; j < 192; j++) xyz.push(i / 4 + start, j / 32, i / 4 + start < 4.1 ? 0 : 1);
  return cloud(xyz);
};

describe('two epochs that lie beside each other', () => {
  it.each([4.1875, 4.0625])('share no compared cell when the second starts at %f and the first ends at 4', (start) => {
    const { stats, lines } = compare(step(0), step(start));
    expect(stats.comparable).toBe(0);
    expect(lines[0]).toContain('Nothing compared');
  });

  it('are compared where they overlap', () => {
    const { stats } = compare(step(0), step(2));
    expect(stats.comparable).toBeGreaterThan(0);
    expect(stats.rawNetVolumeM3).toBeCloseTo(0, 5);
  });
});

/** The plane z = 0.35 x on 6 m, one line of returns per 0.25 m column, sampled from `phase`. */
const slope = (phase: number): EpochCloud => {
  const xyz: number[] = [];
  for (let i = 0; i < 24; i++) for (let j = 0; j < 192; j++) xyz.push(i / 4 + phase, j / 32, 0.35 * (i / 4 + phase));
  return cloud(xyz);
};

it('the hold-out uses the cells of the compared surfaces', () => {
  // Every return of the second epoch is at the centre of its shared cell, so the surface passes through it.
  const { sigmaZ, cellSizeM } = buildSharedEpochDtms(slope(0), slope(0.125), { holdoutSigmaZ: true })!;
  expect(cellSizeM).toBe(0.25);
  expect(sigmaZ!.after).toBeCloseTo(0, 3);
});

it('the summary names what the band leaves out, and calls no band a lower bound', () => {
  const text = compare(slope(0), slope(0.1875)).lines.join('\n');
  expect(text).toContain('leaves out where the returns sit in each cell');
  expect(text).toContain('so this band leaves it out.');
  expect(text).not.toContain('this band is a lower bound');
});
