/**
 * Terrain attention raster (terrain_attention.tif), the reconstruction
 * residual behind it, and the DEM evidence tier.
 *
 * The oracle fixture under validation/terrain-attention/ is rewritten by
 *   OLV_WRITE_ATTENTION_FIXTURE=1 npx vitest run tests/demAttention.test.ts
 * and checked independently by
 *   python3 validation/terrain-attention/oracle/attention_geotiff.py --check
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { attentionExpectedJson } from './support/demOracleFixtures';
import { extractEntry } from './helpers/zipReader';
import { DEM_PKG_OPTS, decodeBands, demResultFor } from './helpers/demPackageFixture';
import { inspectionOf } from './helpers/terrainInspection';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import {
  ATTENTION_PARAMS,
  ATTENTION_REASON_CODE as RC,
  ATTENTION_NO_DATA,
  TERRAIN_ATTENTION_METHOD_ID,
  TERRAIN_RESIDUAL_METHOD_ID,
  attentionLevel,
  demEvidenceRecord,
  demEvidenceTier,
  membersDifferingFromCanonical,
  reconstructionResidual,
  rebuildHeldOutCell,
  residualStride,
  terrainAttentionBands,
  terrainAttentionReadmeLines,
  verticalReferenceInUnit,
  writeTerrainAttentionGeoTiff,
  type AttentionInputs,
} from '../src/terrain/export/demAttention';
import { EVIDENCE_STATE_CODE, terrainEvidenceBands } from '../src/terrain/export/demEvidence';
import type { SensitivityMemberGrid } from '../src/terrain/export/demSensitivity';
import { method as getMethod } from '../src/science/methodRegistry';
import { sha256Hex } from '../src/terrain/export/sha256';
import { verifyScientificArtifactPassport } from '../src/science/scientificArtifactPassport';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';

// ── fixtures ────────────────────────────────────────────────────────────────

const COLS = 6;
const ROWS = 4;
const N = COLS * ROWS;

type HeightRule = (c: number, r: number) => number;

/** A fully measured grid with heights from `h`, 3 returns per cell, confidence 100. */
function grid(h: HeightRule, cols = COLS, rows = ROWS) {
  const n = cols * rows;
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) z[i] = h(i % cols, Math.floor(i / cols));
  return {
    z,
    counts: new Uint32Array(n).fill(3),
    coverage: new Uint8Array(n).fill(2),
    confidence: new Float32Array(n).fill(100),
    interpDistanceCells: new Float32Array(n),
    cols, rows, cellSizeM: 1, originH1: 0, originH2: 0,
  };
}

const flat: HeightRule = () => 100;
const step: HeightRule = (c) => (c < 3 ? 100 : 101);

function inputs(g: ReturnType<typeof grid>, over: Partial<AttentionInputs> = {}): AttentionInputs {
  return {
    cols: g.cols, rows: g.rows, coverage: g.coverage, interpDistanceCells: g.interpDistanceCells,
    confidence: g.confidence, cellState: new Uint8Array(g.cols * g.rows).fill(1),
    residual: reconstructionResidual(g).residual, sensitivityRange: null,
    verticalReference: 0.3, ...over,
  };
}

/**
 * The oracle grid: a step between columns 2 and 3, one interpolated cell
 * (index 8) two cells from data, one low-confidence interpolated cell (index
 * 14), a thin measured cell (index 7), one isolated measured cell (index 23) whose neighbours are not
 * measured, and one cell (index 0) with no height.
 */
function oracleGrid() {
  const g = grid(step);
  const hole = (i: number, dist: number, conf: number): void => {
    g.counts[i] = 0; g.coverage[i] = 1; g.interpDistanceCells[i] = dist; g.confidence[i] = conf;
  };
  hole(8, 2, 60);
  hole(14, 1, 20);
  for (const i of [16, 17, 22]) hole(i, 1, 80);
  g.confidence[7] = 5; // a thin measured cell: low support
  g.counts[0] = 0; g.coverage[0] = 0; g.z[0] = Number.NaN; g.interpDistanceCells[0] = Infinity; g.confidence[0] = 0;
  return g;
}

