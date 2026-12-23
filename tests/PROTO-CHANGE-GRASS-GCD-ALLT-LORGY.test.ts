/**
 * CHANGE-RASTER and CHANGE-VOLUME on two surveys of the Allt Lorgy, against
 * GRASS and the GCD rasters of the published project, under
 * PROTO-CHANGE-GRASS-GCD-ALLT-LORGY.
 *
 * The OLV side is detectChange, the function compareDtms calls. The DEM pair is
 * read as published; no point cloud is gridded here.
 *
 * The comparison is skipped while no reference file is present. The planted
 * faults run without it, on a made-up pair whose difference is worked in double.
 *
 * OLV_ALLT_LORGY_DIR names the output folder of the reference script and runs
 * the whole grids. Without it the crop in the repository is compared, once it
 * exists.
 * OLV_ALLT_LORGY_SYNTHETIC=1 accepts the output of a run marked synthetic.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectChange } from '../src/terrain/change/changeDetection';

const ID = 'PROTO-CHANGE-GRASS-GCD-ALLT-LORGY';
const DIR = process.env.OLV_ALLT_LORGY_DIR ?? resolve(__dirname, '../validation/cross-implementation/change-allt-lorgy');
/** The whole grids are compared only from a folder named on the command line. */
const FULL = process.env.OLV_ALLT_LORGY_DIR !== undefined && existsSync(resolve(DIR, `${ID}-reference.json`));
const FILE = resolve(DIR, `${ID}-${FULL ? 'reference' : 'crop'}.json`);

const protocol = JSON.parse(readFileSync(resolve(__dirname, `../validation/protocols/${ID}.protocol.json`), 'utf8'));
interface Metrics { toleranceAbs: number; minimumComparableCells: number; requiredWithinToleranceFraction: number }
const metricsOf = (claimId: string): Metrics => protocol.claims.find((c: { claimId: string }) => c.claimId === claimId).metrics;
/** Gate for a pair stored as Float32. The metrics block holds the Float64 gate, the protocol's note on gates holds both. */
const GATES: string = protocol.notes.find((n: string) => n.startsWith('Gates:'));
const FLOAT32_TOLERANCE_M = Number(/Float32 DEMs: (\d[\d.]*e-\d+)/.exec(GATES)![1]);
/** Largest share of the changed cells that may sit in the rounding band. */
const MAX_BAND_SHARE = 0.01;

interface Totals { gained: number; lost: number; gainVolumeM3: number; lossVolumeM3: number }
interface Reference extends Totals {
  tag: string; rows: number; cols: number; cellSizeM: number; cellAreaM2: number; levelOfDetectionM: number;
  sourceType: 'Float32' | 'Float64'; comparable: number; rawNetVolumeM3: number; band: Totals; areaOfInterest?: boolean;
  gcd: Totals & { compared: number; maxDifferenceM: number; cellsOnlyInGcd: number; cellsNotInGcd: number; classMismatches: number };
  a?: string; b?: string; d?: string; classes?: string;
}
interface Pair { ref: Reference; a: Float32Array; b: Float32Array; d: Float64Array; classes: Int16Array }

const toleranceOf = (ref: Reference): number =>
  ref.sourceType === 'Float32' ? FLOAT32_TOLERANCE_M : metricsOf('CHANGE-RASTER').toleranceAbs;

type Settings = { lod?: number; cellSizeM?: number; b?: Float32Array };
const run = (p: Pair, { lod = p.ref.levelOfDetectionM, cellSizeM = p.ref.cellSizeM, b = p.b }: Settings = {}) => {
  const grid = (values: Float32Array) => ({ width: p.ref.cols, height: p.ref.rows, cellSizeM, values });
  return detectChange(grid(p.a), grid(b), { levelOfDetectionM: lod, horizontalUnitToMetres: 1, verticalUnitToMetres: 1 });
};

/** toleranceAbs is cubic metres per square metre of counted cells. */
const slackOf = (ref: Reference, cells: number): number => 1e-9 + toleranceOf(ref) * ref.cellAreaM2 * cells;

