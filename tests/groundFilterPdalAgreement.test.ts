/**
 * groundFilterPdalAgreement.test.ts — the OpenLiDARViewer side of the two PDAL
 * studies, and the file that computes their numbers.
 *
 * Every cross-implementation comparison in this repository before these two
 * started from a DEM. `tests/rasterAgreementMatrix.test.ts` compares raster
 * kernels against GDAL, which says whether our Horn kernel matches another Horn
 * kernel; it says nothing about the path a survey actually takes, which starts
 * at returns. These studies start at returns: `classifyGroundSmrf` against
 * `filters.smrf`, and `rasterizeDtm` against `writers.gdal`.
 *
 * This file promotes nothing. `docs/validation/claim-register.yaml` and
 * `REFERENCE_SLOTS` in `src/validation/crossCheck.ts` are untouched.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * EVIDENCE LEVEL
 * ─────────────────────────────────────────────────────────────────────────────
 * The scenes are synthetic and their ground membership is known by
 * construction, so the leg that compares our filter against those labels is E3
 * — one implementation against a generator this project also wrote, however
 * many scenes there are. It is E4 only where a second independent
 * implementation produced the reference. Every leg written to `results.json`
 * carries `reference` and `evidenceLevel`, and only the PDAL legs are
 * cross-implementation.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * NOTHING IS INFERRED, AND NOTHING IS SUBSTITUTED
 * ─────────────────────────────────────────────────────────────────────────────
 * If a PDAL output is missing, its leg is recorded `unavailable` and no number
 * is written for it. A zero, or an inferred pass, would be a fabricated
 * reference. If the reference output does not line up with the fixture row for
 * row, the leg is `invalid` and its numbers must not be read: two arrays
 * compared under a silent index shift produce a disagreement that describes the
 * shift and nothing else.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ROW ORDER
 * ─────────────────────────────────────────────────────────────────────────────
 * ESRI ASCII Grid writes the NORTHERNMOST row first. `rasterizeDtm` indexes row
 * 0 at the minimum of the second horizontal axis, which is south. The PDAL grid
 * is flipped on the way in so both sides are in the same frame. The v0.4.3
 * aspect mirror recorded in `src/terrain/ground/terrainDerivatives.ts` came from
 * getting this wrong, and `catches a row-order flip in the DTM comparison`
 * injects exactly that fault to show the comparison would catch it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE GATES ARE NOT DEFINED HERE
 * ─────────────────────────────────────────────────────────────────────────────
 * They are defined in the study manifests under
 * `validation/cross-implementation/studies/`, which were committed at `pending`
 * before any of this ran, and this file READS them. `the frozen gates match the
 * registered manifests` asserts the two agree, so a gate loosened in one place
 * and not the other fails rather than quietly disagreeing.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { evidenceFiles } from './support/evidenceFiles';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { classifyGroundSmrf } from '../src/terrain/ground/groundFilter';
import { rasterizeDtm } from '../src/terrain/ground/rasterizeDtm';
import { buildDsm } from '../src/terrain/surface/buildDsm';
import { classificationAgreement, specificity } from '../src/validation/classificationAgreement';
import type { ClassLabel, ClassificationAgreement } from '../src/validation/classificationAgreement';
import { compareGrids } from '../src/validation/gridAgreement';
import type { GridSpec, Raster } from '../src/validation/gridAgreement';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import {
  FIXTURES,
  PIPELINE_DIR,
  EXTENT_M,
  DTM_CELL_M,
  parseFixtureCsv,
  parseTruth,
} from '../scripts/generate-point-cloud-fixtures.mjs';
import type { PointCloudFixtureSpec, FixturePoint } from '../scripts/generate-point-cloud-fixtures.mjs';
import { PARAMS } from '../scripts/run-pdal-reference.mjs';
import { PARAMS_DSM } from '../scripts/run-pdal-dsm-reference.mjs';

const FIXTURE_DIR = resolve(PIPELINE_DIR, 'fixtures');
const PDAL_DIR = resolve(PIPELINE_DIR, 'pdal');
const OLV_DIR = resolve(PIPELINE_DIR, 'olv');
const STUDIES_DIR = resolve(PIPELINE_DIR, '../studies');

const GROUND_STUDY = 'GROUND-FILTER-PDAL-SMRF.study.json';
const DTM_STUDY = 'DTM-PDAL-WRITERS-GDAL.study.json';
const DSM_STUDY = 'DSM-PDAL-WRITERS-GDAL.study.json';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * The OLV outputs and results files under pdal-pipeline/ are committed
 * evidence. An ordinary run compares what it computes with them and reports a
 * missing or changed file; only `npm run validation:pdal:update` writes them.
 */
const evidence = evidenceFiles({
  write: process.env.PDAL_STUDY_WRITE === '1',
  updateCommand: 'npm run validation:pdal:update',
});
const writeOrVerify = evidence.writeOrVerify;

/** UTF-16 code-unit order. Never `localeCompare`: a digest may not move with a locale. */
const byCodeUnit = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

interface StudyMetrics {
  toleranceAbs: number;
  toleranceUnit: string;
  minimumComparableCells: number;
  requiredWithinToleranceFraction: number;
}

function studyMetrics(file: string): StudyMetrics {
  const m = JSON.parse(readFileSync(resolve(STUDIES_DIR, file), 'utf8')) as { metrics: StudyMetrics };
  return m.metrics;
}

const GROUND_GATE = studyMetrics(GROUND_STUDY);
const DTM_GATE = studyMetrics(DTM_STUDY);
const DSM_GATE = studyMetrics(DSM_STUDY);

/**
 * How far a reference coordinate may sit from the fixture coordinate it is
 * supposed to be, in metres, before the leg is called invalid.
 *
 * The fixtures are written at three decimals and PDAL echoes them at six, so
 * the difference is exactly zero when the rows correspond. A millionth of a
 * metre is a float-representation allowance, not a matching allowance: the
 * nearest DIFFERENT return in any fixture is millimetres away, so no row shift
 * can slip under this.
 */
const ROW_ALIGNMENT_EPSILON_M = 1e-6;

// ── reading the reference side ──────────────────────────────────────────────

interface PdalLabelled {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly classification: number;
}

/** Parse `writers.text` output written with `order: "X,Y,Z,Classification"`. */
function parsePdalText(text: string): PdalLabelled[] {
  const lines = text.split('\n');
  const header = lines[0]?.replace(/"/g, '');
  if (header !== 'X,Y,Z,Classification') {
    throw new Error(`unexpected PDAL text header: ${JSON.stringify(lines[0])}`);
  }
  const out: PdalLabelled[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '') continue;
    const f = lines[i].split(',');
    if (f.length !== 4) throw new Error(`PDAL row ${i} has ${f.length} fields, expected 4`);
    out.push({ x: Number(f[0]), y: Number(f[1]), z: Number(f[2]), classification: Number(f[3]) });
  }
  return out;
}

interface AsciiGrid {
  readonly ncols: number;
  readonly nrows: number;
  readonly xllcorner: number;
  readonly yllcorner: number;
  readonly cellsize: number;
  readonly nodata: number;
  /** Row-major, NORTH first, exactly as the file stores it. */
  readonly values: Float64Array;
}