const resultFor = (g: ReturnType<typeof grid>, verticalUnitToMetres = 1) => demResultFor(g, verticalUnitToMetres);
const PKG_OPTS = DEM_PKG_OPTS;
const decodeByteBands = (bytes: Uint8Array) => decodeBands(bytes, (n) => new Uint8Array(n), 1, (dv, o) => dv.getUint8(o));

function members(g: ReturnType<typeof grid>, lift: number): SensitivityMemberGrid[] {
  const moved = Float32Array.from(g.z, (v, i) => (i % COLS === 5 ? v + lift : v));
  const base = { coverage: g.coverage, cols: g.cols, rows: g.rows, cellSizeM: 1, originH1: 0, originH2: 0 };
  return [
    { ...base, z: g.z },
    { ...base, z: moved },
    { ...base, z: g.z },
    { ...base, z: g.z },
  ];
}

// ── pre-registered values ───────────────────────────────────────────────────

describe('pre-registered attention values', () => {
  it('match validation/protocols/evidencedem-attention-v1.md', () => {
    expect(ATTENTION_PARAMS.longInterpolationCells).toBe(3);
    expect(ATTENTION_PARAMS.lowSupportConfidence).toBe(33);
    expect(ATTENTION_PARAMS.verticalReferenceM).toBe(0.3);
    expect([...ATTENTION_PARAMS.levelCuts]).toEqual([0.33, 0.67, 1.0]);
    expect(ATTENTION_PARAMS.residualSampleLimit).toBe(250_000);
    const doc = readFileSync(join(__dirname, '..', 'validation', 'protocols', 'evidencedem-attention-v1.md'), 'utf8');
    for (const s of ['250,000', 'R = 0.30 m', 'below 0.33', '0.67 to below 1.0', '/ 3', '/ 33']) expect(doc).toContain(s);
  });

  it('bands scores at the cut-offs', () => {
    expect([0, 0.3299, 0.33, 0.6699, 0.67, 0.9999, 1].map(attentionLevel)).toEqual([0, 0, 1, 1, 2, 2, 3]);
  });

  it('expresses R in the file unit, and has none when the unit is unresolved', () => {
    expect(verticalReferenceInUnit(1)).toBe(0.3);
    expect(verticalReferenceInUnit(0.3048)).toBeCloseTo(0.984252, 6);
    expect(verticalReferenceInUnit(null)).toBeNull();
  });

  it('registers both methods', () => {
    expect(getMethod(TERRAIN_ATTENTION_METHOD_ID)?.id).toBe(TERRAIN_ATTENTION_METHOD_ID);
    expect(getMethod(TERRAIN_RESIDUAL_METHOD_ID)?.id).toBe(TERRAIN_RESIDUAL_METHOD_ID);
  });

  it('is attention method version 2: skipped cells are unresolved, not level 0', () => {
    expect(getMethod(TERRAIN_ATTENTION_METHOD_ID)?.version).toBe(2);
    expect(getMethod(TERRAIN_RESIDUAL_METHOD_ID)?.version).toBe(1);
  });
});

// ── residual ────────────────────────────────────────────────────────────────

describe('reconstructionResidual', () => {
  it('is 0 on a flat plane', () => {
    const r = reconstructionResidual(grid(flat));
    expect(Array.from(r.residual)).toEqual(new Array(N).fill(0));
    expect(r).toMatchObject({ measuredCells: N, stride: 1, sampledCells: N, residualCells: N });
  });

  it('is high at a step and 0 away from it', () => {
    const r = reconstructionResidual(grid(step)).residual;
    for (let i = 0; i < N; i++) {
      const c = i % COLS;
      if (c === 2 || c === 3) expect(r[i], `cell ${i}`).toBeGreaterThan(0.2);
      else expect(r[i], `cell ${i}`).toBe(0);
    }
  });

  it('rebuilds only from measured 8-neighbours, NaN when there are none', () => {
    const g = oracleGrid();
    expect(rebuildHeldOutCell(g, 23)).toBeNaN();
    expect(reconstructionResidual(g).residual[23]).toBeNaN();
    // A far outlier two cells away does not move the rebuilt height.
    const far = grid(flat);
    far.z[5] = 500;
    expect(rebuildHeldOutCell(far, 7)).toBe(100);
  });

  it('samples every k-th measured cell in row order above the limit', () => {
    expect(residualStride(250_000)).toBe(1);
    expect(residualStride(250_001)).toBe(2);
    expect(residualStride(750_001)).toBe(4);
    const r = reconstructionResidual(grid(step), {}, 10);
    expect(r.stride).toBe(3);
    expect(r.sampledCells).toBe(8);
    for (let i = 0; i < N; i++) expect(Number.isNaN(r.residual[i]), `cell ${i}`).toBe(i % 3 !== 0);
  });
});