/** Planted fault: the net over the changed cells only, reported as the raw net volume. */
const thresholdedNetAsRaw = (r: ReturnType<typeof run>): ReturnType<typeof run> =>
  ({ ...r, stats: { ...r.stats, rawNetVolumeM3: r.stats.netVolumeM3 } });

/** Every way the result leaves the frozen gate; empty means it agrees. */
function misses(p: Pair, r = run(p)): string[] {
  const { ref } = p, s = r.stats, t = toleranceOf(ref), out: string[] = [];
  let support = 0, value = 0, cls = 0;
  for (let i = 0; i < p.d.length; i++) {
    const has = Number.isFinite(p.d[i]);
    if (has !== Number.isFinite(r.diff[i])) { support++; continue; }
    if (!has) continue;
    if (!(Math.abs(r.diff[i] - p.d[i]) <= t)) value++;
    const want = p.classes[i], sign = Math.sign(want);
    if (r.classes[i] !== sign && !(Math.abs(want) === 2 && r.classes[i] === 0)) cls++;
  }
  if (!r.aligned || r.warnings.length > 0) out.push(`warnings: ${r.warnings.join(' ')}`);
  if (support > 0 || s.comparable !== ref.comparable) out.push(`compared cells differ at ${support}`);
  if (value > 0) out.push(`difference outside ${t} m at ${value} cells`);
  if (cls > 0) out.push(`class differs outside the rounding band at ${cls} cells`);
  const within = (name: string, got: number, low: number, high: number): void => {
    if (!(got >= low && got <= high)) out.push(`${name} ${got} outside ${low} to ${high}`);
  };
  within('gained', s.gained, ref.gained - ref.band.gained, ref.gained);
  within('lost', s.lost, ref.lost - ref.band.lost, ref.lost);
  const slack = (cells: number): number => slackOf(ref, cells);
  within('gain volume', s.gainVolumeM3, ref.gainVolumeM3 - ref.band.gainVolumeM3 - slack(ref.gained), ref.gainVolumeM3 + slack(ref.gained));
  within('loss volume', s.lossVolumeM3, ref.lossVolumeM3 - ref.band.lossVolumeM3 - slack(ref.lost), ref.lossVolumeM3 + slack(ref.lost));
  within('raw net volume', s.rawNetVolumeM3, ref.rawNetVolumeM3 - slack(ref.comparable), ref.rawNetVolumeM3 + slack(ref.comparable));
  return out;
}

/** Where the GCD rasters leave the GRASS result: the two references are checked first. */
function referenceMisses(ref: Reference): string[] {
  const { gcd } = ref, out: string[] = [];
  if (gcd.cellsOnlyInGcd > 0) out.push('GCD has cells GRASS does not compare');
  if (!(gcd.maxDifferenceM <= FLOAT32_TOLERANCE_M)) out.push(`GCD difference is off by ${gcd.maxDifferenceM} m`);
  if (gcd.classMismatches > 0) out.push(`GCD thresholds ${gcd.classMismatches} cells the other way`);
  if (ref.areaOfInterest) return out;
  if (gcd.cellsNotInGcd > 0) out.push(`GCD leaves out ${gcd.cellsNotInGcd} cells and names no area of interest`);
  for (const [n, v] of [['gained', 'gainVolumeM3'], ['lost', 'lossVolumeM3']] as const) {
    const ties = Math.abs(gcd[n] - ref[n]) * (ref.levelOfDetectionM + 1e-6);
    if (Math.abs(gcd[v] - ref[v]) > 1e-9 + ref.cellAreaM2 * (ref[n] * FLOAT32_TOLERANCE_M + ties)) out.push(`GCD ${v} ${gcd[v]} against ${ref[v]}`);
  }
  return out;
}