function parseAsciiGrid(text: string): AsciiGrid {
  const head: Record<string, number> = {};
  const lines = text.split('\n');
  let i = 0;
  for (; i < lines.length; i++) {
    const m = lines[i].trim().match(/^([A-Za-z_]+)\s+(\S+)$/);
    if (!m) break;
    head[m[1].toLowerCase()] = Number(m[2]);
  }
  const need = ['ncols', 'nrows', 'xllcorner', 'yllcorner', 'cellsize', 'nodata_value'];
  for (const k of need) {
    if (!(k in head)) throw new Error(`ASCII grid header is missing ${k}`);
  }
  const ncols = head.ncols;
  const nrows = head.nrows;
  const values = new Float64Array(ncols * nrows);
  let n = 0;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    for (const tok of line.split(/\s+/)) {
      if (n >= values.length) throw new Error('ASCII grid holds more values than ncols x nrows');
      values[n++] = Number(tok);
    }
  }
  if (n !== values.length) throw new Error(`ASCII grid holds ${n} values, expected ${values.length}`);
  return {
    ncols,
    nrows,
    xllcorner: head.xllcorner,
    yllcorner: head.yllcorner,
    cellsize: head.cellsize,
    nodata: head.nodata_value,
    values,
  };
}

/**
 * Flip a north-first grid into south-first order.
 *
 * Written as its own function rather than folded into the reader so the fault
 * injection in `catches a row-order flip in the DTM comparison` can skip it and
 * feed the comparison the unflipped grid, which is precisely the defect.
 */
function flipRows(values: Float64Array, ncols: number, nrows: number): Float64Array {
  const out = new Float64Array(values.length);
  for (let r = 0; r < nrows; r++) {
    const src = (nrows - 1 - r) * ncols;
    out.set(values.subarray(src, src + ncols), r * ncols);
  }
  return out;
}

/** Write (or verify) an ESRI ASCII Grid in the same shape the reference side uses. */
function writeAsciiGrid(path: string, label: string, g: Omit<AsciiGrid, 'values'>, northFirst: Float64Array): string {
  const lines = [
    `ncols        ${g.ncols}`,
    `nrows        ${g.nrows}`,
    `xllcorner    ${g.xllcorner.toFixed(12)}`,
    `yllcorner    ${g.yllcorner.toFixed(12)}`,
    `cellsize     ${g.cellsize.toFixed(12)}`,
    `NODATA_value ${g.nodata.toFixed(6)}`,
  ];
  for (let r = 0; r < g.nrows; r++) {
    const row: string[] = [];
    for (let c = 0; c < g.ncols; c++) row.push(northFirst[r * g.ncols + c].toFixed(6));
    lines.push(row.join(' ') + ' ');
  }
  const text = lines.join('\n') + '\n';
  writeOrVerify(path, text, label);
  return text;
}

// ── the ground-filter study ─────────────────────────────────────────────────

type LegStatus = 'ok' | 'unavailable' | 'invalid';

interface GroundLeg {
  fixtureId: string;
  datasetId: string;
  status: LegStatus;
  reason?: string;
  reference: 'PDAL';
  evidenceLevel: 'E4';
  returns?: number;
  evaluated?: number;
  agreeingReturns?: number;
  agreementFraction?: number;
  onlyOlvGround?: number;
  onlyPdalGround?: number;
  groundIoU?: number | null;
  mcc?: number;
  unexpectedClassifications?: number;
  /**
   * The returns the two sides labelled differently, split by what the generator
   * called them.
   *
   * Without the split a disagreement count says only that the two differ. With
   * it, a reader can see WHICH side moved away from the scene as built, which is
   * the difference between "two implementations diverge" and "one of them is
   * rejecting bare earth". It is an E3 reading and is reported apart from the E4
   * agreement figure the gate is about.
   */
  disagreementByTruth?: {
    reference: 'by-construction';
    evidenceLevel: 'E3';
    /** Disagreeing returns the generator created as bare earth. */
    truthGround: number;
    /** Disagreeing returns the generator created as an object or a blunder. */
    truthNonGround: number;
  };
  /** The E3 leg: each side's labels against the labels the generator assigned. */
  truthLeg?: {
    reference: 'by-construction';
    evidenceLevel: 'E3';
    olvBalancedAccuracy: number | null;
    pdalBalancedAccuracy: number | null;
  };
}

const olvLabel = (g: number): ClassLabel => (g === 1 ? 'ground' : 'non-ground');

/**
 * A leg and the comparison it was reduced from.
 *
 * `results-ground-filter.json` is a derived artifact the study manifest carries
 * a digest over, so `leg` is exactly what that file records and nothing is
 * added to it here. The full confusion metrics go to a companion file instead,
 * and they read `cmp` and the two label arrays this carries so the pooled and
 * per-category figures come from `classificationAgreement` on the real labels
 * rather than from a second average of the per-scene numbers. All three are
 * absent on a leg that did not run.
 */
interface GroundLegRun {
  leg: GroundLeg;
  cmp?: ClassificationAgreement;
  refLabels?: ClassLabel[];
  olvLabels?: ClassLabel[];
}

function runGroundLeg(spec: PointCloudFixtureSpec): GroundLegRun {
  const base: GroundLeg = {
    fixtureId: spec.id,
    datasetId: spec.datasetId,
    status: 'ok',
    reference: 'PDAL',
    evidenceLevel: 'E4',
  };
  const refPath = resolve(PDAL_DIR, `${spec.id}__smrf.csv`);
  if (!existsSync(refPath)) {
    return {
      leg: {
        ...base,
        status: 'unavailable',
        reason: `no PDAL output at pdal/${spec.id}__smrf.csv; run scripts/run-pdal-reference.mjs`,
      },
    };
  }

  const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
  const truth = parseTruth(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.truth`), 'utf8'));
  const ref = parsePdalText(readFileSync(refPath, 'utf8'));

  if (ref.length !== points.length) {
    return {
      leg: {
        ...base,
        status: 'invalid',
        reason: `PDAL returned ${ref.length} returns for a fixture of ${points.length}`,
      },
    };
  }
  for (let i = 0; i < points.length; i++) {
    if (
      Math.abs(ref[i].x - points[i].x) > ROW_ALIGNMENT_EPSILON_M ||
      Math.abs(ref[i].y - points[i].y) > ROW_ALIGNMENT_EPSILON_M ||
      Math.abs(ref[i].z - points[i].z) > ROW_ALIGNMENT_EPSILON_M
    ) {
      return {
        leg: {
          ...base,
          status: 'invalid',
          reason: `PDAL row ${i} does not hold the fixture's return; the two sides are not aligned and no agreement figure from them would mean anything`,
        },
      };
    }
  }

  const p = PARAMS.smrf;
  const olv = classifyGroundSmrf(points as readonly TerrainPoint[], {
    cellSizeM: p.cell,
    maxWindowCells: p.window,
    slope: p.slope,
    elevationThresholdM: p.threshold,
    scalingFactorM: p.scalar,
    // PDAL's SMRF has no cap on the slope-scaled threshold and ours defaults to
    // 2.5 m. Disabled here so the two run the same model; the default is a
    // deliberate difference from the published filter and is out of this
    // study's scope, which the manifest says.
    maxElevationThresholdM: Infinity,
    floorPercentile: 0,
    verticalAxis: 'z',
  });

  let unexpected = 0;
  const refLabels: ClassLabel[] = [];
  for (const r of ref) {
    if (r.classification === p.groundClass) refLabels.push('ground');
    else if (r.classification === p.otherClass) refLabels.push('non-ground');
    else {
      unexpected++;
      refLabels.push('unclassified');
    }
  }
  const olvLabels: ClassLabel[] = Array.from(olv.isGround, olvLabel);

  const cmp = classificationAgreement(refLabels, olvLabels, { minPairs: 1 });
  if (cmp.status === 'refused') {
    return { leg: { ...base, status: 'invalid', reason: `agreement refused: ${cmp.reason} — ${cmp.detail}` } };
  }

  const truthLabels: ClassLabel[] = Array.from(truth, olvLabel);
  const olvVsTruth = classificationAgreement(truthLabels, olvLabels);
  const pdalVsTruth = classificationAgreement(truthLabels, refLabels);

  const agreeing = cmp.confusion.truePositive + cmp.confusion.trueNegative;
  let disagreeTruthGround = 0;
  let disagreeTruthNonGround = 0;
  for (let i = 0; i < olvLabels.length; i++) {
    if (olvLabels[i] === refLabels[i]) continue;
    if (truth[i] === 1) disagreeTruthGround++;
    else disagreeTruthNonGround++;
  }

  return {
    leg: {
      ...base,
      returns: points.length,
      evaluated: cmp.evaluated,
      agreeingReturns: agreeing,
      agreementFraction: agreeing / cmp.evaluated,
      // Ground is the positive class and the reference is the truth argument, so
      // a false positive is a return only WE call ground.
      onlyOlvGround: cmp.confusion.falsePositive,
      onlyPdalGround: cmp.confusion.falseNegative,
      groundIoU: cmp.groundIoU,
      mcc: cmp.mcc,
      unexpectedClassifications: unexpected,
      disagreementByTruth: {
        reference: 'by-construction',
        evidenceLevel: 'E3',
        truthGround: disagreeTruthGround,
        truthNonGround: disagreeTruthNonGround,
      },
      truthLeg: {
        reference: 'by-construction',
        evidenceLevel: 'E3',
        olvBalancedAccuracy: olvVsTruth.status === 'compared' ? olvVsTruth.balancedAccuracy : null,
        pdalBalancedAccuracy: pdalVsTruth.status === 'compared' ? pdalVsTruth.balancedAccuracy : null,
      },
    },
    cmp,
    refLabels,
    olvLabels,
  };
}

