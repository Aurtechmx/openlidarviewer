/**
 * The repeat analysis from its bound files to the terrain it hands over: what
 * is refused before anything is read, that the same receipt repeats twice, that
 * nothing follows a step that stopped, and that a changed scan drops the run.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindReceipt, checkpointSettingsSha256, comparisonTerms, planRecipe, readCheckpointFile, RecipeRunner, REFUSAL_SUMMARY, UNCHECKED_NOTE, type RecipeHost } from '../src/app/analysisRecipeRunner';
import { analysisRunBytes, readAnalysisRun, scientificPart, type AnalysisRunRecord } from '../src/process/analysisRunRecord';
import { readAnalysisRecipe } from '../src/process/analysisRecipe';
import { areaReceiptBytes, areaResultDigests, buildAreaReceipt, type AreaReceipt } from '../src/terrain/export/areaReceipt';
import { areaRunOf } from '../src/terrain/export/areaRunFacts';
import { setTerrainCoreClientFactory } from '../src/terrain/worker/computeTerrainCoreAsync';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';
import { HttpRangeSource } from '../src/io/range/HttpRangeSource';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { AREA_STEP, checkpointCsvFor, COMPARE_STEP, groundClassBytes, makeScene, openScene, planScene, recipeFile, reviewStepOf, sceneCrs, sceneHost, sceneViewer, terrainPanel, type Scene } from './helpers/repeatScene';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';

vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

let scene: Scene;
let whole: Scene;
beforeAll(async () => {
  scene = await makeScene();
  whole = await makeScene({ wholeFile: true });
}, TERRAIN_RUN_TIMEOUT_MS);

const quiet = { line: () => {} };
const states = (r: AnalysisRunRecord): string[] => r.steps.map((s) => s.state);
type Json = Record<string, Record<string, unknown>>;
/** The receipt with some of its fields given other values. */
const edited = (r: AreaReceipt, change: (j: Json) => void): AreaReceipt => {
  const j = structuredClone(r) as unknown as Json;
  change(j);
  return j as unknown as AreaReceipt;
};
const bind = (r: AreaReceipt | string, host: RecipeHost) => bindReceipt(typeof r === 'string' ? new TextEncoder().encode(r) : areaReceiptBytes(r), host);