// ── attention ───────────────────────────────────────────────────────────────

describe('terrainAttentionBands', () => {
  it('is level 0 with no reason on a flat, fully measured plane', () => {
    const b = terrainAttentionBands(inputs(grid(flat)));
    expect(Array.from(b.level)).toEqual(new Array(N).fill(0));
    expect(Array.from(b.reason)).toEqual(new Array(N).fill(0));
  });

  it('flags the step with the residual as its reason', () => {
    const b = terrainAttentionBands(inputs(grid(step)));
    for (let i = 0; i < N; i++) {
      const c = i % COLS;
      if (c === 2 || c === 3) {
        expect(b.level[i], `cell ${i}`).toBeGreaterThan(0);
        expect(b.reason[i]).toBe(RC.RECONSTRUCTION_RESIDUAL);
      } else expect(b.level[i]).toBe(0);
    }
  });

  it('scores each input by its fixed rule', () => {
    const g = grid(flat);
    g.interpDistanceCells[0] = 1; // 1/3 -> level 1
    g.interpDistanceCells[1] = 2.1; // 0.7 -> level 2
    g.interpDistanceCells[2] = 5; // clipped 1 -> level 3
    g.confidence[3] = 10; // 1 - 10/33 = 0.697 -> level 2
    const state = new Uint8Array(N).fill(1);
    state[4] = EVIDENCE_STATE_CODE.edgeAffected;
    const sens = new Float32Array(N);
    sens[5] = 0.15; // 0.5 -> level 1
    const b = terrainAttentionBands(inputs(g, { cellState: state, sensitivityRange: sens }));
    expect(Array.from(b.level.slice(0, 6))).toEqual([1, 2, 3, 2, 3, 1]);
    expect(Array.from(b.reason.slice(0, 6))).toEqual([
      RC.LONG_INTERPOLATION, RC.LONG_INTERPOLATION, RC.LONG_INTERPOLATION,
      RC.LOW_SUPPORT, RC.EDGE_AFFECTED, RC.MODEL_SENSITIVITY,
    ]);
  });

  it('breaks a tie by vocabulary order', () => {
    const g = grid(flat);
    g.interpDistanceCells[0] = 3; // 1
    const state = new Uint8Array(N).fill(1);
    state[0] = EVIDENCE_STATE_CODE.edgeAffected; // 1
    const b = terrainAttentionBands(inputs(g, { cellState: state }));
    expect(b.reason[0]).toBe(RC.LONG_INTERPOLATION);
  });

  it('scores only the unit-free inputs when the vertical unit is unresolved', () => {
    const g = oracleGrid();
    const sens = new Float32Array(N).fill(5);
    const resolved = terrainAttentionBands(inputs(g));
    const b = terrainAttentionBands(inputs(g, { sensitivityRange: sens, verticalReference: null }));
    const reasons = new Set(b.reason);
    expect(reasons.has(RC.MODEL_SENSITIVITY)).toBe(false);
    expect(reasons.has(RC.RECONSTRUCTION_RESIDUAL)).toBe(false);
    expect(reasons.has(RC.UNRESOLVED)).toBe(false);
    // The unit-free inputs keep their levels: long interpolation, low support.
    expect([b.level[8], b.reason[8]]).toEqual([1, RC.LONG_INTERPOLATION]);
    expect([b.level[7], b.reason[7]]).toEqual([2, RC.LOW_SUPPORT]);
    // A step cell flagged only by the residual falls to 0 without a reason.
    expect(resolved.reason[3]).toBe(RC.RECONSTRUCTION_RESIDUAL);
    expect([b.level[3], b.reason[3]]).toEqual([0, RC.NONE]);
  });

  it('leaves a cell without a height at 0 and writes it as NoData', () => {
    const g = oracleGrid();
    const b = terrainAttentionBands(inputs(g));
    expect(b.level[0]).toBe(0);
    const tif = writeTerrainAttentionGeoTiff(b, g, { xllCorner: 0, yllCorner: 0, epsg: 32610, isGeographic: false, demValues: g.z });
    const [lv, rs] = decodeByteBands(tif);
    expect(lv[0]).toBe(ATTENTION_NO_DATA);
    expect(rs[0]).toBe(ATTENTION_NO_DATA);
  });
});

