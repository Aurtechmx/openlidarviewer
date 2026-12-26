/**
 * repeatScene.ts: the synthetic stockpile open as a scan, a receipt of its
 * drawn polygon on a 2 m grid, and a host for the recipe runner. The coarse
 * grid keeps a run short; the receipt states it like any other.
 */
import { areaCellSize, areaCoreParams, areaRunFrom, planArea, planClipBox, planImportedArea, type AreaPlan } from '../../src/app/areaAnalysis';
import { areaReportOf, areaEdgePad, withHierarchyGaps } from '../../src/app/areaReceiptReplay';
import { bindReceipt, planRecipe, readCheckpointFile, type BoundReceipt, type CheckpointFile, type CheckpointSettings, type RecipeHost, type RecipePlan } from '../../src/app/analysisRecipeRunner';
import { analysisRecipeBytes, readAnalysisRecipe, type AnalysisRecipe, type RecipeStep } from '../../src/process/analysisRecipe';
import type { RunStop } from '../../src/process/runRecord';
import { createTerrainAnalysisRunner } from '../../src/app/terrainAnalysisRunner';
import { spatialContextFrom } from '../../src/geo/SpatialContext';
import { ArrayBufferRangeSource } from '../../src/io/range/ArrayBufferRangeSource';
import { LocalFileRangeSource } from '../../src/io/range/LocalFileRangeSource';
import type { ChunkDecoder } from '../../src/io/copc/copcChunkDecode';
import { readCopcArea, type AreaReadResult } from '../../src/io/copc/copcAreaReader';
import { StreamingPointCloud } from '../../src/render/streaming/StreamingPointCloud';
import { AREA_MARGIN_CELLS } from '../../src/terrain/ground/areaReport';
import { computeTerrainCore, type AnalyseContoursResult } from '../../src/terrain/contour/analyseContours';
import { areaReceiptBytes, buildAreaReceipt, type AreaReceipt } from '../../src/terrain/export/areaReceipt';
import { sha256Hex } from '../../src/terrain/export/sha256';
import { guessCheckpointColumns } from '../../src/validation/checkpointCsv';
import type { DtmGrid } from '../../src/terrain/ground/cellConfidence';
import { executedMethodIds, type TerrainExecution } from '../../src/terrain/ground/terrainExecution';
import type { AreaRunFacts } from '../../src/terrain/export/areaRunFacts';
import type { Measurement } from '../../src/render/measure/types';
import { boundaryText, readBoundary } from './boundaryGeoJson';
import { buildStockpileCopc, OFFSET, POLYGON, rawChunkDecoder } from '../fixtures/copc/stockpileCopc';

const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };

/** A CRS service whose reference a test can change. */
export function sceneCrs(info: object = UTM) {
  let now = info;
  let revision = 0;
  return {
    crsRevision: () => revision,
    current: () => now,
    context: () => spatialContextFrom(now as never),
    set: (next: object) => { now = { ...now, ...next }; revision++; },
  };
}

export interface Scene {
  readonly cloud: StreamingPointCloud;
  readonly receipt: AreaReceipt;
  readonly dtm: DtmGrid;
  readonly bytes: ArrayBuffer;
  /** Registered IDs of the ground and surface methods the terrain core ran. */
  readonly methods: readonly string[];
  /** What the run records for its receipt, the operations it ran and the points it read. */
  readonly run: AreaRunFacts;
  readonly execution: TerrainExecution;
  readonly read: AreaReadResult;
}

let built: Promise<ArrayBuffer> | null = null;
/** The stockpile file, built once per test file. */
export const stockpileBytes = (): Promise<ArrayBuffer> => (built ??= buildStockpileCopc().then((b) => b.buffer));

/** The same file with every record in class 2. */
export async function groundClassBytes(): Promise<ArrayBuffer> {
  const { buffer, nodes, offsets } = await buildStockpileCopc();
  const bytes = new Uint8Array(buffer.slice(0));
  // Records are 30 bytes, and byte 16 of each is its class.
  for (const [id, records] of nodes) records.forEach((_r, i) => { bytes[offsets.get(id)! + i * 30 + 16] = 2; });
  return bytes.buffer;
}

export async function openScene(bytes: ArrayBuffer, local = true): Promise<StreamingPointCloud> {
  return StreamingPointCloud.open(local ? new LocalFileRangeSource(new File([bytes], 's.copc.laz')) : new ArrayBufferRangeSource(bytes.slice(0)), 's.copc.laz');
}

