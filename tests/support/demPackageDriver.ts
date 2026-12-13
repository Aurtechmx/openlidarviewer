/**
 * tests/support/demPackageDriver.ts — build the full DEM package for one
 * committed terrain-field crop and write it out, with the records the three
 * independent Python readers check its code rasters against.
 *
 * `npm run dem:package -- <crop> <outdir>` reaches this through
 * tests/demPackageDriver.test.ts: the builders are TypeScript modules with
 * extensionless imports, which Node cannot load directly, so the entry point
 * runs them through vitest the way validation:matrix:update does. Nothing here
 * recomputes a product: the terrain core, the sensitivity ensemble, the
 * package assembly and the readers' records all come from the modules the
 * application and the tests already use.
 *
 * Output layout under `<outdir>`:
 *   <crop>-dem-package.zip          the package as the export dialog writes it
 *   package/                        every entry of the ZIP, extracted
 *   oracle/terrain-evidence/        terrain_evidence.tif + expected.json
 *   oracle/terrain-attention/       terrain_attention.tif + expected.json
 *   oracle/terrain-sensitivity/     terrain_sensitivity.tif + expected.json
 *   driver.json                     what was built, from which crop, with digests
 */

import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { analyseContours, computeTerrainCore, type AnalyseContoursParams } from '../../src/terrain/contour/analyseContours';
import { assembleDemPackage } from '../../src/terrain/export/demPackage';
import { runSensitivityEnsemble } from '../../src/terrain/export/demSensitivity';
import { buildZip } from '../../src/convert/zipStore';
import { sha256Hex } from '../../src/terrain/export/sha256';
import { TERRAIN_METRIC_VERSION } from '../../src/terrain/datasetIntelligence';
import type { TerrainPoint } from '../../src/terrain/TerrainContracts';
import { ASPRS_GROUND_CLASS } from '../../src/terrain/ground/liveDtmConstants';
import { exportDigests } from '../../src/science/exportDigestRecord';
import type { SourceCredit } from '../../src/model/sourceCredit';
import { attentionExpectedJson, evidenceExpectedJson, sensitivityExpectedJson } from './demOracleFixtures';
import {
  DIR as TERRAIN_FIELD_DIR,
  EST_GROUND,
  SL_BIN,
  WS_GROUND,
  hasEstonia,
  hasStreamLab,
  hasWhiteSands,
  readEstoniaGround,
  readWhiteSandsGround,
  streamLabAll,
} from './terrainField';

/** What the analysis reads from a crop: every return it holds, in file order, with the classification aligned to it. */
export interface CropInput {
  readonly points: TerrainPoint[];
  readonly classification: Uint8Array;
}

/** A committed crop the driver can build: its file, its returns and the frame the datasets manifest records. */
interface CropSource {
  readonly cropId: string;
  readonly present: () => boolean;
  /** The committed crop file the returns are decoded from. */
  readonly file: string;
  readonly load: () => CropInput;
  /** The CRS WKT committed beside the crop, for a code the application holds no definition of. */
  readonly prjFile?: string;
  readonly crs: string;
  readonly horizontalEpsg: number;
  readonly verticalDatum: string;
  readonly verticalEpsg: number | null;
}

/** A ground-only crop file: Float32 x,y,z per return, all of them ASPRS class 2. */
function groundOnly(read: () => TerrainPoint[]): () => CropInput {
  return () => {
    const points = read();
    return { points, classification: new Uint8Array(points.length).fill(ASPRS_GROUND_CLASS) };
  };
}

/**
 * The crops, with the frames validation/terrain-field/datasets/manifest.json
 * records for their sources. Estonia's EH2000 height system is named and left
 * without a code, as the manifest leaves it.
 */
export const CROPS: readonly CropSource[] = [
  { cropId: 'sl-field', present: hasStreamLab, file: SL_BIN, load: streamLabAll, crs: 'EPSG:6346', horizontalEpsg: 6346, verticalDatum: 'NAVD88 height (EPSG:5703)', verticalEpsg: 5703 },
  { cropId: 'whitesands-dune', present: hasWhiteSands, file: WS_GROUND, load: groundOnly(readWhiteSandsGround), crs: 'EPSG:6342', horizontalEpsg: 6342, verticalDatum: 'NAVD88 height (EPSG:5703)', verticalEpsg: 5703 },
  { cropId: 'estonia-tava', present: hasEstonia, file: EST_GROUND, load: groundOnly(readEstoniaGround), prjFile: resolve(TERRAIN_FIELD_DIR, 'crops/estonia-tava.prj'), crs: 'EPSG:3301', horizontalEpsg: 3301, verticalDatum: 'EH2000 (Baltic 2000)', verticalEpsg: null },
];

/** A source record of validation/terrain-field/datasets/manifest.json, the fields the credit reads. */
interface ManifestSource {
  readonly sourceId: string;
  readonly title: string;
  readonly source: string;
  readonly horizontalCrs?: string;
  readonly doi?: string;
  readonly sourceFile?: string;
  readonly licence?: string;
  readonly licenceUrl?: string;
  readonly citation?: string;
}