// ── the DTM study ───────────────────────────────────────────────────────────

interface DtmLeg {
  fixtureId: string;
  datasetId: string;
  status: LegStatus;
  reason?: string;
  reference: 'PDAL';
  evidenceLevel: 'E4';
  cells?: number;
  comparableCells?: number;
  bothNodata?: number;
  onlyPdal?: number;
  onlyOlv?: number;
  withinToleranceFraction?: number | null;
  maxAbsErrorM?: number | null;
  rmseM?: number | null;
  meanSignedErrorM?: number | null;
}

const DTM_CELLS = Math.round(EXTENT_M / DTM_CELL_M);

const DTM_SPEC: GridSpec = {
  originX: PARAMS.dtm.originX,
  originY: PARAMS.dtm.originY,
  cellSize: PARAMS.dtm.resolution,
  width: DTM_CELLS,
  height: DTM_CELLS,
};

/** Our DTM for one bare-earth fixture, in south-first row order. */
function olvDtm(points: readonly FixturePoint[]): Float64Array {
  const all = new Uint8Array(points.length).fill(1);
  const dem = rasterizeDtm(points as readonly TerrainPoint[], all, {
    aggregation: 'min',
    grid: {
      originH1: PARAMS.dtm.originX,
      originH2: PARAMS.dtm.originY,
      cols: DTM_CELLS,
      rows: DTM_CELLS,
      cellSizeM: PARAMS.dtm.resolution,
    },
    verticalAxis: 'z',
  });
  return Float64Array.from(dem.z);
}

function runDtmLeg(spec: PointCloudFixtureSpec): { leg: DtmLeg; olvSouthFirst?: Float64Array; grid?: AsciiGrid } {
  const base: DtmLeg = {
    fixtureId: spec.id,
    datasetId: spec.datasetId,
    status: 'ok',
    reference: 'PDAL',
    evidenceLevel: 'E4',
  };
  const refPath = resolve(PDAL_DIR, `${spec.id}__dtm-min.asc`);
  if (!existsSync(refPath)) {
    return {
      leg: {
        ...base,
        status: 'unavailable',
        reason: `no PDAL raster at pdal/${spec.id}__dtm-min.asc; run scripts/run-pdal-reference.mjs`,
      },
    };
  }
  const grid = parseAsciiGrid(readFileSync(refPath, 'utf8'));
  if (grid.ncols !== DTM_CELLS || grid.nrows !== DTM_CELLS || grid.cellsize !== PARAMS.dtm.resolution) {
    return {
      leg: {
        ...base,
        status: 'invalid',
        reason: `PDAL raster is ${grid.ncols}x${grid.nrows} at ${grid.cellsize} m, expected ${DTM_CELLS}x${DTM_CELLS} at ${PARAMS.dtm.resolution} m`,
      },
    };
  }

  const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
  const ours = olvDtm(points);
  const theirs = flipRows(grid.values, grid.ncols, grid.nrows);

  const a: Raster = { spec: DTM_SPEC, values: theirs, nodata: PARAMS.dtm.nodata };
  const b: Raster = { spec: DTM_SPEC, values: ours, nodata: null };
  const cmp = compareGrids(a, b, { tolerance: DTM_GATE.toleranceAbs, minCells: 1 });
  if (cmp.status === 'refused') {
    return { leg: { ...base, status: 'invalid', reason: `grid comparison refused: ${cmp.reason} — ${cmp.detail}` } };
  }

  return {
    leg: {
      ...base,
      cells: cmp.cells,
      comparableCells: cmp.mask.bothValid,
      bothNodata: cmp.mask.bothNodata,
      onlyPdal: cmp.mask.onlyA,
      onlyOlv: cmp.mask.onlyB,
      withinToleranceFraction: cmp.value.withinToleranceFraction,
      maxAbsErrorM: cmp.value.maxAbsError,
      rmseM: cmp.value.rmse,
      meanSignedErrorM: cmp.value.meanSignedError,
    },
    olvSouthFirst: ours,
    grid,
  };
}

// ── the DSM study ───────────────────────────────────────────────────────────
//
// The mirror of the DTM study with min -> max. `buildDsm` takes the HIGHEST
// return in each cell over ALL returns; `writers.gdal output_type=max` does the
// same. The fixtures stack returns above the ground return, so the maximum sits
// above the minimum and this leg tests upper-surface selection, not just the
// grid the DTM leg already covers. Cell semantics are identical: `buildDsm`
// indexes row 0 at the minimum of the second horizontal axis (south), exactly as
// `rasterizeDtm` does, so the same row flip aligns the PDAL grid.

interface DsmLeg {
  fixtureId: string;
  datasetId: string;
  status: LegStatus;
  reason?: string;
  reference: 'PDAL';
  evidenceLevel: 'E4';
  cells?: number;
  comparableCells?: number;
  bothNodata?: number;
  onlyPdal?: number;
  onlyOlv?: number;
  /** Cells whose maximum sits above the ground return — the DSM-specific cells. */
  cellsAboveGround?: number;
  maxHeightAboveGroundM?: number;
  withinToleranceFraction?: number | null;
  maxAbsErrorM?: number | null;
  rmseM?: number | null;
  meanSignedErrorM?: number | null;
}

const DSM_CELLS = Math.round(EXTENT_M / DTM_CELL_M);

const DSM_SPEC: GridSpec = {
  originX: PARAMS_DSM.originX,
  originY: PARAMS_DSM.originY,
  cellSize: PARAMS_DSM.resolution,
  width: DSM_CELLS,
  height: DSM_CELLS,
};

/** Our DSM (top surface, all returns) for one fixture, in south-first row order. */
function olvDsm(points: readonly FixturePoint[]): Float64Array {
  const g = buildDsm(points as readonly TerrainPoint[], {
    grid: {
      originH1: PARAMS_DSM.originX,
      originH2: PARAMS_DSM.originY,
      cols: DSM_CELLS,
      rows: DSM_CELLS,
      cellSizeM: PARAMS_DSM.resolution,
    },
    verticalAxis: 'z',
  });
  return Float64Array.from(g.z);
}