describe('cells the residual sampling skipped', () => {
  // Above the sample limit only every k-th measured cell is rebuilt. A skipped
  // cell has no residual, and must not read as level 0 ("no input reached its
  // reference") on the strength of an input that was never computed.
  const g = grid(flat);
  g.confidence[1] = 0; // a skipped cell another input already flags
  const res = reconstructionResidual(g, {}, 10);
  const b = terrainAttentionBands(inputs(g, { residual: res.residual, residualUnsampled: res.unsampled }));

  it('marks each skipped cell unresolved, NoData in band 1', () => {
    expect(res.stride).toBe(3);
    for (let i = 0; i < N; i++) {
      if (i % 3 === 0) {
        expect([b.level[i], b.reason[i]], `sampled ${i}`).toEqual([0, RC.NONE]);
      } else if (i === 1) {
        expect([b.level[i], b.reason[i]], 'flagged by support').toEqual([3, RC.LOW_SUPPORT]);
      } else {
        expect([b.level[i], b.reason[i]], `skipped ${i}`).toEqual([ATTENTION_NO_DATA, RC.UNRESOLVED]);
      }
    }
  });

  it('leaves skipped cells unmarked when the vertical inputs are not scored', () => {
    const u = terrainAttentionBands(inputs(g, { residual: res.residual, residualUnsampled: res.unsampled, verticalReference: null }));
    expect(u.level[2]).toBe(0);
    expect(u.reason[2]).toBe(RC.NONE);
  });

  it('records the skipped cells in the passport and the README only when sampled', () => {
    const rec = demEvidenceRecord({ tier: 'T2', residual: res, verticalReference: 0.3, verticalUnit: 'metre', sensitivityGrids: null });
    expect(rec.attention!.residual.unsampledCells).toBe(res.measuredCells - res.sampledCells);
    const text = terrainAttentionReadmeLines('a.tif', rec).join('\n');
    expect(text).toContain('8 unresolved');
    const full = demEvidenceRecord({ tier: 'T2', residual: reconstructionResidual(g), verticalReference: 0.3, verticalUnit: 'metre', sensitivityGrids: null });
    expect('unsampledCells' in full.attention!.residual).toBe(false);
    expect(terrainAttentionReadmeLines('a.tif', full).join('\n')).toContain('Codes 6 to 8 are reserved.');
  });

  it('writes a grid above the sample limit: skipped cells NoData in band 1, 8 in band 2', () => {
    const big = grid(flat, 600, 500); // 300,000 measured cells, above the 250,000 limit
    const r = reconstructionResidual(big);
    expect(r.unsampled).not.toBeNull();
    const bb = terrainAttentionBands(inputs(big, { residual: r.residual, residualUnsampled: r.unsampled }));
    const tif = writeTerrainAttentionGeoTiff(bb, big, { xllCorner: 0, yllCorner: 0, epsg: 32610, isGeographic: false, demValues: big.z });
    const [lv, rs] = decodeByteBands(tif);
    let skipped = 0;
    for (let i = 0; i < big.z.length; i++) {
      if (r.unsampled![i] === 1) {
        skipped++;
        expect(lv[i]).toBe(ATTENTION_NO_DATA);
        expect(rs[i]).toBe(RC.UNRESOLVED);
      }
    }
    expect(skipped).toBe(r.measuredCells - r.sampledCells);
    expect(skipped).toBeGreaterThan(0);
  });

  it('has no mask, and changes nothing, when every cell was rebuilt', () => {
    expect(reconstructionResidual(g).unsampled).toBeNull();
  });
});

// ── tiers ───────────────────────────────────────────────────────────────────