/** The manifest record of the source a crop was cut from, through the crop's own sourceId. */
export function cropManifestSource(cropId: string): ManifestSource {
  const crop = JSON.parse(readFileSync(resolve(TERRAIN_FIELD_DIR, 'crops', `${cropId}.crop.json`), 'utf8')) as { sourceId?: string };
  const manifest = JSON.parse(readFileSync(resolve(TERRAIN_FIELD_DIR, 'datasets/manifest.json'), 'utf8')) as { datasets: ManifestSource[] };
  const record = manifest.datasets.find((d) => d.sourceId === crop.sourceId);
  if (!record) throw new Error(`crop ${cropId} names source "${crop.sourceId}", which validation/terrain-field/datasets/manifest.json does not declare`);
  return record;
}

/**
 * The credit the manifest records for a source: its citation when it has one,
 * otherwise its publisher, with the DOI (or the source file) and the licence.
 */
export function manifestCredit(m: ManifestSource): SourceCredit {
  return {
    requiredCredit: m.citation ?? m.source,
    provider: m.source,
    survey: m.title,
    tile: null,
    period: null,
    source: m.doi ? `https://doi.org/${m.doi}` : (m.sourceFile ?? m.sourceId),
    terms: m.licence ?? 'not recorded',
    termsUrl: m.licenceUrl ?? null,
  };
}

/** The smallest committed crop, the one the test builds: 40 x 40 m, 16,791 returns of which 2,595 are ground. */
export const SMALLEST_CROP = 'sl-field';

/**
 * Bin the ground returns into the DTM's cells the way rasterizeDtm does: cell
 * index from the floored offset, a point within 1e-6 of a cell of the far edge
 * kept in the edge cell, anything further outside dropped. The evidence reader
 * recomputes the dispersion band from these lists and checks each list's
 * length against support_count, so the rule has to be the rasteriser's.
 */
export function returnsPerCell(
  points: readonly TerrainPoint[],
  grid: { readonly originH1: number; readonly originH2: number; readonly cols: number; readonly rows: number; readonly cellSizeM: number },
): number[][] {
  const { originH1, originH2, cols, rows, cellSizeM } = grid;
  const EPS_CELLS = 1e-6;
  const out: number[][] = Array.from({ length: cols * rows }, () => []);
  for (const p of points) {
    const fx = (p.x - originH1) / cellSizeM;
    const fy = (p.y - originH2) / cellSizeM;
    if (fx < -EPS_CELLS || fx > cols + EPS_CELLS || fy < -EPS_CELLS || fy > rows + EPS_CELLS) continue;
    let col = Math.floor(fx);
    if (col < 0) col = 0;
    else if (col >= cols) col = cols - 1;
    let row = Math.floor(fy);
    if (row < 0) row = 0;
    else if (row >= rows) row = rows - 1;
    out[row * cols + col].push(p.z);
  }
  return out;
}

export interface DriverResult {
  readonly cropId: string;
  readonly outDir: string;
  readonly zipPath: string;
  readonly entries: readonly string[];
  readonly oracleDirs: Readonly<Record<'terrain-evidence' | 'terrain-attention' | 'terrain-sensitivity', string>>;
  /** Every return the analysis read. */
  readonly inputPoints: number;
  /** The class-2 returns among them, the DTM's ground support. */
  readonly groundPoints: number;
  readonly cols: number;
  readonly rows: number;
}

/**
 * Build the package for `cropId` into `outDir`. The generation date comes from
 * SOURCE_DATE_EPOCH when set, so two runs over the same commit write the same
 * bytes; otherwise the clock, as the export dialog does.
 */