function runDsmLeg(spec: PointCloudFixtureSpec): { leg: DsmLeg; olvSouthFirst?: Float64Array; grid?: AsciiGrid } {
  const base: DsmLeg = {
    fixtureId: spec.id,
    datasetId: spec.datasetId,
    status: 'ok',
    reference: 'PDAL',
    evidenceLevel: 'E4',
  };
  const refPath = resolve(PDAL_DIR, `${spec.id}__dsm-max.asc`);
  if (!existsSync(refPath)) {
    return {
      leg: {
        ...base,
        status: 'unavailable',
        reason: `no PDAL raster at pdal/${spec.id}__dsm-max.asc; run scripts/run-pdal-dsm-reference.mjs`,
      },
    };
  }
  const grid = parseAsciiGrid(readFileSync(refPath, 'utf8'));
  if (grid.ncols !== DSM_CELLS || grid.nrows !== DSM_CELLS || grid.cellsize !== PARAMS_DSM.resolution) {
    return {
      leg: {
        ...base,
        status: 'invalid',
        reason: `PDAL raster is ${grid.ncols}x${grid.nrows} at ${grid.cellsize} m, expected ${DSM_CELLS}x${DSM_CELLS} at ${PARAMS_DSM.resolution} m`,
      },
    };
  }

  const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
  const dsm = olvDsm(points);
  // The DTM (per-cell minimum) on the SAME points, used only to count how many
  // cells the DSM actually lifts above the ground — the DSM-specific work. It is
  // NOT part of the reference comparison, which is DSM against PDAL.
  const all = new Uint8Array(points.length).fill(1);
  const dtm = Float64Array.from(
    rasterizeDtm(points as readonly TerrainPoint[], all, {
      aggregation: 'min',
      grid: {
        originH1: PARAMS_DSM.originX,
        originH2: PARAMS_DSM.originY,
        cols: DSM_CELLS,
        rows: DSM_CELLS,
        cellSizeM: PARAMS_DSM.resolution,
      },
      verticalAxis: 'z',
    }).z,
  );
  let cellsAboveGround = 0;
  let maxHeight = 0;
  for (let i = 0; i < dsm.length; i++) {
    if (!Number.isFinite(dsm[i]) || !Number.isFinite(dtm[i])) continue;
    const h = dsm[i] - dtm[i];
    if (h > 1e-6) {
      cellsAboveGround++;
      if (h > maxHeight) maxHeight = h;
    }
  }

  const theirs = flipRows(grid.values, grid.ncols, grid.nrows);
  const a: Raster = { spec: DSM_SPEC, values: theirs, nodata: PARAMS_DSM.nodata };
  const b: Raster = { spec: DSM_SPEC, values: dsm, nodata: null };
  const cmp = compareGrids(a, b, { tolerance: DSM_GATE.toleranceAbs, minCells: 1 });
  if (cmp.status === 'refused') {
    return { leg: { ...base, status: 'invalid', reason: `grid comparison refused: ${cmp.reason} — ${cmp.detail}` } };
  }

  return {
    leg: {
      ...base,
      cells: cmp.cells,
      comparableCells: cmp.mask.bothValid,
      bothNodata: cmp.mask.bothNodata,
      onlyPdal: cmp.mask.onlyA,
      onlyOlv: cmp.mask.onlyB,
      cellsAboveGround,
      maxHeightAboveGroundM: maxHeight,
      withinToleranceFraction: cmp.value.withinToleranceFraction,
      maxAbsErrorM: cmp.value.maxAbsError,
      rmseM: cmp.value.rmse,
      meanSignedErrorM: cmp.value.meanSignedError,
    },
    olvSouthFirst: dsm,
    grid,
  };
}

// ── the full ground-classification metrics, a companion to the E4 file ───────
//
// results-ground-filter.json carries the pooled agreement fraction and, per
// scene, the two disagreement counts, IoU and MCC. The concern this companion
// exists for is that the agreement fraction is dominated by non-ground both
// sides reject, so it can sit near 82 % while OLV keeps only a fraction of the
// ground PDAL calls ground. Recall is exactly that fraction. It is written here
// per scene, per terrain category and pooled, next to MCC, so the averaging
// that buries it in one number cannot. Every value comes from
// classificationAgreement over the same labels; the confusion matrix is not
// rebuilt here.

interface GroundMetrics {
  evaluated: number;
  // Headline first: recall and MCC are where "rejects valid ground" shows.
  groundRecall: number | null;
  mcc: number;
  mccDegenerate: boolean;
  groundPrecision: number | null;
  specificity: number | null;
  groundF1: number | null;
  balancedAccuracy: number | null;
  groundIoU: number | null;
  confusion: ClassificationAgreement['confusion'];
}

interface GroundMetricLeg {
  fixtureId: string;
  datasetId: string;
  surface: string;
  status: LegStatus;
  reason?: string;
  reference: 'PDAL';
  evidenceLevel: 'E4';
  /** Null on a leg that did not run: an unrun leg has no metric, not a zero. */
  metrics: GroundMetrics | null;
}

interface GroundMetricCategory {
  surface: string;
  fixtures: string[];
  metrics: GroundMetrics | null;
}

/** Reduce a compared agreement to the reported metric set. Reuse, not rebuild. */
function groundMetricsOf(cmp: ClassificationAgreement): GroundMetrics {
  return {
    evaluated: cmp.evaluated,
    groundRecall: cmp.groundRecall,
    mcc: cmp.mcc,
    mccDegenerate: cmp.mccDegenerate,
    groundPrecision: cmp.groundPrecision,
    specificity: specificity(cmp.confusion),
    groundF1: cmp.groundF1,
    balancedAccuracy: cmp.balancedAccuracy,
    groundIoU: cmp.groundIoU,
    confusion: cmp.confusion,
  };
}

/**
 * Metrics over a pool of labels, or null when the pool is empty or the
 * comparison refuses. Pooling the labels and comparing once is not the same as
 * averaging the per-scene numbers: it weights every return equally, which is
 * what a confusion matrix over the union does.
 */
function pooledGroundMetrics(
  ref: readonly ClassLabel[],
  olv: readonly ClassLabel[],
): GroundMetrics | null {
  if (ref.length === 0) return null;
  const cmp = classificationAgreement(ref, olv, { minPairs: 1 });
  return cmp.status === 'compared' ? groundMetricsOf(cmp) : null;
}

const METRIC_CSV_HEADER =
  'scope,id,surface,evaluated,tp,tn,fp,fn,precision,recall,specificity,f1,balancedAccuracy,mcc,mccDegenerate,groundIoU';

/** A null metric renders as an empty cell, never 0: unmeasured is blank. */
const csvNum = (v: number | null): string => (v === null ? '' : String(v));

function metricCsvRow(scope: string, id: string, surface: string, m: GroundMetrics | null): string {
  if (m === null) {
    return [scope, id, surface, '', '', '', '', '', '', '', '', '', '', '', ''].join(',');
  }
  const c = m.confusion;
  return [
    scope,
    id,
    surface,
    String(m.evaluated),
    String(c.truePositive),
    String(c.trueNegative),
    String(c.falsePositive),
    String(c.falseNegative),
    csvNum(m.groundPrecision),
    csvNum(m.groundRecall),
    csvNum(m.specificity),
    csvNum(m.groundF1),
    csvNum(m.balancedAccuracy),
    String(m.mcc),
    String(m.mccDegenerate),
    csvNum(m.groundIoU),
  ].join(',');
}

// ── run everything once, then assert over the result ────────────────────────

const CLASSIFICATION_FIXTURES = FIXTURES.filter((f) => f.role === 'classification');
const BARE_FIXTURES = FIXTURES.filter((f) => f.role === 'bare-earth');
const SURFACE_FIXTURES = FIXTURES.filter((f) => f.role === 'surface');

