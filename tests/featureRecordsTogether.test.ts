/**
 * featureRecordsTogether.test.ts: one terrain result through Analyse by
 * boundary, Compare with checkpoints, Inspect terrain and Repeat analysis. Each
 * record names the same terrain grid, says what was read, and states what it
 * holds and what was assumed.
 *
 * The scan, the area read, the terrain run and the records are the real code.
 * The panel is a stand-in that keeps the last result, and the checkpoint
 * dialog and the downloads are recorders.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointDialogInput } from '../src/ui/checkpointDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
vi.mock('../src/ui/checkpointDialog', async (orig) => ({ ...(await orig<object>()), openCheckpointDialog: (i: unknown) => { dialogs.push(i); return () => {}; } }));
vi.mock('../src/io/download', async (orig) => ({ ...(await orig<object>()), triggerDownload: () => {}, downloadBytes: () => {} }));

import { previewBoundary, type BoundaryShell } from '../src/app/boundaryWiring';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { checkpointInputOf, openCheckpointCheck, type TerrainResultPanel } from '../src/app/checkpointWiring';
import { createRepeatSession } from '../src/app/repeatAnalysisWiring';
import { heldCheckpointComparison } from '../src/app/heldCheckpointComparison';
import { checkpointSummaryOffer } from '../src/app/checkpointSummaryRecord';
import { terrainFindingOffers } from '../src/app/terrainFindingRecord';
import { verticalUnitDeclared } from '../src/app/measurementExportFrame';
import { areaRunOf } from '../src/terrain/export/areaRunFacts';
import { areaReceiptBytes, buildAreaReceipt } from '../src/terrain/export/areaReceipt';
import { attentionScaleOf } from '../src/terrain/export/attentionInputs';
import { attentionRequest, runInspectionJob } from '../src/terrain/inspection/inspectTerrain';
import { groupAt } from '../src/terrain/inspection/attentionGroups';
import { terrainFindingOf } from '../src/terrain/inspection/saveFinding';
import { sha256Hex } from '../src/terrain/export/sha256';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { CheckpointSummaryRecord } from '../src/validation/checkpointExport';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { LocalFileRangeSource } from '../src/io/range/LocalFileRangeSource';
import { resolvedHorizontalUnitToMetres, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { analysisRecordFile, readAnalysisRecord, type AnalysisRecord } from '../src/review/analysisRecords';
import { analysisRecordLines } from '../src/review/analysisText';
import { guessCheckpointColumns, mapCheckpointRows, readCheckpointTable } from '../src/validation/checkpointCsv';
import { analysePanelDom } from './helpers/areaPanelDom';
import { boundaryText } from './helpers/boundaryGeoJson';
import { AREA_STEP, checkpointCsvFor, COMPARE_STEP, recipeFile, reviewStepOf, sceneCrs, stockpileBytes } from './helpers/repeatScene';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';
import { POLYGON, rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const quiet = (): void => {};
/** The fixture's outline at a third of its size, which keeps the app's own cell size and makes a small grid. */
const [OUTLINE_X, OUTLINE_Y] = POLYGON[0]!;
const OUTLINE = POLYGON.map(([x, y]) => [OUTLINE_X + (x - OUTLINE_X) / 3, OUTLINE_Y + (y - OUTLINE_Y) / 3] as const);
beforeEach(() => { dialogs.length = 0; });

const UTM = { kind: 'projected', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };

async function app(info: object) {
  analysePanelDom();
  const crs = sceneCrs(info);
  const cloud = await StreamingPointCloud.open(new LocalFileRangeSource(new File([await stockpileBytes()], 's.copc.laz')), 's.copc.laz');
  const held = { result: null as AnalyseContoursResult | null, basis: null as AnalysedBasis | null };
  const viewer = {
    gatherTerrainPositions: () => null, clouds: () => [] as string[], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: cloud, streamingDecoder: rawChunkDecoder,
    measure: { getMeasurements: () => [] }, hasStreamingCloud: true, onDrawnFrame: () => quiet,
  };
  // The frame facts, worked out as the app hands them to the Analyse panel.
  const panel = {
    isVisible: () => true, setBusy: quiet, setStatus: quiet, setContourFrame: (f: { analysedBasis?: AnalysedBasis } | null) => { held.basis = f?.analysedBasis ?? null; },
    resultRef: () => null, setStaleNotice: quiet, update: (r: AnalyseContoursResult) => { held.result = r; }, setDerivedLayersList: quiet, setContourLayerControls: quiet,
    element: { prepend: quiet }, currentResultForProvenance: () => held.result, currentAnalysedBasis: () => held.basis, subscribeResult: () => quiet,
    flowPulseInput: () => held.result && ({
      result: held.result, layerId: 'v1', filename: 's.copc.laz', isGeographic: false, sceneUpAxis: 'z' as const, isStale: () => false,
      worldOriginX: cloud.renderOrigin[0], worldOriginY: cloud.renderOrigin[1], worldOriginZ: cloud.renderOrigin[2],
      crsName: 'EPSG:32613', resolvedUnitToMetres: resolvedHorizontalUnitToMetres(crs.context(), null) ?? null,
      verticalUnitToMetres: verticalMetresPerUnit(crs.context(), 'horizontal-when-known') ?? null, verticalUnitDeclared: verticalUnitDeclared(crs.context(), crs.current() as never),
    }),
  };
  const runner = createTerrainAnalysisRunner({ getViewer: () => viewer as never, getAnalysePanel: () => panel as never, getActiveId: () => 's', crsService: crs as never });
  return { cloud, viewer, crs, held, panel: panel as typeof panel & TerrainResultPanel, runner };
}
type App = Awaited<ReturnType<typeof app>>;

async function boundaryGrid(a: App): Promise<string> {
  const shell = { getViewer: () => a.viewer as never, crsService: a.crs as never, runner: () => a.runner, showPanel: async () => a.panel as never, toast: quiet } as BoundaryShell;
  const p = await previewBoundary(shell, new File([boundaryText(OUTLINE, 32613)], 'pad.geojson'));
  if (!('run' in p)) throw new Error(p.refusal);
  const end = await p.run(new AbortController().signal, quiet);
  if (end.state !== 'ready') throw new Error(end.message);
  return end.summary.gridId;
}

function findingRecord(a: App): AnalysisRecord {
  const t = a.panel.flowPulseInput()!;
  const worldOrigin = { x: t.worldOriginX, y: t.worldOriginY, z: t.worldOriginZ };
  const scale = attentionScaleOf(t.result, { worldOrigin, isGeographic: false, linearUnit: 'metre', horizontalUnitToMetres: t.resolvedUnitToMetres, verticalUnitToMetres: t.verticalUnitToMetres });
  const job = runInspectionJob(attentionRequest({
    dtm: t.result.dtm, scale, sensitivityRange: null, worldOrigin,
    frame: { crs: t.result.dtm.crs ?? t.crsName, horizontalUnitToMetres: t.resolvedUnitToMetres, verticalUnitToMetres: t.verticalUnitToMetres },
  }, 'job'));
  if (!job.ok || job.kind !== 'attention') throw new Error('The terrain was not inspected.');
  return terrainFindingOffers([{ id: 'n1', terrainFinding: terrainFindingOf(job.value, groupAt(job.value.table, 0), scale, a.held.basis) } as never], ['s'])[0]!.record();
}

const heldRecord = (): AnalysisRecord => checkpointSummaryOffer(heldCheckpointComparison()!, 's').record(false);
const terrainOf = (r: AnalysisRecord): string => (r.payload as CheckpointSummaryRecord).terrainId;
const gridOf = (r: AnalysisRecord): string => (r.payload as { gridId: string }).gridId;