/**
 * Open the scan and make the receipt of its polygon, from a drawn outline, from
 * a boundary file, or from a clip box that keeps the heights of `clip`.
 * `appGrid` takes the app's own cell and margin. `offset` places the scene at
 * another map position.
 */
export async function makeScene(o: { boundary?: boolean; clip?: readonly [number, number]; appGrid?: boolean; wholeFile?: boolean; crs?: ReturnType<typeof sceneCrs>; bytes?: ArrayBuffer; offset?: readonly [number, number, number] } = {}): Promise<Scene> {
  const bytes = o.bytes ?? (o.offset ? (await buildStockpileCopc(o.offset)).buffer : await stockpileBytes());
  const outline = o.offset ? POLYGON.map(([x, y]): [number, number] => [x - OFFSET[0] + o.offset![0], y - OFFSET[1] + o.offset![1]]) : POLYGON;
  const cloud = await openScene(bytes);
  const crs = (o.crs ?? sceneCrs()) as never;
  const [ox, oy, oz] = cloud.renderOrigin;
  const xs = outline.map(([x]) => x);
  const ys = outline.map(([, y]) => y);
  const box = o.clip && { min: [Math.min(...xs) - ox, Math.min(...ys) - oy, o.clip[0] - oz], max: [Math.max(...xs) - ox, Math.max(...ys) - oy, o.clip[1] - oz] };
  const viewer = { streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [], getClip: () => ({ enabled: true, mode: 'keep-inside', box }) } as never;
  const drawn = { id: 'm1', kind: 'area', name: 'Polygon 1', closed: true, points: outline.map(([x, y]) => [x - ox, y - oy, 0]) } as unknown as Measurement;
  const planned = () => {
    if (o.boundary) return planImportedArea(readBoundary(boundaryText(POLYGON, 32613)), viewer, crs);
    return o.clip ? planClipBox(viewer, crs) : planArea(drawn, viewer, crs);
  };
  const plan = planned() as AreaPlan;
  const [CELL, MARGIN] = o.appGrid ? [areaCellSize(plan), AREA_MARGIN_CELLS] : [2, 40];
  const read = withHierarchyGaps(await readCopcArea({
    source: cloud.source, decoder: rawChunkDecoder, ring: plan.ring, renderOrigin: cloud.renderOrigin, margin: MARGIN * CELL, heightRange: plan.heightRange, ...(plan.edgeTestCeiling ? { edgeTestCeiling: plan.edgeTestCeiling } : {}),
  }), cloud.octree);
  const base = areaRunFrom(plan, read, crs, new AbortController().signal);
  const params = {
    ...areaCoreParams(plan, read, crs),
    cellSizeM: CELL,
    areaReport: areaReportOf(plan.ring, cloud.renderOrigin, areaEdgePad(read.edgeTolerance, plan.ring, cloud.renderOrigin), read.inside, MARGIN),
  };
  const { dtm, execution } = computeTerrainCore(read.xyz, params);
  const area = { ...base.basis, marginCells: MARGIN, marginDistance: MARGIN * CELL, cellSize: CELL };
  const run = { ...base.receipt!, area, params };
  const receipt = buildAreaReceipt({
    run, dtm, software: 'OpenLiDARViewer test',
    sourceSha256: o.wholeFile ? sha256Hex(new Uint8Array(bytes)) : null, sourceSha256Note: 'not computed',
  });
  return { cloud, receipt, dtm, bytes, methods: executedMethodIds(execution!).filter((id) => !id.startsWith('olv.validation.')), run, execution: execution!, read };
}

/** A viewer whose scan a test can switch, and a decoder that counts the chunks it decodes. */
export function sceneViewer(cloud: StreamingPointCloud) {
  const viewer = {
    streamingCloud: cloud as StreamingPointCloud | null,
    decoded: 0,
    beforeDecode: null as null | (() => void | Promise<void>),
    beside: [] as string[],
    clouds: () => viewer.beside,
    streamingDecoder: {
      decode: async (chunk, meta, s) => {
        viewer.decoded++;
        await viewer.beforeDecode?.();
        return rawChunkDecoder.decode(chunk, meta, s);
      },
    } as ChunkDecoder,
  };
  return viewer;
}