const groundLegs: GroundLeg[] = [];
const groundMetricLegs: GroundMetricLeg[] = [];
const pooledRefLabels: ClassLabel[] = [];
const pooledOlvLabels: ClassLabel[] = [];
const surfaceRefLabels = new Map<string, ClassLabel[]>();
const surfaceOlvLabels = new Map<string, ClassLabel[]>();
const surfaceFixtures = new Map<string, string[]>();
const olvSums: string[] = [];
for (const spec of CLASSIFICATION_FIXTURES) {
  const { leg, cmp, refLabels, olvLabels } = runGroundLeg(spec);
  groundLegs.push(leg);
  groundMetricLegs.push({
    fixtureId: spec.id,
    datasetId: spec.datasetId,
    surface: spec.surface,
    status: leg.status,
    ...(leg.reason ? { reason: leg.reason } : {}),
    reference: 'PDAL',
    evidenceLevel: 'E4',
    metrics: leg.status === 'ok' && cmp ? groundMetricsOf(cmp) : null,
  });
  if (leg.status === 'ok' && cmp && refLabels && olvLabels) {
    // Accumulate the labels themselves for the pooled and per-category figures,
    // so those come from one confusion matrix over the union rather than an
    // average of averages.
    pooledRefLabels.push(...refLabels);
    pooledOlvLabels.push(...olvLabels);
    const sr = surfaceRefLabels.get(spec.surface) ?? [];
    sr.push(...refLabels);
    surfaceRefLabels.set(spec.surface, sr);
    const so = surfaceOlvLabels.get(spec.surface) ?? [];
    so.push(...olvLabels);
    surfaceOlvLabels.set(spec.surface, so);
    const sf = surfaceFixtures.get(spec.surface) ?? [];
    sf.push(spec.id);
    surfaceFixtures.set(spec.surface, sf);

    const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
    const p = PARAMS.smrf;
    const olv = classifyGroundSmrf(points as readonly TerrainPoint[], {
      cellSizeM: p.cell,
      maxWindowCells: p.window,
      slope: p.slope,
      elevationThresholdM: p.threshold,
      scalingFactorM: p.scalar,
      maxElevationThresholdM: Infinity,
      floorPercentile: 0,
      verticalAxis: 'z',
    });
    // One character per return, in fixture order. A label file rather than a
    // copy of the cloud: the coordinates are already committed, and what a
    // reviewer needs to diff is which returns each side called ground.
    const text = Array.from(olv.isGround).join('') + '\n';
    const out = `${spec.id}__smrf.labels`;
    writeOrVerify(resolve(OLV_DIR, out), text, `olv/${out}`);
    olvSums.push(`${sha256(text)}  olv/${out}`);
  }
}

const groundPooledMetrics = pooledGroundMetrics(pooledRefLabels, pooledOlvLabels);
const groundMetricCategories: GroundMetricCategory[] = [...surfaceRefLabels.keys()]
  .sort(byCodeUnit)
  .map((surface) => ({
    surface,
    fixtures: (surfaceFixtures.get(surface) ?? []).slice().sort(byCodeUnit),
    metrics: pooledGroundMetrics(
      surfaceRefLabels.get(surface) ?? [],
      surfaceOlvLabels.get(surface) ?? [],
    ),
  }));

const dtmLegs: DtmLeg[] = [];
for (const spec of BARE_FIXTURES) {
  const { leg, olvSouthFirst, grid } = runDtmLeg(spec);
  dtmLegs.push(leg);
  if (leg.status === 'ok' && olvSouthFirst && grid) {
    const northFirst = flipRows(olvSouthFirst, grid.ncols, grid.nrows);
    // NaN is our empty cell; written as the reference sentinel so the two grids
    // are directly diffable as text.
    for (let i = 0; i < northFirst.length; i++) {
      if (!Number.isFinite(northFirst[i])) northFirst[i] = PARAMS.dtm.nodata;
    }
    const out = `${spec.id}__dtm-min.asc`;
    const text = writeAsciiGrid(resolve(OLV_DIR, out), `olv/${out}`, grid, northFirst);
    olvSums.push(`${sha256(text)}  olv/${out}`);
  }
}

// The DSM outputs go to their OWN checksum file, so olv-SHA256SUMS stays the
// exact record the ground-filter and DTM manifests were derived against.
const olvDsmSums: string[] = [];
const dsmLegs: DsmLeg[] = [];
for (const spec of SURFACE_FIXTURES) {
  const { leg, olvSouthFirst, grid } = runDsmLeg(spec);
  dsmLegs.push(leg);
  if (leg.status === 'ok' && olvSouthFirst && grid) {
    const northFirst = flipRows(olvSouthFirst, grid.ncols, grid.nrows);
    for (let i = 0; i < northFirst.length; i++) {
      if (!Number.isFinite(northFirst[i])) northFirst[i] = PARAMS_DSM.nodata;
    }
    const out = `${spec.id}__dsm-max.asc`;
    const text = writeAsciiGrid(resolve(OLV_DIR, out), `olv/${out}`, grid, northFirst);
    olvDsmSums.push(`${sha256(text)}  olv/${out}`);
  }
}

const okGround = groundLegs.filter((l) => l.status === 'ok');
const okDtm = dtmLegs.filter((l) => l.status === 'ok');
const okDsm = dsmLegs.filter((l) => l.status === 'ok');

const groundEvaluated = okGround.reduce((a, l) => a + (l.evaluated ?? 0), 0);
const groundAgreeing = okGround.reduce((a, l) => a + (l.agreeingReturns ?? 0), 0);
const groundPooledFraction = groundEvaluated === 0 ? null : groundAgreeing / groundEvaluated;

const dtmComparable = okDtm.reduce((a, l) => a + (l.comparableCells ?? 0), 0);
const dtmWithin = okDtm.reduce(
  (a, l) => a + (l.withinToleranceFraction ?? 0) * (l.comparableCells ?? 0),
  0,
);
const dtmPooledFraction = dtmComparable === 0 ? null : dtmWithin / dtmComparable;
const dtmMaxAbs = okDtm.reduce((a, l) => Math.max(a, l.maxAbsErrorM ?? 0), 0);

const dsmComparable = okDsm.reduce((a, l) => a + (l.comparableCells ?? 0), 0);
const dsmWithin = okDsm.reduce(
  (a, l) => a + (l.withinToleranceFraction ?? 0) * (l.comparableCells ?? 0),
  0,
);
const dsmPooledFraction = dsmComparable === 0 ? null : dsmWithin / dsmComparable;
const dsmMaxAbs = okDsm.reduce((a, l) => Math.max(a, l.maxAbsErrorM ?? 0), 0);
const dsmAboveGround = okDsm.reduce((a, l) => a + (l.cellsAboveGround ?? 0), 0);

olvSums.sort(byCodeUnit);
writeOrVerify(resolve(PIPELINE_DIR, 'olv-SHA256SUMS'), olvSums.join('\n') + '\n', 'olv-SHA256SUMS');

olvDsmSums.sort(byCodeUnit);
writeOrVerify(resolve(PIPELINE_DIR, 'olv-dsm-SHA256SUMS'), olvDsmSums.join('\n') + '\n', 'olv-dsm-SHA256SUMS');

/**
 * One results file per study, not one for both.
 *
 * A study manifest names the raw artifacts a derived summary came from and
 * carries a digest over them, so a combined file would have to claim it was
 * derived from one study's inputs while also holding the other study's legs.
 * Splitting them keeps each derivation true.
 */
const NOT_ACCURACY =
  'Agreement with PDAL is not accuracy against ground truth. Both implementations can be wrong about the same ground in the same way, and on a synthetic scene they were both handed a surface nobody surveyed.';