describe('DEM evidence tier', () => {
  it('reflects only what the package contains', () => {
    const t = (passport: boolean, evidence: boolean, sensitivity: boolean, attention: boolean, verticalResolved = true) =>
      demEvidenceTier({ passport, evidence, sensitivity, attention, verticalResolved });
    expect(t(false, false, false, false)).toBe('T0');
    expect(t(true, false, false, false)).toBe('T1');
    expect(t(true, true, false, true)).toBe('T2');
    expect(t(true, true, true, false)).toBe('T2');
    expect(t(true, true, true, true)).toBe('T3');
    expect(t(true, true, true, true, false)).toBe('T2');
  });

  it('counts ensemble members that differ from the canonical run', () => {
    const g = grid(flat);
    expect(membersDifferingFromCanonical(members(g, 0))).toBe(0);
    expect(membersDifferingFromCanonical(members(g, 0.5))).toBe(1);
  });
});

// ── package ─────────────────────────────────────────────────────────────────

describe('terrain_attention.tif in the DEM package', () => {
  const g = oracleGrid();
  const ON = { ...PKG_OPTS, attention: true } as const;
  const def = buildDemPackage(resultFor(g), ON);
  const withSens = buildDemPackage(resultFor(g), { ...ON, sensitivityGrids: members(g, 0.5) });
  const text = (zip: Uint8Array, name: string) => new TextDecoder().decode(extractEntry(zip, name)!);
  const passportOf = (zip: Uint8Array) => JSON.parse(text(zip, 'terrain-dtm.tif.olv-passport.json'));

  it('is written on request beside the evidence raster, and the package is T2', () => {
    expect(extractEntry(def, 'terrain_attention.tif')).not.toBeNull();
    const p = passportOf(def);
    expect(p.demEvidence.tier).toBe('T2');
    expect(p.demEvidence.sensitivity).toBeNull();
    expect(p.demEvidence.attention.residual).toMatchObject({ stride: 1, sampleLimit: 250_000 });
    expect(p.demEvidence.attention.verticalReference).toEqual({ metres: 0.3, inFileUnit: 0.3, unit: 'm' });
    expect(text(def, 'terrain-README.txt')).toContain('T2: evidence-mapped');
  });

  it('is T3 only with sensitivity, and states how many members differed', () => {
    const p = passportOf(withSens);
    expect(p.demEvidence.tier).toBe('T3');
    expect(p.demEvidence.sensitivity).toEqual({ members: 4, membersDifferingFromCanonical: 1 });
    const readme = text(withSens, 'terrain-README.txt');
    expect(readme).toContain('T3: internally examined');
    expect(readme).toContain('1 of 3 ensemble members');
  });

  it('adds MODEL_SENSITIVITY to the reasons only when sensitivity was requested', () => {
    const [, rDef] = decodeByteBands(extractEntry(def, 'terrain_attention.tif')!);
    const [, rSens] = decodeByteBands(extractEntry(withSens, 'terrain_attention.tif')!);
    expect(Array.from(rDef)).not.toContain(RC.MODEL_SENSITIVITY);
    expect(Array.from(rSens)).toContain(RC.MODEL_SENSITIVITY);
  });

  it('is bound into the DTM passport and verifies', () => {
    const p = passportOf(withSens);
    const names = p.companions.map((c: { filename: string }) => c.filename);
    expect(names).toEqual(['terrain_evidence.tif', 'terrain_sensitivity.tif', 'terrain_attention.tif']);
    const companionBytes = Object.fromEntries(names.map((n: string) => [n, extractEntry(withSens, n)!]));
    expect(verifyScientificArtifactPassport(p, { artifactBytes: extractEntry(withSens, 'terrain-dtm.tif')!, companionBytes }))
      .toBe('VERIFIED');
    expect(text(withSens, 'SHA256SUMS.txt')).toContain('terrain_attention.tif');
  });

  it('describes the rules in the README in plain terms', () => {
    const readme = text(def, 'terrain-README.txt');
    const section = readme.slice(readme.indexOf('Terrain attention ('), readme.indexOf('DEM evidence tier'));
    expect(section).toContain('evidencedem-attention-v1.md');
    expect(section).toContain('R is 0.3 m');
    expect(section).not.toMatch(/accura|uncertainty|confidence interval|\berror\b/i);
  });

  it('uses R in feet on a foot-vertical grid', () => {
    const p = passportOf(buildDemPackage(resultFor(g, 0.3048), { ...ON, verticalUnitToMetres: 0.3048 }));
    expect(p.demEvidence.attention.verticalReference.unit).toBe('ft');
    expect(p.demEvidence.attention.verticalReference.inFileUnit).toBeCloseTo(0.984252, 6);
  });

  it('caps the tier at T2 and says why when the vertical unit is unresolved', () => {
    const r = { ...resultFor(g), verticalScaleResolved: false } as ReturnType<typeof resultFor>;
    const zip = buildDemPackage(r, { ...ON, sensitivityGrids: members(g, 0.5) });
    const p = passportOf(zip);
    expect(p.demEvidence.tier).toBe('T2');
    expect(p.demEvidence.attention.verticalInputs).toBe('vertical inputs not scored: vertical unit unresolved');
    expect(p.demEvidence.attention.scoredInputs).toEqual(['LONG_INTERPOLATION', 'LOW_SUPPORT', 'EDGE_AFFECTED']);
    const readme = text(zip, 'terrain-README.txt');
    expect(readme).toContain('Vertical inputs not scored: vertical unit unresolved');
    expect(readme).toContain('At most T2: vertical inputs not scored: vertical unit unresolved.');
  });

  it('states that level 0 is not a verified surface, and that the code table is versioned', () => {
    const readme = text(def, 'terrain-README.txt');
    expect(readme).toContain('Level 0 means no scored input reached its reference');
    expect(readme).toContain('code table is part of the method version');
  });

  it('is off by default, and T3 then needs it', () => {
    const zip = buildDemPackage(resultFor(g), PKG_OPTS);
    expect(extractEntry(zip, 'terrain_attention.tif')).toBeNull();
    expect(passportOf(zip).demEvidence.tier).toBe('T2');
    const sensOnly = buildDemPackage(resultFor(g), { ...PKG_OPTS, sensitivityGrids: members(g, 0.5) });
    expect(passportOf(sensOnly).demEvidence.tier).toBe('T2');
    expect(text(zip, 'terrain-README.txt')).not.toContain('Terrain attention (');
  });

  it('is deterministic', () => {
    const again = buildDemPackage(resultFor(oracleGrid()), ON);
    expect(sha256Hex(extractEntry(again, 'terrain_attention.tif')!)).toBe(sha256Hex(extractEntry(def, 'terrain_attention.tif')!));
    expect(text(again, 'terrain-dtm.tif.olv-passport.json')).toBe(text(def, 'terrain-dtm.tif.olv-passport.json'));
  });
});