/** The app's own terrain runner over a panel that keeps the result it is given. */
export function terrainPanel(cloud: StreamingPointCloud, crs: ReturnType<typeof sceneCrs>) {
  const panel = { result: null as AnalyseContoursResult | null, basis: null as unknown };
  const runner = createTerrainAnalysisRunner({
    getViewer: () => ({ gatherTerrainPositions: () => null, clouds: () => [], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: cloud }) as never,
    getAnalysePanel: () => ({
      isVisible: () => true, setBusy() {}, setStatus() {}, setContourFrame(f: { analysedBasis?: unknown } | null) { panel.basis = f?.analysedBasis ?? null; }, resultRef: () => null, setStaleNotice() {},
      update: (r: AnalyseContoursResult) => { panel.result = r; }, setDerivedLayersList() {}, setContourLayerControls() {},
    }) as never,
    getActiveId: () => 's', crsService: crs as never,
  });
  const land: RecipeHost['land'] = async (make, signal) => {
    const request = runner.beginArea(runner.ticket())!;
    signal.addEventListener('abort', () => request.cancel(), { once: true });
    return (await runner.runArea({ ...make(request.signal), request })) ? panel.result!.dtm : null;
  };
  return { panel, land };
}

export function sceneHost(viewer: ReturnType<typeof sceneViewer>, over: Partial<RecipeHost> & { crs?: ReturnType<typeof sceneCrs> } = {}): RecipeHost {
  const { crs = sceneCrs(), ...rest } = over;
  return {
    getViewer: () => viewer as never,
    crsService: crs as never,
    hashFile: async (file) => sha256Hex(new Uint8Array(await file.arrayBuffer())),
    land: async () => { throw new Error('nothing was accepted'); },
    software: { version: '0.0.0', commit: 'abc1234' },
    ...rest,
  };
}

export const AREA_STEP: RecipeStep = { op: 'repeat-area', source: 'active-copc', receipt: 'area-receipt' };
export const COMPARE_STEP: RecipeStep = { op: 'compare-checkpoints', table: 'survey', tolerance: 0.15, unit: 'm' };
export const reviewStepOf = (includeCheckpointSummary = false): RecipeStep => ({ op: 'preview-review', includeCheckpointSummary });
export const recipeFile = (...steps: RecipeStep[]): Uint8Array => analysisRecipeBytes({ format: 'olv.analysis-recipe', version: 1, steps } as AnalysisRecipe);

/** `n` independent checkpoints on the terrain, each `offset` under its cell's height, one outside it and one that cannot be read. */
export function checkpointCsvFor({ receipt, dtm }: Pick<Scene, 'receipt' | 'dtm'>, n: number, offset = 0.05): string {
  const [ox, oy, oz] = receipt.frame.renderOrigin;
  const rows = ['id,easting,northing,elevation,usage'];
  for (let i = 0; i < dtm.z.length && rows.length <= n; i++) {
    if (dtm.coverage[i] === 0) continue;
    const x = ox + dtm.originH1 + ((i % dtm.cols) + 0.5) * dtm.cellSizeM;
    const y = oy + dtm.originH2 + (Math.floor(i / dtm.cols) + 0.5) * dtm.cellSizeM;
    rows.push(`P${rows.length},${x},${y},${dtm.z[i]! + oz - offset},independent`);
  }
  return [...rows, `OUT,${ox - 5000},${oy},10,independent`, 'BAD,x,y,z,independent', ''].join('\n');
}

/** The value, or a thrown error naming why it was refused. */
export function ready<T extends object>(v: T | RunStop): T {
  if ('state' in v && 'code' in v) throw new Error(`${v.code}: ${v.detail}`);
  return v as T;
}

/** Bind a receipt and, with `csv`, a checkpoint file, as the dialog does. */
export function planScene(host: RecipeHost, receipt: AreaReceipt, steps: RecipeStep[], csv?: string, settings: Partial<CheckpointSettings> = {}): RecipePlan {
  const bound = ready<BoundReceipt>(bindReceipt(areaReceiptBytes(receipt), host));
  const file = csv === undefined ? null : ready<CheckpointFile>(readCheckpointFile(new TextEncoder().encode(csv)));
  return ready<RecipePlan>(planRecipe(ready<{ recipe: AnalysisRecipe; sha256: string }>(readAnalysisRecipe(recipeFile(...steps))), bound, file && {
    file, settings: { mapping: guessCheckpointColumns(file.table.header), defaultUsage: null, uncertaintyMeaning: 'unknown', ...settings },
  }));
}