const NOT_SURVEY_DATA =
  'synthetic scenes are not survey data: uniform-random returns in plan, no sensor geometry, no scan pattern, no range noise, no multiple returns, and objects that are boxes and clumps of points.';

/** Sentence-initial number words, for a caveat that counts the scenes a file lists. */
const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const sceneCaveat = (scenes: number): string => `${COUNT_WORDS[scenes] ?? scenes} ${NOT_SURVEY_DATA}`;

/** The shared caveats, with the scene count taken from the legs the file lists. */
const sharedBoundaries = (legs: readonly unknown[]): string[] => [NOT_ACCURACY, sceneCaveat(legs.length)];

const writeResults = (name: string, body: Record<string, unknown>): void => {
  writeOrVerify(resolve(PIPELINE_DIR, name), JSON.stringify(body, null, 2) + '\n', name);
};

writeResults('results-ground-filter.json', {
  generatedBy: 'tests/groundFilterPdalAgreement.test.ts',
  manifest: `validation/cross-implementation/studies/${GROUND_STUDY}`,
  evidenceNote:
    'The agreement figure is cross-implementation (E4). disagreementByTruth and truthLeg compare ' +
    'each side against labels this project assigned when generating the scene, which is E3 and is ' +
    'not ground truth.',
  promotes: 'nothing',
  gate: GROUND_GATE,
  pooled: {
    evaluatedReturns: groundEvaluated,
    agreeingReturns: groundAgreeing,
    agreementFraction: groundPooledFraction,
  },
  legs: groundLegs,
  boundaries: [
    ...sharedBoundaries(groundLegs),
    'One parameter set. Nothing here says anything about a different cell size, a different window ladder, a non-zero slope-scaled term, or the 2.5 m threshold cap our filter applies by default and that this study switches off to match the reference.',
    'floorPercentile is 0, matching the reference\'s per-cell minimum. The pipeline orchestrator enables a small despike floor by default, so the low-blunder scene here exercises the leaf as the reference runs it and not as the product ships it.',
  ],
});

// The full confusion metrics, as a companion the frozen results-ground-filter.json
// does not carry. It is a separate file on purpose: the manifest holds a digest
// over that one, so enriching it would be a change to a preregistered record,
// while these numbers are a reading of the same labels and belong beside it.
writeResults('results-ground-filter-metrics.json', {
  generatedBy: 'tests/groundFilterPdalAgreement.test.ts',
  manifest: `validation/cross-implementation/studies/${GROUND_STUDY}`,
  companionTo: 'validation/cross-implementation/pdal-pipeline/results-ground-filter.json',
  reusesMetricsFrom: 'src/validation/classificationAgreement.ts',
  promotes: 'nothing',
  positiveClass: 'ground',
  referenceIsTruthArgument: 'PDAL',
  evidenceNote:
    'E4 cross-implementation. Ground is the positive class and PDAL is the truth argument, so ' +
    'recall is the share of PDAL-ground that OLV also calls ground: a recall well under 1 with ' +
    'precision near 1 is OLV rejecting ground PDAL keeps, not OLV inventing ground. The pooled ' +
    'label-agreement fraction in the companion file reads high because most returns are non-ground ' +
    'both sides reject, so recall, MCC and specificity are reported per scene and per terrain ' +
    'category here where averaging cannot hide them. A metric with no denominator is null, never 0.',
  gate: GROUND_GATE,
  pooled: groundPooledMetrics,
  byCategory: groundMetricCategories,
  legs: groundMetricLegs,
  boundaries: [
    ...sharedBoundaries(groundMetricLegs),
    'recall, specificity and MCC here compare OLV against PDAL, not against surveyed ground; a low recall means OLV keeps less of what PDAL calls ground and does not say which side is right.',
  ],
});

// The same numbers as CSV, one row per scene, per terrain category and pooled,
// so a reader can open them in a spreadsheet without a JSON tool. A null metric
// is an empty cell, never a 0.
const metricCsvLines = [
  METRIC_CSV_HEADER,
  ...groundMetricLegs.map((l) => metricCsvRow('scene', l.fixtureId, l.surface, l.metrics)),
  ...groundMetricCategories.map((c) => metricCsvRow('category', c.surface, c.surface, c.metrics)),
  metricCsvRow('pooled', 'pooled', 'all', groundPooledMetrics),
];
writeOrVerify(
  resolve(PIPELINE_DIR, 'results-ground-filter-metrics.csv'),
  metricCsvLines.join('\n') + '\n',
  'results-ground-filter-metrics.csv',
);

writeResults('results-dtm.json', {
  generatedBy: 'tests/groundFilterPdalAgreement.test.ts',
  manifest: `validation/cross-implementation/studies/${DTM_STUDY}`,
  evidenceNote: 'Cross-implementation (E4). Every cell value on the reference side came from PDAL.',
  promotes: 'nothing',
  gate: DTM_GATE,
  pooled: {
    comparableCells: dtmComparable,
    withinToleranceFraction: dtmPooledFraction,
    maxAbsErrorM: dtmMaxAbs,
  },
  legs: dtmLegs,
  boundaries: [
    ...sharedBoundaries(dtmLegs),
    'The input is one return per cell at the cell centre, because PDAL writes rasters with a radius estimator and rasterizeDtm is a cell estimator. This study therefore tests grid origin, cell indexing and row order, and not aggregation over a realistic cloud.',
    'Every cell receives exactly one return, so nothing here says anything about how either side marks or fills a cell with no data.',
    'One aggregation and one cell size. Nothing here says anything about mean, median, percentile or robust aggregation, or about any cell size other than 1 m.',
  ],
});

writeResults('results-dsm.json', {
  generatedBy: 'tests/groundFilterPdalAgreement.test.ts',
  manifest: `validation/cross-implementation/studies/${DSM_STUDY}`,
  evidenceNote: 'Cross-implementation (E4). Every cell value on the reference side came from PDAL writers.gdal output_type=max.',
  promotes: 'nothing',
  gate: DSM_GATE,
  pooled: {
    comparableCells: dsmComparable,
    withinToleranceFraction: dsmPooledFraction,
    maxAbsErrorM: dsmMaxAbs,
    // Not part of the gate: how many comparable cells the DSM actually lifted
    // above the per-cell minimum. It is the count that separates this study from
    // the DTM study, whose scenes leave every cell at its ground return.
    cellsAboveGround: dsmAboveGround,
  },
  legs: dsmLegs,
  boundaries: [
    'Agreement with PDAL is not accuracy against ground truth. Both implementations take the maximum of the same returns; that they agree says the two compute the same quantity, not that the top surface is correct.',
    'Every return is placed AT a cell centre, so PDAL\'s radius estimator and buildDsm\'s cell estimator hold the same set and the maximum is comparable at float32 spacing. On a scattered cloud a disc is not a square and the two maxima could not agree; that case is out of scope here, exactly as it is for the DTM study.',
    'Every cell receives a ground return, so every cell is covered on both sides and nothing here says anything about how either side marks or fills a cell with no data.',
    'One aggregation (maximum) and one cell size. Nothing here says anything about first/last-return selection, percentile-of-top surfaces, or any cell size other than 1 m.',
  ],
});