/** Count every read of the scan's file. */
function countReads(cloud: Scene['cloud']): { n: number } {
  const seen = { n: 0 };
  for (const name of ['readNodeChunk', 'loadChildPage', 'rereadDigest'] as const) {
    const own = (cloud.source[name] as (...a: unknown[]) => unknown).bind(cloud.source);
    (cloud.source as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => { seen.n++; return own(...a); };
  }
  return seen;
}

describe('binding', () => {
  it('reads nothing from the scan, for the recipe, the receipt and the checkpoints', async () => {
    const cloud = await openScene(scene.bytes);
    const viewer = sceneViewer(cloud);
    const reads = countReads(cloud);
    const plan = planScene(sceneHost(viewer), scene.receipt, [AREA_STEP, COMPARE_STEP, reviewStepOf(true)], checkpointCsvFor(scene, 25));
    expect(plan.bound.cost).toMatchObject({ nodes: scene.receipt.read.nodesRequired, refusal: null });
    expect(plan.comparison?.terms).toMatchObject({ unit: 'm', tolerance: 0.15 });
    expect({ reads: reads.n, decoded: viewer.decoded }).toEqual({ reads: 0, decoded: 0 });
  });

  const refusals: ReadonlyArray<readonly [string, string, (j: Json) => void]> = [
    ['another receipt version', 'schema.unsupported', (j) => { (j as Record<string, unknown>).version = 2; }],
    ['another file', 'source.mismatch', (j) => { j.source!.headFingerprint = 'olvsrc1-copc:other'; }],
    ['no fingerprint', 'source.unverified', (j) => { j.source!.headFingerprint = null; }],
    ['a partial read', 'coverage.incomplete', (j) => { j.read!.status = 'partial'; }],
    ['a node missing from a read called complete', 'coverage.incomplete', (j) => { j.read!.nodesRead = (j.read!.nodesRequired as number) - 1; }],
    ['another edge rule', 'method.unsupported', (j) => { j.selection!.edge = 'excluded'; }],
    ['kept Withheld points', 'method.unsupported', (j) => { j.selection!.withheld = 'included'; }],
    ['a sampled run', 'method.unsupported', (j) => { j.settings!.sampled = true; }],
    ['a setting this build does not have', 'receipt.invalid', (j) => { j.settings!.magic = 1; }],
    ['a moved grid origin', 'receipt.invalid', (j) => { j.grid!.origin = [(j.grid!.origin as number[])[0]! + 2, (j.grid!.origin as number[])[1]]; }],
    ['a grid moved with its settings', 'receipt.invalid', (j) => {
      const e = j.settings!.gridExtent as Record<string, number>;
      j.settings!.gridExtent = { minH1: e.minH1! + 8, maxH1: e.maxH1! + 8, minH2: e.minH2, maxH2: e.maxH2 };
      j.grid!.origin = [(j.grid!.origin as number[])[0]! + 8, (j.grid!.origin as number[])[1]];
    }],
    ['another spacing in the settings', 'receipt.invalid', (j) => { j.settings!.cellSizeM = 1; }],
    ['other grid dimensions', 'receipt.invalid', (j) => { j.grid!.cols = (j.grid!.cols as number) + 1; }],
    ['another margin distance', 'receipt.invalid', (j) => { j.margin!.distance = 10; }],
    ['a margin too wide to hold', 'receipt.invalid', (j) => { j.margin!.cells = 5000; j.margin!.distance = 10_000; }],
    ['bounds of another outline', 'receipt.invalid', (j) => { j.area!.bounds = [0, 0, 1, 1]; }],
    ['another unit than its settings', 'receipt.invalid', (j) => { j.units!.verticalToMetres = 0.3048; }],
    ['another EPSG code than its settings', 'receipt.invalid', (j) => { j.frame!.horizontalEpsg = 32614; }],
    ['other excluded classes than its settings', 'receipt.invalid', (j) => { j.selection!.classesExcludedBeforeGround = [7]; }],
    ['counts that do not add up', 'receipt.invalid', (j) => { j.counts!.selected = (j.counts!.selected as number) + 1; }],
    ['a digest that is not one', 'receipt.invalid', (j) => { j.result!.heights = 'x'; }],
    ['a field this build does not know', 'receipt.invalid', (j) => { j.result!.extra = 1; }],
    ['a coordinate system the scan does not have', 'frame.mismatch', (j) => { j.frame!.horizontalEpsg = 32614; j.settings!.horizontalEpsg = 32614; }],
    ['a height unit the scan does not have', 'frame.mismatch', (j) => { j.units!.verticalToMetres = 0.3048; j.settings!.verticalUnitToMetres = 0.3048; }],
    ['another point count than the scan has', 'source.mismatch', (j) => { j.source!.pointCount = (j.source!.pointCount as number) + 1000; }],
    ['another reach past the scan', 'source.mismatch', (j) => { j.area!.reachesPastSource = !j.area!.reachesPastSource; }],
    ['another grid registration', 'receipt.invalid', (j) => { j.grid!.registration = 'centre of the lower-left cell'; }],
    ['another point order', 'receipt.invalid', (j) => { j.selection!.order = 'random'; }],
    ['another use of its margin', 'receipt.invalid', (j) => { j.margin!.use = 'reported'; }],
    ['another height tolerance', 'receipt.invalid', (j) => { j.result!.heightTolerance = 1; }],
    ['another render origin', 'frame.mismatch', (j) => {
      const o = j.frame!.renderOrigin as number[];
      j.frame!.renderOrigin = [o[0], o[1], o[2]! + 1];
    }],
  ];
  it.each(refusals)('refuses %s before the run', async (_what, code, change) => {
    const viewer = sceneViewer(scene.cloud);
    expect(bind(edited(scene.receipt, change), sceneHost(viewer))).toMatchObject({ state: 'refused', code, detail: expect.stringMatching(/\w.*\.$/) });
    expect(viewer.decoded).toBe(0);
  });

  it.each([
    ['samplePointScale', 50], ['holdoutSeed', 99], ['localFrameName', 'Other frame'], ['latitudeDeg', 45], ['verticalAxis', 'y'],
    ['trustGroundClassification', true], ['trustGroundClassification', false], ['aggregation', 'mean'], ['interpolation', 'idw'], ['geodesicNodeBudget', 1e9],
    ['ground', { slope: 0.01, elevationThresholdM: 0.01 }], ['residentOnly', true],
  ])('refuses a receipt whose setting %s is %j, which no area analysis takes', (key, value) => {
    const viewer = sceneViewer(scene.cloud);
    const got = bind(edited(scene.receipt, (j) => { j.settings![key] = value; }), sceneHost(viewer));
    expect(got).toMatchObject({ state: 'refused', code: 'method.unsupported', detail: expect.stringMatching(/^This receipt/) });
    // The sentence names the setting in words, not by its field.
    if (/[A-Z]/.test(key)) expect((got as { detail: string }).detail).not.toContain(key);
  });

  it('refuses a boundary receipt placed on another grid than its scan, or by another rule', async () => {
    const { receipt, cloud } = await makeScene({ boundary: true });
    const host = sceneHost(sceneViewer(cloud));
    const imported = (change: (i: Record<string, unknown>) => void) => bind(edited(receipt, (j) => change(j.area!.imported as Record<string, unknown>)), host);
    expect(bind(receipt, host)).toHaveProperty('receipt');
    expect(imported((i) => { i.toEpsg = 32614; })).toMatchObject({ code: 'receipt.invalid' });
    expect(imported((i) => { i.fileVertices = 5000; })).toMatchObject({ code: 'receipt.invalid' });
    expect(imported((i) => { i.from = 'elsewhere'; })).toMatchObject({ code: 'receipt.invalid' });
    expect(imported((i) => { (i.transform as Record<string, unknown>).version = 9; })).toMatchObject({ code: 'method.unsupported' });
    expect(imported((i) => { (i.transform as Record<string, unknown>).maxDeviation = 5; })).toMatchObject({ code: 'method.unsupported' });
  });

  it('says which of the receipt and the scan has no fingerprint', async () => {
    const host = sceneHost(sceneViewer(scene.cloud));
    expect(bind(edited(scene.receipt, (j) => { j.source!.headFingerprint = null; }), host)).toMatchObject({ code: 'source.unverified', detail: expect.stringMatching(/^The receipt holds no fingerprint/) });
    const cloud = await openScene(scene.bytes);
    Object.defineProperty(cloud.source, 'sourceDigest', { value: null });
    expect(bind(scene.receipt, sceneHost(sceneViewer(cloud)))).toMatchObject({ code: 'source.unverified', detail: expect.stringMatching(/^The open scan has no fingerprint/) });
  });

  it('refuses an outline that crosses itself, a file that is no receipt, and one too large to be one', () => {
    const host = sceneHost(sceneViewer(scene.cloud));
    const bow = edited(scene.receipt, (j) => { const r = j.area!.ring as number[][]; j.area!.ring = [r[0], r[2], r[1], r[3], r[4]]; });
    expect(bind(bow, host)).toMatchObject({ code: 'receipt.invalid', detail: expect.stringContaining('outline') });
    expect(bind('{', host)).toMatchObject({ code: 'receipt.invalid', detail: 'This is not an area receipt: it is not JSON text.' });
    expect(bind('{"kind":"other"}', host)).toMatchObject({ code: 'receipt.invalid' });
    expect(bindReceipt({ byteLength: 16 * 1024 * 1024 + 1 } as Uint8Array, host)).toMatchObject({ code: 'receipt.invalid', detail: expect.stringContaining('too large') });
  });

  it('refuses with no COPC scan, with a second scan open, and with a recorded file hash on a scan that has no file', async () => {
    const none = sceneViewer(scene.cloud);
    none.streamingCloud = null;
    expect(bind(scene.receipt, sceneHost(none))).toMatchObject({ code: 'source.unsupported' });
    const two = sceneViewer(scene.cloud);
    two.beside.push('b');
    expect(bind(scene.receipt, sceneHost(two))).toMatchObject({ code: 'source.unsupported', detail: expect.stringContaining('Another scan is open') });
    const remote = sceneViewer(await openScene(scene.bytes, false));
    expect(bind(whole.receipt, sceneHost(remote))).toMatchObject({ code: 'source.unverified', detail: expect.stringContaining('SHA-256 of the whole scan file') });
    expect(bind(scene.receipt, sceneHost(remote))).toHaveProperty('receipt');
  });

  it('names a missing checkpoint file, a missing column and a shared column', () => {
    const host = sceneHost(sceneViewer(scene.cloud));
    const bound = bind(scene.receipt, host) as never;
    const recipe = readAnalysisRecipe(recipeFile(AREA_STEP, COMPARE_STEP)) as never;
    const file = readCheckpointFile(new TextEncoder().encode('id,a,b,c\nP1,1,2,3\n')) as never;
    const settings = { defaultUsage: null, uncertaintyMeaning: 'unknown' as const };
    expect(planRecipe(recipe, bound, null)).toMatchObject({ code: 'checkpoints.missing' });
    expect(planRecipe(recipe, bound, { file, settings: { ...settings, mapping: { x: 1, y: 2 } } })).toMatchObject({ code: 'checkpoints.mapping' });
    expect(planRecipe(recipe, bound, { file, settings: { ...settings, mapping: { x: 1, y: 1, z: 3 } } })).toMatchObject({ code: 'checkpoints.mapping', detail: expect.stringContaining('column of their own') });
    expect(planRecipe(recipe, bound, { file, settings: { ...settings, mapping: { x: 1, y: 2, z: 3 } } })).toHaveProperty('comparison');
    expect(readCheckpointFile(new TextEncoder().encode('1,2,3\n'))).toMatchObject({ code: 'checkpoints.invalid' });
    for (const xml of ['<?xml version="1.0"?>\n<LandXML/>', '\uFEFF \n<LandXML version="1.2">']) {
      expect(readCheckpointFile(new TextEncoder().encode(xml))).toMatchObject({ code: 'checkpoints.invalid', detail: expect.stringMatching(/reads checkpoints from a CSV file\. Compare with checkpoints reads the survey points of a LandXML file\.$/) });
    }
  });

  it('converts the tolerance to the height unit once, and refuses an unknown or a mixed one', () => {
    const units = (u: object): AreaReceipt => ({ ...scene.receipt, units: { ...scene.receipt.units, ...u } });
    const FT = 0.3048;
    expect(comparisonTerms(units({ horizontalToMetres: FT, verticalToMetres: FT }), 0.3048)).toMatchObject({ unit: 'ft', tolerance: 1 });
    expect(comparisonTerms(units({ verticalKnown: false }), 0.15)).toMatchObject({ code: 'vertical.unverified' });
    expect(comparisonTerms(units({ horizontalKnown: false }), 0.15)).toMatchObject({ code: 'frame.unsupported' });
    expect(comparisonTerms(units({ verticalToMetres: FT }), 0.15)).toMatchObject({ code: 'vertical.unverified', detail: expect.stringContaining('ft against m') });
  });

  it('digests the columns and settings that are in use', () => {
    const base = { mapping: { x: 1, y: 2, z: 3 }, defaultUsage: null, uncertaintyMeaning: 'unknown' } as const;
    const sha = checkpointSettingsSha256(base);
    expect(checkpointSettingsSha256({ ...base, uncertaintyMeaning: 'rmse' })).toBe(sha);
    expect(checkpointSettingsSha256({ ...base, defaultUsage: 'independent' })).not.toBe(sha);
    expect(checkpointSettingsSha256({ ...base, mapping: { x: 2, y: 1, z: 3 } })).not.toBe(sha);
  });
});

describe('a run', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  it('repeats the same receipt twice with the same record, checks, support, heights and checkpoint populations', async () => {
    const csv = checkpointCsvFor(whole, 25);
    const once = async () => {
      const cloud = await openScene(whole.bytes);
      const host = sceneHost(sceneViewer(cloud));
      const end = await new RecipeRunner(host).run(planScene(host, whole.receipt, [AREA_STEP, COMPARE_STEP, reviewStepOf()], csv), quiet);
      return end;
    };
    const [a, b] = [await once(), await once()];
    expect(a.record.stop).toBeNull();
    expect(states(a.record)).toEqual(['done', 'done', 'waiting']);
    expect(a.record.checks.filter((c) => !c.same)).toEqual([]);
    expect(a.record.checks.map((c) => c.name)).toEqual([
      'read status', 'nodes needed', 'nodes read', 'parts not read', 'points selected', 'Withheld points left out', 'edge tolerance', 'points in the scan file', 'area reaches past the scan',
      'points sent to the estimator', 'margin points', 'points offered to the ground filter', 'point positions', 'point classes', 'inside flags',
      'rules', 'grid', 'grid origin', 'grid extent', 'grid spacing', 'accepted ground returns', 'measured cells', 'filled cells', 'support mask', 'terrain heights',
      'coordinate system', 'EPSG code', 'vertical datum', 'vertical EPSG code', 'horizontal unit', 'height unit',
    ]);
    expect(a.record.inputs.map((i) => [i.id, i.identity])).toEqual([['scan', 'copc-head-root'], ['scan-file', 'sha256'], ['receipt', 'sha256'], ['checkpoints', 'sha256']]);
    expect(a.record).toMatchObject({
      identityScope: 'whole-file',
      artifacts: [{ id: 'support-mask', sha256: whole.receipt.result.supportMask }, { id: 'terrain-heights', sha256: whole.receipt.result.heights }],
      basis: { scope: 'area', analysed: whole.receipt.counts.sentToEstimator, declared: whole.receipt.source.pointCount, area: { complete: true, readNodes: whole.receipt.read.nodesRead } },
      comparison: { counts: { total: 27, rejected: 1, outside: 1, declaredInGrid: 25, returnedDeclared: 25, withinTolerance: 25 }, accuracy: { state: 'reported' }, tolerance: { state: 'reported' } },
    });
    expect(a.record.methods.map((m) => m.id)).toEqual([...whole.methods, 'olv.validation.checkpoint-comparison']);
    expect(a.record.warnings).toContain(UNCHECKED_NOTE);
    expect(a.record.warnings).toContain('Not checked: names of the area, the scan file and the software.');
    expect(scientificPart(b.record)).toEqual(scientificPart(a.record));
    expect(b.record.run.jobId).not.toBe(a.record.run.jobId);
    expect(b.held?.comparison?.comparison.samples).toEqual(a.held?.comparison?.comparison.samples);
    expect(readAnalysisRun(analysisRunBytes(a.record))).toEqual(a.record);
  });

  it('gives the comparison another identity for other checkpoints on the same terrain', async () => {
    const host = sceneHost(sceneViewer(scene.cloud));
    const runner = new RecipeRunner(host);
    const run = async (csv: string) => (await runner.run(planScene(host, scene.receipt, [AREA_STEP, COMPARE_STEP], csv), quiet)).record;
    const [a, b] = [await run(checkpointCsvFor(scene, 25)), await run(checkpointCsvFor(scene, 25, 0.2))];
    expect(b.artifacts).toEqual(a.artifacts);
    expect(b.comparison!.comparisonId).not.toBe(a.comparison!.comparisonId);
    expect([a.comparison!.counts.withinTolerance, b.comparison!.counts.withinTolerance]).toEqual([25, 0]);
  });

  it('keeps a refused accuracy figure as a result and labels it', async () => {
    const host = sceneHost(sceneViewer(scene.cloud));
    const { record, held } = await new RecipeRunner(host).run(planScene(host, scene.receipt, [AREA_STEP, COMPARE_STEP], checkpointCsvFor(scene, 3)), quiet);
    expect(record.stop).toBeNull();
    expect(record.comparison).toMatchObject({ counts: { returnedDeclared: 3 }, accuracy: { state: 'refused', reason: 'insufficient' } });
    expect(record.warnings).toContain(REFUSAL_SUMMARY);
    expect(record.warnings.join(' ')).toContain('The scan states no height unit. Its heights and the tolerance are taken in its horizontal unit, m.');
    expect(held?.comparison).not.toBeNull();
  });

  it('repeats the receipt of a boundary file from the outline it holds', async () => {
    const made = await makeScene({ boundary: true });
    const viewer = sceneViewer(made.cloud);
    const crs = sceneCrs();
    const { panel, land } = terrainPanel(made.cloud, crs);
    const host = sceneHost(viewer, { crs, land });
    const runner = new RecipeRunner(host);
    const { record } = await runner.run(planScene(host, made.receipt, [AREA_STEP]), quiet);
    expect(record.stop).toBeNull();
    expect(await runner.accept()).toBeNull();
    expect(areaRunOf(panel.result!.dtm)!.area).toMatchObject({ name: 'North pad', imported: made.receipt.area.imported });
  });

  it('repeats a receipt with the cell and margin the app itself takes, and names no other settings', async () => {
    const made = await makeScene({ appGrid: true });
    const host = sceneHost(sceneViewer(made.cloud));
    const { record } = await new RecipeRunner(host).run(planScene(host, made.receipt, [AREA_STEP]), quiet);
    expect(record.stop).toBeNull();
    expect(record.checks.every((c) => c.same)).toBe(true);
    expect(record.warnings.join(' ')).not.toContain('takes other settings');
  });

  it('records the ground method the core ran when it takes class 2 on its own', async () => {
    const made = await makeScene({ bytes: await groundClassBytes() });
    expect(made.receipt.settings).not.toHaveProperty('trustGroundClassification');
    expect(made.methods[0]).toBe('olv.ground.asprs-class2');
    const host = sceneHost(sceneViewer(made.cloud));
    const { record } = await new RecipeRunner(host).run(planScene(host, made.receipt, [AREA_STEP]), quiet);
    expect(record.stop).toBeNull();
    expect(record.methods.map((m) => m.id)).toEqual(made.methods);
  });

  it('repeats the receipt of a clip box with its height range', async () => {
    const made = await makeScene({ clip: [20.5, 26] });
    expect(made.receipt.area.heightRange).toEqual([20.5, 26]);
    expect(made.receipt.counts.selected).toBeLessThan(scene.receipt.counts.selected);
    const crs = sceneCrs();
    const { panel, land } = terrainPanel(made.cloud, crs);
    const host = sceneHost(sceneViewer(made.cloud), { crs, land });
    const runner = new RecipeRunner(host);
    const { record } = await runner.run(planScene(host, made.receipt, [AREA_STEP]), quiet);
    expect({ stop: record.stop, differ: record.checks.filter((c) => !c.same) }).toEqual({ stop: null, differ: [] });
    expect(await runner.accept()).toBeNull();
    expect(areaRunOf(panel.result!.dtm)!.area.heightRange).toEqual([20.5, 26]);
  });

  it('repeats and compares on a scan in feet, with the tolerance converted once', async () => {
    const crs = sceneCrs({ kind: 'projected', name: 'State plane ft', epsg: 2231, linearUnitToMetres: 0.3048, linearUnitKnown: true, linearUnit: 'foot' });
    const made = await makeScene({ crs });
    const host = sceneHost(sceneViewer(made.cloud), { crs });
    const run = async (offset: number) => new RecipeRunner(host).run(planScene(host, made.receipt, [AREA_STEP, COMPARE_STEP], checkpointCsvFor(made, 25, offset)), quiet);
    const near = await run(0.45);
    expect(near.record.stop).toBeNull();
    expect(near.held!.comparison!.terms).toMatchObject({ unit: 'ft', tolerance: 0.15 / 0.3048 });
    expect(near.record.comparison!.counts.withinTolerance).toBe(25);
    const { accuracy } = near.held!.comparison!.comparison.summary;
    expect(accuracy.status === 'reported' && accuracy.pooled.bias).toBeCloseTo(0.45, 4);
    expect((await run(0.55)).record.comparison!.counts.withinTolerance).toBe(0);
  });

  it('works on a page served over plain HTTP, and identifies the scan as a secure page does', async () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    try {
      const cloud = await openScene(whole.bytes);
      expect(cloud.source.sourceDigest).toBe(whole.receipt.source.headFingerprint);
      const host = sceneHost(sceneViewer(cloud));
      const { record } = await new RecipeRunner(host).run(planScene(host, whole.receipt, [AREA_STEP]), quiet);
      expect(record).toMatchObject({ stop: null, identityScope: 'whole-file' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says how the scan was identified when the receipt holds no file hash, and which settings a new analysis would change', async () => {
    const host = sceneHost(sceneViewer(scene.cloud), { hashFile: async () => { throw new Error('not asked for'); } });
    const { record } = await new RecipeRunner(host).run(planScene(host, scene.receipt, [AREA_STEP]), quiet);
    expect(record.identityScope).toBe('head-and-root');
    expect(record.warnings.join(' ')).toContain('records no SHA-256 of the whole scan file');
    expect(record.warnings.join(' ')).toContain('takes other settings in this version (grid spacing)');
    expect(record.warnings.join(' ')).toContain('The receipt\'s margin is 40 cells');
  });
});

describe('a run that does not repeat', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  const steps = [AREA_STEP, COMPARE_STEP, reviewStepOf(true)];
  const attempt = async (s: Scene, receipt: AreaReceipt, over: Partial<RecipeHost> = {}, viewer = sceneViewer(s.cloud)) => {
    const host = sceneHost(viewer, over);
    const seen: string[] = [];
    const runner = new RecipeRunner(host);
    const end = await runner.run(planScene(host, receipt, steps, checkpointCsvFor(s, 25)), { line: () => {}, step: (op, state) => seen.push(`${op} ${state}`) });
    return { ...end, seen, runner, viewer };
  };

  it.each([
    ['other heights', 'terrain heights', (j: Json) => { j.result!.heights = 'a'.repeat(64); }],
    ['another support with the same heights', 'support mask', (j: Json) => { j.result!.supportMask = 'b'.repeat(64); }],
    ['other cell counts with the same digests', 'measured cells', (j: Json) => { j.result!.measuredCells = (j.result!.measuredCells as number) - 1; }],
    ['another accepted ground count', 'accepted ground returns', (j: Json) => { j.counts!.acceptedGround = (j.counts!.acceptedGround as number) - 1; }],
    ['other point positions', 'point positions', (j: Json) => { j.inputs!.xyz = 'c'.repeat(64); }],
    ['another edge tolerance', 'edge tolerance', (j: Json) => { j.selection!.edgeTolerance = (j.selection!.edgeTolerance as number) * 2; }],
    ['more nodes', 'nodes needed', (j: Json) => { j.read!.nodesRequired = j.read!.nodesRead = (j.read!.nodesRead as number) + 1; }],
  ])('stops at %s, and runs nothing after it', async (_what, name, change) => {
    const { record, held, seen, runner } = await attempt(scene, edited(scene.receipt, change));
    expect(record.stop).toMatchObject({ state: 'failed', code: 'artifact.mismatch' });
    expect(record.checks.filter((c) => !c.same).map((c) => c.name)).toContain(name);
    expect(states(record)).toEqual(['failed', 'not-run', 'not-run']);
    expect(seen).toEqual(['repeat-area failed']);
    expect({ held, comparison: record.comparison, artifacts: record.artifacts }).toEqual({ held: null, comparison: null, artifacts: [] });
    expect(readAnalysisRun(analysisRunBytes(record))).toEqual(record);
    expect(await runner.accept()).toMatchObject({ code: 'run.not-held' });
  });

  it('stops at excluded classes changed after the run, and names them', async () => {
    const { record } = await attempt(scene, edited(scene.receipt, (j) => { j.settings!.excludeClasses = j.selection!.classesExcludedBeforeGround = [0, 1, 2]; }));
    expect(record.stop).toMatchObject({ code: 'artifact.mismatch' });
    expect(record.warnings.join(' ')).toContain('excluded classes');
  });

  it('lets no changed value of a receipt through but the ones the method page names as copied', async () => {
    const made = await makeScene({ boundary: true, wholeFile: true });
    const at = (o: unknown, path: readonly string[]): Record<string, unknown> => path.reduce((v, k) => (v as Record<string, unknown>)[k], o) as Record<string, unknown>;
    const leaves = (v: unknown, path: string[] = []): string[][] =>
      typeof v === 'object' && v !== null ? Object.entries(v).flatMap(([k, x]) => leaves(x, [...path, k])) : [path];
    const others = (v: unknown): unknown[] => {
      if (typeof v === 'number') return [v + 1, v - 1];
      if (typeof v === 'boolean') return [!v];
      if (v === null) return ['x', 1];
      const text = v as string;
      return [text.slice(0, -1) + (text.endsWith('0') ? '1' : '0')];
    };
    const through = new Set<string>();
    let tried = 0;
    for (const path of leaves(made.receipt)) {
      const key = path.at(-1)!;
      for (const other of others(at(made.receipt, path.slice(0, -1))[key])) {
        tried++;
        const receipt = edited(made.receipt, (j) => { at(j, path.slice(0, -1))[key] = other; });
        const host = sceneHost(sceneViewer(made.cloud));
        if ('state' in bind(receipt, host)) continue;
        const { record } = await new RecipeRunner(host).run(planScene(host, receipt, [AREA_STEP]), quiet);
        if (!record.stop) through.add(path.join('.'));
      }
    }
    expect(tried).toBeGreaterThan(100);
    expect([...through].sort()).toEqual(['area.imported.fileVertices', 'area.imported.geometrySha256', 'area.name', 'software', 'source.name', 'source.sha256Note']);
  });

  it('stops when the whole file is another one, or cannot be hashed, before any point is read', async () => {
    const swapped = await attempt(whole, edited(whole.receipt, (j) => { j.source!.sha256 = 'd'.repeat(64); }));
    expect(swapped.record).toMatchObject({ stop: { state: 'refused', code: 'source.mismatch' }, checks: [] });
    const unread = await attempt(whole, whole.receipt, { hashFile: async () => null });
    expect(unread.record.stop).toMatchObject({ state: 'failed', code: 'source.unverified' });
    expect(swapped.viewer.decoded + unread.viewer.decoded).toBe(0);
  });

  it('stops when the file changed since it was opened', async () => {
    const cloud = await openScene(scene.bytes);
    cloud.source.rereadDigest = async () => 'olvsrc1-copc:changed';
    const { record, viewer } = await attempt({ ...scene, cloud }, scene.receipt);
    expect(record.stop).toMatchObject({ state: 'refused', code: 'source.changed' });
    expect({ scope: record.identityScope, decoded: viewer.decoded }).toEqual({ scope: 'not-established', decoded: 0 });
  });

  it('stops when a part of the scan cannot be read, and names it', async () => {
    const cloud = await openScene(scene.bytes);
    const own = cloud.source.readNodeChunk.bind(cloud.source);
    cloud.source.readNodeChunk = (n, s) => (n.id === '2-1-1-0' ? Promise.reject(new Error('offline')) : own(n, s));
    const { record, cause } = await attempt({ ...scene, cloud }, scene.receipt);
    expect(record.stop).toMatchObject({ state: 'failed', code: 'coverage.incomplete' });
    expect(cause).toContain('2-1-1-0');
    expect(cause).toContain('offline');
    expect(record.basis?.area?.complete).toBe(false);
    expect(states(record)).toEqual(['failed', 'not-run', 'not-run']);
  });

  it('keeps the address and name of a remote scan out of the record, and gives the reason beside it', async () => {
    const { bytes } = scene;
    let down = false;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get('range') ?? '');
      if (down) return new Response('', { status: 503 });
      if (!range) return new Response(null, { status: 200, headers: { 'content-length': String(bytes.byteLength), 'accept-ranges': 'bytes' } });
      const [from, to] = [Number(range[1]), Math.min(Number(range[2]), bytes.byteLength - 1)];
      return new Response(bytes.slice(from, to + 1), { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${bytes.byteLength}`, 'content-length': String(to - from + 1) } });
    }) as typeof fetch;
    const source = new HttpRangeSource('https://files.example.test/private/North-Pit.copc.laz?sig=abc', { fetchImpl, sleep: async () => {}, maxRetries: 0 });
    const viewer = sceneViewer(await StreamingPointCloud.open(source, 'North-Pit.copc.laz'));
    const host = sceneHost(viewer);
    const plan = planScene(host, scene.receipt, [AREA_STEP]);
    const clean = (record: AnalysisRunRecord): void => {
      const text = new TextDecoder().decode(analysisRunBytes(record));
      for (const part of ['North-Pit', 'files.example', 'private', 'https:']) expect(text).not.toContain(part);
    };
    viewer.beforeDecode = () => { down = true; };
    const during = await new RecipeRunner(host).run(plan, quiet);
    expect(during.record.stop).toMatchObject({ state: 'failed', code: 'coverage.incomplete' });
    expect(during.cause).toContain('503');
    clean(during.record);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await new RecipeRunner(host).run(plan, quiet);
    expect(first.record).toMatchObject({ stop: { state: 'failed', code: 'repeat.failed' }, methods: [] });
    expect(first.cause).toContain('503');
    clean(first.record);
  });

  it('writes a record whatever the length of the reader\'s own message', async () => {
    const viewer = sceneViewer(await openScene(scene.bytes));
    viewer.beforeDecode = () => { throw new Error('x'.repeat(2500)); };
    const host = sceneHost(viewer);
    const { record, cause } = await new RecipeRunner(host).run(planScene(host, scene.receipt, [AREA_STEP]), quiet);
    expect(cause!.length).toBeGreaterThan(2000);
    expect(readAnalysisRun(analysisRunBytes(record))).toEqual(record);
  });

  it('zeroes the terrain it does not keep', async () => {
    const grids: Float32Array[] = [];
    setTerrainCoreClientFactory(() => ({ computeCore: async (xyz: Float32Array, _n: number, p: never) => {
      const core = computeTerrainCore(xyz, p);
      grids.push(core.dtm.z as Float32Array);
      return core;
    } }) as never);
    try {
      const { runner } = await attempt(scene, scene.receipt);
      expect(grids[0]!.some((z) => z !== 0)).toBe(true);
      runner.drop();
      expect(grids[0]!.every((z) => z === 0)).toBe(true);
      await attempt(scene, edited(scene.receipt, (j) => { j.result!.heights = 'a'.repeat(64); }));
      expect(grids).toHaveLength(2);
      expect(grids[1]!.every((z) => z === 0)).toBe(true);
    } finally {
      setTerrainCoreClientFactory(null);
    }
  });
});

describe('a run that is stopped', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  const steps = [AREA_STEP, COMPARE_STEP, reviewStepOf(true)];
  const started = async () => {
    const cloud = await openScene(scene.bytes);
    const viewer = sceneViewer(cloud);
    const crs = sceneCrs();
    const host = sceneHost(viewer, { crs });
    const runner = new RecipeRunner(host);
    return { cloud, viewer, crs, host, runner, plan: planScene(host, scene.receipt, steps, checkpointCsvFor(scene, 25)) };
  };

  it.each([
    [0, ['done', 'cancelled', 'not-run']],
    [1, ['done', 'done', 'cancelled']],
    [2, ['done', 'done', 'cancelled']],
  ])('by Cancel after step %i goes no further and keeps nothing', async (n, expected) => {
    const { runner, plan } = await started();
    let ended = 0;
    const { record, held } = await runner.run(plan, { line: () => {}, step: (_op, state) => { if (state !== 'cancelled' && ended++ === n) runner.cancel(); } });
    expect(record.stop).toMatchObject({ state: 'cancelled', code: 'run.cancelled' });
    expect({ states: states(record), held, comparison: record.comparison }).toEqual({ states: expected, held: null, comparison: null });
    expect(readAnalysisRun(analysisRunBytes(record))).toEqual(record);
    expect(await runner.accept()).toMatchObject({ code: 'run.not-held' });
  });

  it('by Cancel during the read and during the file hash answers at once', async () => {
    const { runner, viewer, plan } = await started();
    viewer.beforeDecode = () => { runner.cancel(); };
    expect((await runner.run(plan, quiet)).record).toMatchObject({ stop: { state: 'cancelled' }, checks: [] });

    const host = sceneHost(sceneViewer(whole.cloud), { hashFile: () => new Promise(() => {}) });
    const hashing = new RecipeRunner(host);
    const pending = hashing.run(planScene(host, whole.receipt, [AREA_STEP]), { line: (t) => { if (t.includes('SHA-256')) setTimeout(() => hashing.cancel(), 0); } });
    expect((await pending).record.stop).toMatchObject({ state: 'cancelled' });
  });

  it.each([
    ['another scan replaces it', (s: Awaited<ReturnType<typeof started>>) => { s.viewer.streamingCloud = scene.cloud; }],
    ['it is closed', (s: Awaited<ReturnType<typeof started>>) => { s.viewer.streamingCloud = null; }],
    ['a scan is opened beside it', (s: Awaited<ReturnType<typeof started>>) => { s.viewer.beside.push('b'); }],
    ['its coordinate system changes', (s: Awaited<ReturnType<typeof started>>) => { s.crs.set({ epsg: 32614 }); }],
  ])('is dropped as out of date when %s, during the read and once held', async (_what, change) => {
    const during = await started();
    during.viewer.beforeDecode = () => { change(during); };
    expect((await during.runner.run(during.plan, quiet)).record.stop).toMatchObject({ state: 'stale', code: 'source.changed' });

    const land = vi.fn();
    const held = await started();
    Object.assign(held.host, { land });
    expect((await held.runner.run(held.plan, quiet)).held).not.toBeNull();
    change(held);
    expect(await held.runner.accept()).toMatchObject({ state: 'stale', code: 'source.changed' });
    expect(await held.runner.accept()).toMatchObject({ code: 'run.not-held' });
    expect(land).not.toHaveBeenCalled();
  });

  it('gives way to a newer run of the same runner', async () => {
    const { runner, plan } = await started();
    const first = runner.run(plan, quiet);
    const second = runner.run(plan, quiet);
    expect((await first).record.stop).toMatchObject({ state: 'cancelled' });
    expect((await second).record.stop).toBeNull();
  });
});

describe('using the repeated terrain', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  const heldRun = async (landing?: (panel: ReturnType<typeof terrainPanel>) => RecipeHost['land']) => {
    const cloud = await openScene(scene.bytes);
    const crs = sceneCrs();
    const p = terrainPanel(cloud, crs);
    const host = sceneHost(sceneViewer(cloud), { crs, land: landing ? landing(p) : p.land });
    const runner = new RecipeRunner(host);
    const end = await runner.run(planScene(host, scene.receipt, [AREA_STEP]), quiet);
    return { ...p, runner, end };
  };

  it('leaves the panel alone until it is accepted, then puts the receipt\'s own result there', async () => {
    const { panel, runner } = await heldRun();
    expect(panel.result).toBeNull();
    expect(await runner.accept()).toBeNull();
    const { dtm } = panel.result!;
    expect(areaResultDigests(dtm)).toMatchObject({ supportMask: scene.receipt.result.supportMask, heights: scene.receipt.result.heights });
    // The receipt of the terrain on the panel states the same run.
    const run = areaRunOf(dtm)!;
    const again = buildAreaReceipt({ run, dtm, software: scene.receipt.software, sourceSha256: null, sourceSha256Note: scene.receipt.source.sha256Note });
    expect(new TextDecoder().decode(areaReceiptBytes(again))).toBe(new TextDecoder().decode(areaReceiptBytes(scene.receipt)));
    // Dropping the run leaves the accepted terrain and its inputs whole.
    runner.drop();
    expect((run.params.classification as Uint8Array).some((c) => c !== 0)).toBe(true);
    expect(areaResultDigests(dtm).heights).toBe(scene.receipt.result.heights);
  });

  it('stays held after a cancelled accept, and can be accepted again', async () => {
    let tries = 0;
    const { panel, runner } = await heldRun((p) => async (make, signal) => {
      if (tries++ > 0) return p.land(make, signal);
      return new Promise((resolve) => { signal.addEventListener('abort', () => resolve(null)); });
    });
    const first = runner.accept();
    runner.cancel();
    expect(await first).toMatchObject({ state: 'cancelled' });
    expect(panel.result).toBeNull();
    expect(await runner.accept()).toBeNull();
    expect(panel.result).not.toBeNull();
  });

  it('says so when nothing landed, or when what landed is another terrain', async () => {
    const none = await heldRun(() => async () => null);
    expect(await none.runner.accept()).toMatchObject({ state: 'failed', code: 'terrain.not-shown' });
    const other = await heldRun(() => async () => ({ ...scene.dtm, z: scene.dtm.z.map((z) => z + 1) }) as never);
    expect(await other.runner.accept()).toMatchObject({ state: 'failed', code: 'artifact.mismatch' });
  });
});