// ── the terrain inspection shows what the package writes ────────────────────

describe('the inspection and the exported attention raster', () => {
  /** Compares both bands at every cell and returns how many cells the DEM writes a height for. */
  function sameBands(result: ReturnType<typeof resultFor>, opts: Partial<Parameters<typeof buildDemPackage>[1]> = {}): { valid: number; shown: ReturnType<typeof inspectionOf> } {
    const o = { ...PKG_OPTS, ...opts, attention: true };
    const [lv, rs] = decodeByteBands(extractEntry(buildDemPackage(result, o), 'terrain_attention.tif')!);
    const shown = inspectionOf(result, o, o.sensitivityGrids ?? null);
    let valid = 0;
    for (let i = 0; i < shown.mask.length; i++) {
      if (shown.mask[i] === 0) {
        expect([lv[i], rs[i]], `cell ${i} has no height`).toEqual([ATTENTION_NO_DATA, ATTENTION_NO_DATA]);
        continue;
      }
      valid++;
      if (lv[i] !== shown.level[i] || rs[i] !== shown.reason[i]) {
        expect([shown.level[i], shown.reason[i]], `cell ${i}`).toEqual([lv[i], rs[i]]);
      }
    }
    return { valid, shown };
  }
  const g = oracleGrid();

  it('agree at every valid cell without sensitivity, with a cell that has no height', () => {
    const { valid, shown } = sameBands(resultFor(g));
    expect(valid).toBe(N - 1);
    expect(shown.sensitivityIncluded).toBe(false);
    expect(shown.counts).toMatchObject({ measured: 18, interpolated: 5, missing: 1, sampled: 18, reconstructed: 17, unsampled: 0, stride: 1, unresolved: 0 });
    expect(shown.counts.levels.reduce((a, b) => a + b, 0)).toBe(N - 1);
  });

  it('agree at every valid cell with sensitivity', () => {
    const { shown } = sameBands(resultFor(g), { sensitivityGrids: members(g, 0.5) });
    expect(shown.sensitivityIncluded).toBe(true);
    expect(Array.from(shown.reason)).toContain(RC.MODEL_SENSITIVITY);
  });

  it('agree when the vertical unit is unresolved, with neither vertical input scored', () => {
    const r = { ...resultFor(g), verticalScaleResolved: false } as ReturnType<typeof resultFor>;
    const { shown } = sameBands(r, { sensitivityGrids: members(g, 0.5) });
    expect(Array.from(shown.reason)).not.toContain(RC.MODEL_SENSITIVITY);
    expect(Array.from(shown.reason)).not.toContain(RC.RECONSTRUCTION_RESIDUAL);
  });

  it.each([
    ['feet', 0.3048, { linearUnit: 'foot', verticalUnitToMetres: 0.3048 }],
    ['US survey feet', 1200 / 3937, { linearUnit: 'us-survey-foot', verticalUnitToMetres: 1200 / 3937 }],
    ['a unit known by its factor', 1, { linearUnit: 'unknown', horizontalUnitToMetres: 0.01 }],
    ['degrees', 1, { isGeographic: true, worldOrigin: { x: -120, y: 45 } }],
    ['no survey position', 1, { worldOrigin: undefined }],
  ] as const)('agree on a grid in %s', (_name, unit, opts) => {
    const uneven = grid((c, r) => 100 + 0.17 * c * r + (c > 2 ? 0.4 : 0));
    sameBands(resultFor(uneven, unit), { ...opts, sensitivityGrids: members(uneven, 0.2) });
  });

  it('agree above the residual sample limit, where skipped cells have no level', () => {
    const { valid, shown } = sameBands(resultFor(grid((c) => (c < 300 ? 100 : 101), 600, 500)));
    expect(valid).toBe(300_000);
    expect(shown.counts).toMatchObject({ measured: 300_000, sampled: 150_000, reconstructed: 150_000, unsampled: 150_000, stride: 2, unresolved: 150_000 });
    expect(shown.level[1]).toBe(ATTENTION_NO_DATA);
    expect(shown.labels[1]).toBe(0);
  });

  it('leave the grid as it was', () => {
    const r = resultFor(g);
    const before = structuredClone(r.dtm);
    inspectionOf(r, PKG_OPTS, members(g, 0.5));
    expect(r.dtm).toEqual(before);
  });
});