describe('PDAL cross-implementation studies', () => {
  it('the committed OLV outputs and results files are what this run produces', () => {
    expect(evidence.drift, evidence.drift.join('\n')).toEqual([]);
  });

  it('the frozen gates match the registered manifests', () => {
    // The manifests were committed at `pending` before any of this ran, and
    // their protocolDigest covers `metrics`. Reading them here rather than
    // re-declaring the numbers means there is one gate, not two that agree
    // until someone edits one.
    expect(GROUND_GATE.requiredWithinToleranceFraction).toBe(0.99);
    expect(GROUND_GATE.minimumComparableCells).toBe(50000);
    expect(GROUND_GATE.toleranceAbs).toBe(0);
    expect(DTM_GATE.requiredWithinToleranceFraction).toBe(1);
    expect(DTM_GATE.minimumComparableCells).toBe(7500);
    expect(DTM_GATE.toleranceAbs).toBe(0.00005);
    // The DSM gate is the DTM gate with min -> max: the maximum, like the
    // minimum, selects an input Z rather than combining several, so the only
    // difference between the two sides is float32 storage against a double
    // transcoded at six decimals. Same 5e-5 m tolerance, same all-cells rule.
    expect(DSM_GATE.requiredWithinToleranceFraction).toBe(1);
    expect(DSM_GATE.minimumComparableCells).toBe(7500);
    expect(DSM_GATE.toleranceAbs).toBe(0.00005);
  });

  it('every leg reached a definite status, and none was inferred', () => {
    for (const leg of [...groundLegs, ...dtmLegs, ...dsmLegs]) {
      expect(['ok', 'unavailable', 'invalid']).toContain(leg.status);
      if (leg.status !== 'ok') {
        // The point of the rule: a leg that did not run carries a reason and
        // NO numbers, rather than a zero that would read as a measurement.
        expect(leg.reason).toBeTruthy();
      }
    }
  });

  it('the reference outputs exist, so these legs are cross-implementation', () => {
    // Without this the whole file could pass on a machine with no PDAL, having
    // measured nothing. A leg with no reference is `unavailable`, and this
    // asserts we are not in that state.
    expect(groundLegs.every((l) => l.status === 'ok')).toBe(true);
    expect(dtmLegs.every((l) => l.status === 'ok')).toBe(true);
    expect(dsmLegs.every((l) => l.status === 'ok')).toBe(true);
  });

  it('PDAL emitted only the two classification values it was told to emit', () => {
    for (const leg of okGround) expect(leg.unexpectedClassifications).toBe(0);
  });

  it('the ground study compared enough returns to conclude anything', () => {
    expect(groundEvaluated).toBeGreaterThanOrEqual(GROUND_GATE.minimumComparableCells);
  });

  it('the DTM study compared enough cells to conclude anything', () => {
    expect(dtmComparable).toBeGreaterThanOrEqual(DTM_GATE.minimumComparableCells);
  });

  it('the DSM study compared enough cells to conclude anything', () => {
    expect(dsmComparable).toBeGreaterThanOrEqual(DSM_GATE.minimumComparableCells);
  });

  it('the DSM scenes actually lift cells above the ground, or the study is a re-run of the DTM one', () => {
    // Without cells whose maximum sits above the minimum, `output_type: max`
    // would agree with the DTM study for the trivial reason that max == min. This
    // asserts the scenes exercise the difference the study exists to test.
    for (const leg of okDsm) expect(leg.cellsAboveGround ?? 0).toBeGreaterThan(0);
    expect(dsmAboveGround).toBeGreaterThan(0);
  });

  it('reports the ground-filter agreement against the preregistered gate', () => {
    // Deliberately not an assertion that the gate is met. The manifest carries
    // the verdict; this file reports the number and fails only if the number is
    // missing, because a study that disagrees is a finding and not a broken
    // test.
    expect(groundPooledFraction).not.toBeNull();
    for (const leg of okGround) {
      expect(leg.agreementFraction).toBeGreaterThan(0);
      process.stdout.write(
        `ground ${leg.fixtureId}: ${(leg.agreementFraction! * 100).toFixed(3)} % agreement, ` +
          `${leg.onlyOlvGround} only-ours, ${leg.onlyPdalGround} only-PDAL\n`,
      );
    }
    process.stdout.write(
      `ground pooled: ${((groundPooledFraction ?? 0) * 100).toFixed(3)} % over ${groundEvaluated} returns ` +
        `(gate ${(GROUND_GATE.requiredWithinToleranceFraction * 100).toFixed(1)} %)\n`,
    );
  });

  it.each([
    'results-ground-filter.json',
    'results-ground-filter-metrics.json',
    'results-dtm.json',
  ])('%s names as many scenes as it lists', (name) => {
    // Read back from disk, so this checks the file a reader opens.
    const written = JSON.parse(readFileSync(resolve(PIPELINE_DIR, name), 'utf8')) as {
      legs: unknown[];
      boundaries: string[];
    };
    const caveats = written.boundaries.filter((b) => b.includes(NOT_SURVEY_DATA));
    expect(caveats).toEqual([sceneCaveat(written.legs.length)]);
  });

  it('records per-scene ground recall and MCC, which the agreement fraction hides', () => {
    // Not a pass/fail on the numbers: the point is that they are recorded and
    // visible. A low recall here is a finding about the filter, not a broken
    // test, so this asserts the metrics exist and prints them rather than
    // fixing a floor they must clear.
    expect(groundPooledMetrics).not.toBeNull();
    expect(groundMetricCategories.length).toBeGreaterThan(0);
    const pct = (v: number | null): string => (v === null ? 'n/a' : `${(v * 100).toFixed(2)} %`);
    for (const leg of groundMetricLegs) {
      if (leg.status !== 'ok') continue;
      expect(leg.metrics).not.toBeNull();
      const m = leg.metrics!;
      // Recall was measured (PDAL called some ground), so it is a number, not
      // null; whether it is high is the finding, not the assertion.
      expect(m.groundRecall).not.toBeNull();
      expect(typeof m.mcc).toBe('number');
      process.stdout.write(
        `ground-metrics ${leg.fixtureId} (${leg.surface}): recall ${pct(m.groundRecall)}, ` +
          `precision ${pct(m.groundPrecision)}, specificity ${pct(m.specificity)}, ` +
          `MCC ${m.mcc.toFixed(3)}${m.mccDegenerate ? ' (degenerate)' : ''}\n`,
      );
    }
    const p = groundPooledMetrics!;
    process.stdout.write(
      `ground-metrics pooled: recall ${pct(p.groundRecall)}, precision ${pct(p.groundPrecision)}, ` +
        `MCC ${p.mcc.toFixed(3)} over ${p.evaluated} returns\n`,
    );
  });

  it('reports the DTM agreement against the preregistered gate', () => {
    expect(dtmPooledFraction).not.toBeNull();
    for (const leg of okDtm) {
      process.stdout.write(
        `dtm ${leg.fixtureId}: ${((leg.withinToleranceFraction ?? 0) * 100).toFixed(4)} % within ` +
          `${DTM_GATE.toleranceAbs} m, max |Δ| ${(leg.maxAbsErrorM ?? 0).toExponential(3)} m\n`,
      );
    }
    process.stdout.write(
      `dtm pooled: ${((dtmPooledFraction ?? 0) * 100).toFixed(4)} % over ${dtmComparable} cells, ` +
        `max |Δ| ${dtmMaxAbs.toExponential(3)} m (gate ${DTM_GATE.toleranceAbs} m)\n`,
    );
  });

  it('reports the DSM agreement against the preregistered gate', () => {
    expect(dsmPooledFraction).not.toBeNull();
    for (const leg of okDsm) {
      process.stdout.write(
        `dsm ${leg.fixtureId}: ${((leg.withinToleranceFraction ?? 0) * 100).toFixed(4)} % within ` +
          `${DSM_GATE.toleranceAbs} m, max |Δ| ${(leg.maxAbsErrorM ?? 0).toExponential(3)} m, ` +
          `${leg.cellsAboveGround} cells above ground (max +${(leg.maxHeightAboveGroundM ?? 0).toFixed(2)} m)\n`,
      );
    }
    process.stdout.write(
      `dsm pooled: ${((dsmPooledFraction ?? 0) * 100).toFixed(4)} % over ${dsmComparable} cells, ` +
        `max |Δ| ${dsmMaxAbs.toExponential(3)} m (gate ${DSM_GATE.toleranceAbs} m); ` +
        `${dsmAboveGround} cells lifted above ground\n`,
    );
  });

  // ── negative controls ─────────────────────────────────────────────────────
  // A check that has never failed has not been tested. Each of these injects
  // the fault the corresponding comparison exists to catch and asserts the
  // comparison catches it.

  it('catches a perturbed ground reference', () => {
    const spec = CLASSIFICATION_FIXTURES[0];
    const ref = parsePdalText(readFileSync(resolve(PDAL_DIR, `${spec.id}__smrf.csv`), 'utf8'));
    const p = PARAMS.smrf;
    const refLabels: ClassLabel[] = ref.map((r) => (r.classification === p.groundClass ? 'ground' : 'non-ground'));
    // Flip every twentieth label: a five per cent corruption, which is five
    // times the slack the registered gate allows.
    const corrupted = refLabels.map((l, i) =>
      i % 20 === 0 ? (l === 'ground' ? 'non-ground' : 'ground') : l,
    ) as ClassLabel[];

    const clean = classificationAgreement(refLabels, refLabels);
    const dirty = classificationAgreement(refLabels, corrupted);
    expect(clean.status).toBe('compared');
    expect(dirty.status).toBe('compared');
    if (clean.status !== 'compared' || dirty.status !== 'compared') return;

    const fractionOf = (c: typeof clean): number =>
      (c.confusion.truePositive + c.confusion.trueNegative) / c.evaluated;
    expect(fractionOf(clean)).toBe(1);
    expect(fractionOf(dirty)).toBeLessThan(GROUND_GATE.requiredWithinToleranceFraction);
  });

  it('catches a row-order flip in the DTM comparison', () => {
    const spec = BARE_FIXTURES.find((f) => f.surface === 'rolling') ?? BARE_FIXTURES[0];
    const grid = parseAsciiGrid(readFileSync(resolve(PDAL_DIR, `${spec.id}__dtm-min.asc`), 'utf8'));
    const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
    const ours = olvDtm(points);
    const correct = flipRows(grid.values, grid.ncols, grid.nrows);

    const b: Raster = { spec: DTM_SPEC, values: ours, nodata: null };
    const good = compareGrids({ spec: DTM_SPEC, values: correct, nodata: PARAMS.dtm.nodata }, b, {
      tolerance: DTM_GATE.toleranceAbs,
    });
    // The defect: forget the flip and hand the comparison the file's own
    // north-first order. A DTM lit from the wrong end still looks like terrain.
    const flipped = compareGrids({ spec: DTM_SPEC, values: grid.values, nodata: PARAMS.dtm.nodata }, b, {
      tolerance: DTM_GATE.toleranceAbs,
    });
    expect(good.status).toBe('compared');
    expect(flipped.status).toBe('compared');
    if (good.status !== 'compared' || flipped.status !== 'compared') return;
    expect(good.value.withinToleranceFraction).toBe(1);
    expect(flipped.value.withinToleranceFraction).toBeLessThan(1);
  });

  it('catches a half-cell shift in the DTM comparison', () => {
    const spec = BARE_FIXTURES.find((f) => f.surface === 'ridge') ?? BARE_FIXTURES[0];
    const grid = parseAsciiGrid(readFileSync(resolve(PDAL_DIR, `${spec.id}__dtm-min.asc`), 'utf8'));
    const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
    const correct = flipRows(grid.values, grid.ncols, grid.nrows);
    // Our side rasterised onto a grid offset by half a cell. The origins then
    // disagree, and `compareGrids` REFUSES rather than resampling one side to
    // fit the other: a number produced that way would describe the resampler.
    const all = new Uint8Array(points.length).fill(1);
    const shifted = rasterizeDtm(points as readonly TerrainPoint[], all, {
      aggregation: 'min',
      grid: {
        originH1: PARAMS.dtm.originX + PARAMS.dtm.resolution / 2,
        originH2: PARAMS.dtm.originY,
        cols: DTM_CELLS,
        rows: DTM_CELLS,
        cellSizeM: PARAMS.dtm.resolution,
      },
      verticalAxis: 'z',
    });
    const out = compareGrids(
      { spec: DTM_SPEC, values: correct, nodata: PARAMS.dtm.nodata },
      {
        spec: { ...DTM_SPEC, originX: DTM_SPEC.originX + PARAMS.dtm.resolution / 2 },
        values: Float64Array.from(shifted.z),
        nodata: null,
      },
      { tolerance: DTM_GATE.toleranceAbs },
    );
    expect(out.status).toBe('refused');
    if (out.status === 'refused') expect(out.reason).toBe('grid-origin-differs');
  });

  it('catches a row-order flip in the DSM comparison', () => {
    const spec = SURFACE_FIXTURES.find((f) => f.surface === 'rolling') ?? SURFACE_FIXTURES[0];
    const grid = parseAsciiGrid(readFileSync(resolve(PDAL_DIR, `${spec.id}__dsm-max.asc`), 'utf8'));
    const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
    const ours = olvDsm(points);
    const correct = flipRows(grid.values, grid.ncols, grid.nrows);
    const b: Raster = { spec: DSM_SPEC, values: ours, nodata: null };
    const good = compareGrids({ spec: DSM_SPEC, values: correct, nodata: PARAMS_DSM.nodata }, b, {
      tolerance: DSM_GATE.toleranceAbs,
    });
    // The defect the flip in the leg exists to prevent: hand the comparison the
    // file's own north-first order. Roofs vary from cell to cell, so a mirrored
    // surface disagrees rather than coincidentally lining up.
    const flipped = compareGrids({ spec: DSM_SPEC, values: grid.values, nodata: PARAMS_DSM.nodata }, b, {
      tolerance: DSM_GATE.toleranceAbs,
    });
    expect(good.status).toBe('compared');
    expect(flipped.status).toBe('compared');
    if (good.status !== 'compared' || flipped.status !== 'compared') return;
    expect(good.value.withinToleranceFraction).toBe(1);
    expect(flipped.value.withinToleranceFraction).toBeLessThan(1);
  });

  it('catches a half-cell shift in the DSM comparison', () => {
    const spec = SURFACE_FIXTURES.find((f) => f.surface === 'ridge') ?? SURFACE_FIXTURES[0];
    const grid = parseAsciiGrid(readFileSync(resolve(PDAL_DIR, `${spec.id}__dsm-max.asc`), 'utf8'));
    const points = parseFixtureCsv(readFileSync(resolve(FIXTURE_DIR, `${spec.id}.csv`), 'utf8'));
    const correct = flipRows(grid.values, grid.ncols, grid.nrows);
    // Our side rasterised onto a grid offset by half a cell. `compareGrids`
    // REFUSES rather than resampling one side to fit the other.
    const shifted = buildDsm(points as readonly TerrainPoint[], {
      grid: {
        originH1: PARAMS_DSM.originX + PARAMS_DSM.resolution / 2,
        originH2: PARAMS_DSM.originY,
        cols: DSM_CELLS,
        rows: DSM_CELLS,
        cellSizeM: PARAMS_DSM.resolution,
      },
      verticalAxis: 'z',
    });
    const out = compareGrids(
      { spec: DSM_SPEC, values: correct, nodata: PARAMS_DSM.nodata },
      {
        spec: { ...DSM_SPEC, originX: DSM_SPEC.originX + PARAMS_DSM.resolution / 2 },
        values: Float64Array.from(shifted.z),
        nodata: null,
      },
      { tolerance: DSM_GATE.toleranceAbs },
    );
    expect(out.status).toBe('refused');
    if (out.status === 'refused') expect(out.reason).toBe('grid-origin-differs');
  });
});