describe.each([
  ['states no height unit', UTM, true],
  ['states its height unit', { ...UTM, verticalUnitToMetres: 1, verticalDatum: 'EGM2008 height', verticalEpsg: 3855 }, false],
] as const)('one terrain of a boundary file, on a scan that %s', (_what, info, assumed) => {
  it('is the same grid in every record, and each record says what was read, held and assumed', { timeout: TERRAIN_RUN_TIMEOUT_MS }, async () => {
    const a = await app(info);
    const zone = await boundaryGrid(a);
    const dtm = a.held.result!.dtm;
    const receipt = areaReceiptBytes(buildAreaReceipt({ run: areaRunOf(dtm)!, dtm, sourceSha256: sha256Hex(new Uint8Array(await stockpileBytes())), sourceSha256Note: '', software: 'test' }));
    const csv = checkpointCsvFor({ receipt: JSON.parse(new TextDecoder().decode(receipt)), dtm } as never, 25);
    const table = readCheckpointTable(csv);
    if ('refusal' in table) throw new Error(table.refusal);
    const mapping = guessCheckpointColumns(table.header);

    const compare = async (): Promise<AnalysisRecord> => {
      await openCheckpointCheck({ input: async () => checkpointInputOf(a.panel), toast: (t) => { throw new Error(t); } });
      const d = dialogs.at(-1) as CheckpointDialogInput;
      const NOTE = 'The scan does not state its height unit. Its heights are taken as m.';
      expect(d.assumptions!.includes(NOTE)).toBe(assumed);
      expect(d.survey!.notes).toEqual(assumed ? [NOTE] : []);
      d.compare(mapCheckpointRows(table, mapping, null), 0.15, 'unknown');
      const r = heldRecord();
      expect(r.warnings.includes(NOTE)).toBe(assumed);
      return r;
    };
    const first = await compare();
    const finding = findingRecord(a);

    const session = createRepeatSession({ getViewer: () => a.viewer as never, crsService: a.crs as never, runner: () => a.runner, showPanel: async () => a.panel as never, createReviewPackage: async () => {}, toast: quiet });
    expect(await session.choose('recipe', new File([recipeFile(AREA_STEP, COMPARE_STEP, reviewStepOf(true)) as BlobPart], 'r.json'))).toBeNull();
    expect(await session.choose('receipt', new File([receipt as BlobPart], 'a.json'))).toBeNull();
    expect(await session.choose('checkpoints', new File([csv], 'c.csv'))).toBeNull();
    const settings = { mapping, defaultUsage: null, uncertaintyMeaning: 'unknown' } as const;
    const run = await session.run(settings, { line: quiet, step: quiet });
    expect(run.finished).toBe(true);
    expect(await session.accept()).toMatchObject({ done: true });
    const repeated = heldRecord();
    const after = await compare();

    expect({ zone, first: terrainOf(first), repeated: terrainOf(repeated), after: terrainOf(after), inspectedAgain: gridOf(findingRecord(a)) })
      .toEqual(Object.fromEntries(['zone', 'first', 'repeated', 'after', 'inspectedAgain'].map((k) => [k, gridOf(finding)])));

    // The sentence of the run record travels with the summary made in the same run.
    const ASSUMED = 'The scan states no height unit. Its heights and the tolerance are taken in its horizontal unit, m.';
    expect(run.notes.includes(ASSUMED)).toBe(assumed);
    expect(analysisRecordLines(repeated).includes(ASSUMED)).toBe(assumed);

    for (const r of [first, finding, repeated]) {
      const lines = analysisRecordLines(r);
      const read = lines.find((l) => l.startsWith('Points analysed'))!;
      expect(read).toMatch(/Read inside a selected area, complete\.$/);
      expect(r.basis.area!.selectionSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(lines.at(-1)).toContain('a SHA-256 of the area read');
      const { entry, file } = analysisRecordFile(r);
      expect(readAnalysisRecord(entry, file.bytes)).toMatchObject({ ok: true });
    }
  });
});