// ── independent-oracle fixture ──────────────────────────────────────────────

describe('terrain attention oracle fixture', () => {
  const DIR = join(__dirname, '..', 'validation', 'terrain-attention', 'fixture');
  const g = oracleGrid();
  const sens = new Float32Array(N);
  sens[11] = 0.25; // score 0.833, level 2
  sens[10] = 0.5; // clipped 1, level 3, unless the residual ties it first
  const ev = terrainEvidenceBands(g as unknown as DtmGrid);
  const res = reconstructionResidual(g);
  const inp = inputs(g, { cellState: ev.cellState, residual: res.residual, sensitivityRange: sens });
  const b = terrainAttentionBands(inp);
  const geo = { xllCorner: 600000, yllCorner: 4000000, epsg: 32610, isGeographic: false, demValues: g.z };
  const bytes = writeTerrainAttentionGeoTiff(b, g, geo);
  // The record the Python reader checks; shared with the DEM package driver.
  const json = attentionExpectedJson({ grid: g, inputs: inp, residual: res, bands: b, geo, bytes });
  if (process.env.OLV_WRITE_ATTENTION_FIXTURE === '1') {
    writeFileSync(join(DIR, 'terrain_attention.tif'), bytes);
    writeFileSync(join(DIR, 'expected.json'), json);
  }

  it('covers every reason the fixture can produce', () => {
    const reasons = new Set(b.reason);
    for (const code of [RC.LONG_INTERPOLATION, RC.LOW_SUPPORT, RC.EDGE_AFFECTED, RC.MODEL_SENSITIVITY, RC.RECONSTRUCTION_RESIDUAL]) {
      expect(reasons.has(code), `reason ${code}`).toBe(true);
    }
  });

  it('the committed GeoTIFF and expectations match what the writer produces now', () => {
    expect(sha256Hex(new Uint8Array(readFileSync(join(DIR, 'terrain_attention.tif'))))).toBe(sha256Hex(bytes));
    expect(readFileSync(join(DIR, 'expected.json'), 'utf8')).toBe(json);
  });
});