/** A made-up 80 x 60 pair near 280 m with a hole, and its answer in double. */
function madeUp(sourceType: Reference['sourceType']): Pair {
  const rows = 60, cols = 80, cell = 0.2, area = cell * cell, lod = 0.18123876884355927;
  const n = rows * cols, exact = [new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols), hole = (r - 20) ** 2 + (c - 30) ** 2 < 25;
    const z = 281.3 + 0.004 * c + 0.01 * r + 0.3 * Math.sin(c / 17) * Math.cos(r / 13);
    exact[0][i] = z;
    exact[1][i] = hole ? Number.NaN : z + 0.4 * Math.sin(c / 11) * Math.sin(r / 9);
  }
  const [a, b] = exact.map((v) => Float32Array.from(v));
  const [x, y] = sourceType === 'Float32' ? [a, b] : exact;
  const d = new Float64Array(n), classes = new Int16Array(n);
  const zero = (): Totals => ({ gained: 0, lost: 0, gainVolumeM3: 0, lossVolumeM3: 0 });
  const all = zero(), band = zero();
  let comparable = 0, net = 0;
  for (let i = 0; i < n; i++) {
    d[i] = y[i] - x[i];
    if (!Number.isFinite(d[i])) continue;
    const size = Math.abs(d[i]);
    comparable++;
    net += d[i] * area;
    if (size <= lod) continue;
    const inBand = size <= lod + 1.5 * 2 ** -23 * (Math.abs(x[i]) + Math.abs(y[i]) + size);
    classes[i] = Math.sign(d[i]) * (inBand ? 2 : 1);
    for (const t of inBand ? [all, band] : [all]) {
      if (d[i] > 0) { t.gained++; t.gainVolumeM3 += size * area; } else { t.lost++; t.lossVolumeM3 += size * area; }
    }
  }
  const gcd = { ...all, compared: comparable, maxDifferenceM: 0, cellsOnlyInGcd: 0, cellsNotInGcd: 0, classMismatches: 0 };
  return {
    ref: { ...all, tag: 'made-up', rows, cols, cellSizeM: cell, cellAreaM2: area, levelOfDetectionM: lod, sourceType, comparable, rawNetVolumeM3: net, band, gcd },
    a, b, d, classes,
  };
}

describe(`${ID}: frozen files`, () => {
  it('the reference script and the two gates are the ones the protocol names', () => {
    const name = `${ID}-reference.py`;
    const digest = createHash('sha256')
      .update(readFileSync(resolve(__dirname, '../validation/cross-implementation/change-allt-lorgy', name))).digest('hex');
    expect(protocol.notes.find((n: string) => n.startsWith('Frozen files, by sha256:'))).toContain(`${name} ${digest}`);
    for (const id of ['CHANGE-RASTER', 'CHANGE-VOLUME']) {
      expect(Number(/Float64 DEMs: (\d[\d.]*e-\d+)/.exec(GATES)![1]), id).toBe(metricsOf(id).toleranceAbs);
    }
    expect(FLOAT32_TOLERANCE_M).toBe(2e-6);
  });
});

describe(`${ID}: planted faults leave the gate, on a made-up pair`, () => {
  const pair = madeUp('Float64');

  it.each(['Float32', 'Float64'] as const)('the function as shipped stays inside it for %s heights', (type) => {
    const p = madeUp(type);
    expect(misses(p)).toEqual([]);
    expect(p.ref.gained).toBeGreaterThan(200);
    expect(p.ref.lost).toBeGreaterThan(200);
  });
  it('the threshold taken from the GCD error raster, one-sided at 80 %', () => {
    const wrong = 0.8416212335729143 * Math.sqrt(0.02);
    expect(wrong).toBeCloseTo(0.119, 3);
    const m = misses(pair, run(pair, { lod: wrong })).join('; ');
    expect(m).toContain('class differs');
    expect(m).toContain('gain volume');
  });
  it('the cell edge used as the cell area', () => {
    expect(misses(pair, run(pair, { cellSizeM: Math.sqrt(0.2) })).join('; ')).toMatch(/gain volume.*loss volume/);
  });
  it('the second survey read one row too low', () => {
    const { cols } = pair.ref;
    const b = pair.b.slice();
    b.set(pair.b.subarray(0, b.length - cols), cols);
    expect(misses(pair, run(pair, { b })).join('; ')).toContain('difference outside');
  });
  it('the thresholded net volume reported as the raw net volume', () => {
    const m = misses(pair, thresholdedNetAsRaw(run(pair)));
    expect(m).toHaveLength(1);
    expect(m[0]).toContain('raw net volume');
  });
});