export async function buildCropDemPackage(cropId: string, outDir: string): Promise<DriverResult> {
  const crop = CROPS.find((c) => c.cropId === cropId);
  if (!crop) {
    throw new Error(`unknown crop "${cropId}"; the driver knows ${CROPS.map((c) => c.cropId).join(', ')} (validation/terrain-field/crops)`);
  }
  if (!crop.present()) throw new Error(`crop ${cropId} is not present under ${TERRAIN_FIELD_DIR}/crops`);
  const { points, classification } = crop.load();
  // The ground support: the source's class-2 returns. The evidence reader
  // checks each cell's return list against the DTM's support count, so the
  // lists come from this set, not from every return.
  const ground = points.filter((_, i) => classification[i] === ASPRS_GROUND_CLASS);
  if (ground.length === 0) throw new Error(`crop ${cropId} has no ground returns`);

  // Every return goes to the terrain core with its classification, as the
  // viewer passes a selected area: the DSM and the canopy are built from all of
  // them, and the DTM from the class-2 set. The survey classification is
  // trusted rather than re-derived.
  const params: AnalyseContoursParams = {
    cellSizeM: 1,
    crs: crop.crs,
    horizontalEpsg: crop.horizontalEpsg,
    verticalEpsg: crop.verticalEpsg,
    verticalDatum: crop.verticalDatum,
    verticalUnitToMetres: 1,
    horizontalUnitToMetres: 1,
    verticalScaleKnown: true,
    horizontalScaleKnown: true,
    classification,
    trustGroundClassification: true,
  };
  const result = analyseContours(points, params);
  const sensitivityGrids = await runSensitivityEnsemble(result.dtm, params, (p) => Promise.resolve(computeTerrainCore(points, p).dtm));

  const epoch = process.env.SOURCE_DATE_EPOCH;
  const generationDateIso = epoch && /^\d+$/.test(epoch) ? new Date(Number(epoch) * 1000).toISOString() : new Date().toISOString();
  const pkg = JSON.parse(readFileSync(resolve(TERRAIN_FIELD_DIR, '../../package.json'), 'utf8')) as { version: string };

  // Provenance: the digest of the crop file the returns were decoded from, the
  // frame the manifest records and the credit the source asks for. The digest
  // of the ordered analysis input is the one the terrain core takes itself.
  const manifestSource = cropManifestSource(cropId);
  const digests = exportDigests(
    { sha256: sha256Hex(new Uint8Array(readFileSync(crop.file))), note: null },
    {
      source: 'validation/terrain-field/datasets/manifest.json',
      name: manifestSource.horizontalCrs ?? crop.crs,
      epsg: crop.horizontalEpsg,
      ...(crop.verticalEpsg != null ? { verticalEpsg: crop.verticalEpsg } : { verticalDatum: crop.verticalDatum }),
    },
    undefined,
    [manifestCredit(manifestSource)],
  );
  const wkt = crop.prjFile ? readFileSync(crop.prjFile, 'utf8').trim() : null;

  const { entries, products } = assembleDemPackage(result, {
    basename: cropId,
    digests,
    wkt,
    worldOrigin: { x: 0, y: 0, z: 0 },
    linearUnit: 'metre',
    verticalUnitToMetres: 1,
    horizontalUnitToMetres: 1,
    sensitivityGrids,
    attention: true,
    generationDateIso,
    softwareVersion: pkg.version,
    metricVersion: TERRAIN_METRIC_VERSION,
  });
  if (!products.evidence || !products.sensitivity || !products.attention) {
    throw new Error(`the package for ${cropId} lacks a code raster (evidence ${!!products.evidence}, sensitivity ${!!products.sensitivity}, attention ${!!products.attention})`);
  }

  mkdirSync(outDir, { recursive: true });
  const zipPath = join(outDir, `${cropId}-dem-package.zip`);
  writeFileSync(zipPath, buildZip(entries));
  const packageDir = join(outDir, 'package');
  mkdirSync(packageDir, { recursive: true });
  for (const e of entries) writeFileSync(join(packageDir, e.name), e.bytes);

  const oracleDirs = {
    'terrain-evidence': join(outDir, 'oracle', 'terrain-evidence'),
    'terrain-attention': join(outDir, 'oracle', 'terrain-attention'),
    'terrain-sensitivity': join(outDir, 'oracle', 'terrain-sensitivity'),
  } as const;
  for (const d of Object.values(oracleDirs)) mkdirSync(d, { recursive: true });

  const ev = products.evidence;
  writeFileSync(join(oracleDirs['terrain-evidence'], 'terrain_evidence.tif'), ev.bytes);
  writeFileSync(
    join(oracleDirs['terrain-evidence'], 'expected.json'),
    evidenceExpectedJson({
      grid: result.dtm,
      geo: ev.geo,
      bytes: ev.bytes,
      returns: returnsPerCell(ground, result.dtm),
      horizontalUnit: ev.geo.horizontalUnit,
      verticalUnit: ev.geo.verticalUnit,
    }),
  );
  const at = products.attention;
  writeFileSync(join(oracleDirs['terrain-attention'], 'terrain_attention.tif'), at.bytes);
  writeFileSync(
    join(oracleDirs['terrain-attention'], 'expected.json'),
    attentionExpectedJson({ grid: result.dtm, inputs: at.inputs, residual: at.residual, bands: at.bands, geo: at.geo, bytes: at.bytes }),
  );
  const se = products.sensitivity;
  writeFileSync(join(oracleDirs['terrain-sensitivity'], 'terrain_sensitivity.tif'), se.bytes);
  writeFileSync(
    join(oracleDirs['terrain-sensitivity'], 'expected.json'),
    sensitivityExpectedJson({ grids: se.grids, geo: se.geo, bytes: se.bytes, verticalUnit: se.geo.verticalUnit }),
  );

  const summary: DriverResult = {
    cropId,
    outDir,
    zipPath,
    entries: entries.map((e) => e.name),
    oracleDirs,
    inputPoints: points.length,
    groundPoints: ground.length,
    cols: result.dtm.cols,
    rows: result.dtm.rows,
  };
  writeFileSync(
    join(outDir, 'driver.json'),
    `${JSON.stringify({ ...summary, generationDateIso, softwareVersion: pkg.version, zipSha256: sha256Hex(new Uint8Array(readFileSync(zipPath))) }, null, 2)}\n`,
  );
  return summary;
}