const present = existsSync(FILE);
const why = 'skipped: no reference file, the reference script has not been run on GCD_project.zip';

describe.skipIf(!present)(`${ID}: Allt Lorgy against GRASS and GCD${present ? '' : ` (${why})`}`, () => {
  const record = present
    ? (JSON.parse(readFileSync(FILE, 'utf8')) as { synthetic: boolean; grassVersion: string; comparisons: Reference[] })
    : { synthetic: false, grassVersion: '', comparisons: [] };
  const bytes = (inline: string | undefined, name: string): ArrayBuffer =>
    Uint8Array.from(inline ? Buffer.from(inline, 'base64') : readFileSync(resolve(DIR, name))).buffer;
  const load = (ref: Reference): Pair => ({
    ref,
    a: new Float32Array(bytes(ref.a, `${ref.tag}.a.f32`)),
    b: new Float32Array(bytes(ref.b, `${ref.tag}.b.f32`)),
    d: new Float64Array(bytes(ref.d, `${ref.tag}.d.f64`)).map((v) => (v === -99999 ? Number.NaN : v)),
    classes: new Int16Array(bytes(ref.classes, `${ref.tag}.class.i16`)),
  });

  it('the reference comes from the real project and the frozen GRASS version', () => {
    if (!process.env.OLV_ALLT_LORGY_SYNTHETIC) expect(record.synthetic).toBe(false);
    expect(record.grassVersion).toContain(protocol.referenceVersion.match(/GRASS ([\d.]+\d)/)[1]);
    expect(record.comparisons.length).toBeGreaterThan(0);
  });

  // The crop carries no area-of-interest flag, so only whole grids decide this.
  it.skipIf(!FULL)(`GRASS and GCD agree with each other${FULL ? '' : ' (skipped: only the whole grids decide this, and OLV_ALLT_LORGY_DIR names none)'}`, () => {
    expect(record.comparisons.flatMap(referenceMisses)).toEqual([]);
  });

  it('detectChange agrees with GRASS within the frozen tolerance', () => {
    const summary = record.comparisons.map((ref) => {
      const p = load(ref), r = run(p);
      expect([p.a.length, p.b.length, p.d.length, p.classes.length]).toEqual(Array(4).fill(ref.rows * ref.cols));
      let largest = 0;
      for (let i = 0; i < p.d.length; i++) if (Number.isFinite(p.d[i])) largest = Math.max(largest, Math.abs(r.diff[i] - p.d[i]));
      return {
        tag: ref.tag, sourceType: ref.sourceType, toleranceM: toleranceOf(ref), comparable: ref.comparable, largestCellDifferenceM: largest,
        bandShare: (ref.band.gained + ref.band.lost) / Math.max(1, ref.gained + ref.lost),
        rawNetToleranceM3: slackOf(ref, ref.comparable),
        // Null for a raw net volume of zero.
        rawNetToleranceRatio: ref.rawNetVolumeM3 === 0 ? null : slackOf(ref, ref.comparable) / Math.abs(ref.rawNetVolumeM3),
        rawNetFaultCaught: misses(p, thresholdedNetAsRaw(r)).some((m) => m.startsWith('raw net volume')),
        stats: r.stats, referenceMisses: FULL ? referenceMisses(ref) : null, misses: misses(p, r),
      };
    });
    // Written before any verdict, so an inconclusive or failed run leaves its record.
    if (FULL) {
      writeFileSync(resolve(DIR, `${ID}-olv.json`), `${JSON.stringify(summary, null, 1)}\n`);
      for (const s of summary) {
        for (const id of ['CHANGE-RASTER', 'CHANGE-VOLUME']) expect(s.comparable, s.tag).toBeGreaterThanOrEqual(metricsOf(id).minimumComparableCells);
        expect(s.bandShare, `${s.tag}: inconclusive, share of changed cells in the rounding band`).toBeLessThanOrEqual(MAX_BAND_SHARE);
      }
    }
    expect(summary.flatMap((s) => s.misses.map((m) => `${s.tag}: ${m}`))).toEqual([]);
  });
});
