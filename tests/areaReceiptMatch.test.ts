/**
 * What a match of an area receipt covers: every figure of a receipt, changed
 * alone, is refused, reported as different or listed as not checked, on each
 * way a receipt is repeated. An unchanged receipt matches.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkReceiptText } from '../src/app/areaReceiptCheck';
import { areaExtent, reproduceAreaReceipt } from '../src/app/areaReceiptReplay';
import { replayInputsOffer } from '../src/app/replayInputsOffer';
import { replayPackagedTerrain } from '../src/app/packageReplay';
import { bindReceipt, RecipeRunner } from '../src/app/analysisRecipeRunner';
import * as lazy from '../src/lazyChunks';
import { computeTerrainCore, type TerrainCoreParams } from '../src/terrain/contour/analyseContours';
import { areaReceiptBytes, buildAreaReceipt, parseAreaReceipt, type AreaReceipt } from '../src/terrain/export/areaReceipt';
import { receiptContradiction } from '../src/terrain/export/areaReceiptPlan';
import { gridSpan } from '../src/terrain/ground/areaReport';
import { recordAreaRun } from '../src/terrain/export/areaRunFacts';
import { REPLAY_PATHS } from '../src/review/replayEntry';
import { sha256Hex } from '../src/terrain/export/sha256';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { AREA_STEP, makeScene, planScene, sceneCrs, sceneHost, sceneViewer, type Scene } from './helpers/repeatScene';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';

type Path = readonly (string | number)[];
type Node = Record<string | number, unknown>;

const cores = new Map<string, ReturnType<typeof computeTerrainCore>>();
/** The terrain core, run once per distinct input. Each caller gets its own copy: a finished repeat clears its terrain. */
function compute(xyz: Float32Array, params: TerrainCoreParams): ReturnType<typeof computeTerrainCore> {
  const bytes = (v: ArrayBufferView): string => sha256Hex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  const key = bytes(xyz) + JSON.stringify(params, (_k, v: unknown) => (ArrayBuffer.isView(v) ? bytes(v) : v));
  const got = cores.get(key) ?? computeTerrainCore(xyz, params);
  cores.set(key, got);
  return structuredClone(got);
}
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(lazy, 'loadComputeTerrainCoreAsync').mockResolvedValue({
    computeTerrainCoreApart: async (xyz: Float32Array, params: TerrainCoreParams) => compute(xyz, params),
  } as never);
});
afterEach(() => { vi.restoreAllMocks(); });

const jsonOf = (r: AreaReceipt): string => new TextDecoder().decode(areaReceiptBytes(r));
const at = (root: unknown, path: Path): unknown => path.reduce<unknown>((n, k) => (n as Node)[k], root);
function withField(r: AreaReceipt, path: Path, value: unknown): AreaReceipt {
  const copy = JSON.parse(jsonOf(r)) as AreaReceipt;
  (at(copy, path.slice(0, -1)) as Node)[path.at(-1)!] = value;
  return copy;
}

/** Every number, flag and SHA-256 a receipt states. */
function figures(v: unknown, path: Path = []): Path[] {
  if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))) return [path];
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => figures(x, [...path, Array.isArray(v) ? Number(k) : k]));
}
function changed(v: unknown): unknown {
  if (typeof v === 'boolean') return !v;
  return typeof v === 'number' ? v + 1 : 'f'.repeat(64);
}

interface Said { readonly refused: boolean; readonly same: boolean; readonly notChecked: string }

async function byCheck(scene: Scene, r: AreaReceipt): Promise<Said> {
  const out = await checkReceiptText(jsonOf(r), sceneViewer(scene.cloud) as never, new AbortController().signal);
  if (out.kind === 'done') return { refused: false, same: out.same, notChecked: out.notChecked.join('\n') };
  if (out.kind !== 'refused') throw new Error(out.kind);
  return { refused: true, same: false, notChecked: '' };
}
async function byPackage(scene: Scene, r: AreaReceipt): Promise<Said> {
  const dtm = { ...scene.dtm };
  recordAreaRun(dtm, scene.run, async () => scene.read);
  const { files, entry } = await replayInputsOffer({ dtm, execution: scene.execution }, { id: 'L1', headFingerprint: scene.cloud.source.sourceDigest, sha256: null, sha256Note: null } as never, 'test')!.inputs();
  const out = await replayPackagedTerrain({
    manifest: { replay: entry, sources: [] }, signal: new AbortController().signal, compute: async (xyz, params) => compute(xyz, params),
    read: async (path) => (path === REPLAY_PATHS.receipt ? new TextEncoder().encode(jsonOf(r)) : files.find((f) => f.path === path)!.bytes),
  });
  if (out.kind === 'done') return { refused: false, same: out.same, notChecked: out.notChecked.join('\n') };
  if (out.kind !== 'stopped') throw new Error(out.kind);
  return { refused: true, same: false, notChecked: '' };
}
async function byRepeat(scene: Scene, r: AreaReceipt, crs = sceneCrs()): Promise<Said> {
  const host = sceneHost(sceneViewer(scene.cloud), { crs });
  if ('state' in bindReceipt(areaReceiptBytes(r), host)) return { refused: true, same: false, notChecked: '' };
  const { record } = await new RecipeRunner(host).run(planScene(host, r, [AREA_STEP]), { line: () => {} });
  return { refused: record.stop?.state === 'refused', same: record.stop === null, notChecked: record.warnings.filter((w) => w.startsWith('Not checked')).join('\n') };
}

/** The figures whose change a repeat may leave out of its comparison, and the words that then name them. */
const NAMED: ReadonlyArray<readonly [figure: RegExp, words: RegExp]> = [
  [/^settings\.isGeographic$/, /use of degrees/],
  [/^settings\.samplePointScale$/, /density scale/],
  [/^settings\.residentOnly$/, /choice of points/],
  [/^area\.ring\./, /outline/],
  [/^frame\.renderOrigin\.2$/, /height origin/],
  [/^source\.sha256$/, /SHA-256 of the whole scan file/],
  [/^source\.pointCount$/, /points in the scan file/],
  [/^area\.reachesPastSource$/, /area reaches past the scan/],
  [/^selection\.edgeTolerance$/, /edge tolerance/],
  [/^area\.heightRange\./, /height range/],
  [/^area\.imported\./, /boundary file/],
];

let drawn: Scene;
let clip: Scene;
let boundary: Scene;
beforeAll(async () => {
  drawn = await makeScene({ wholeFile: true });
  clip = await makeScene({ clip: [2, 100] });
  boundary = await makeScene({ boundary: true });
}, TERRAIN_RUN_TIMEOUT_MS);

const WAYS = [['the receipt check', byCheck], ['the package replay', byPackage], ['the repeat analysis', byRepeat]] as const;

describe.each(WAYS)('one changed figure of a receipt, on %s', { timeout: TERRAIN_RUN_TIMEOUT_MS }, (_way, run) => {
  it.each([['drawn', () => drawn], ['clip box', () => clip], ['boundary file', () => boundary]] as const)('never gives an unqualified match for a %s area', async (_kind, scene) => {
    const { receipt } = scene();
    const plain = await run(scene(), receipt);
    expect(plain).toMatchObject({ refused: false, same: true });
    const paths = figures(JSON.parse(jsonOf(receipt)));
    expect(paths.length).toBeGreaterThan(40);
    const passed: string[] = [];
    for (const path of paths) {
      const name = path.join('.');
      const said = await run(scene(), withField(receipt, path, changed(at(receipt, path))));
      if (said.refused || !said.same) continue;
      const words = NAMED.find(([figure]) => figure.test(name))?.[1];
      if (!words?.test(said.notChecked)) passed.push(name);
    }
    expect(passed).toEqual([]);
  });
});

describe('the reproduced cases', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  const again = (r: AreaReceipt) => reproduceAreaReceipt(r, { source: drawn.cloud.source, decoder: rawChunkDecoder, hierarchy: drawn.cloud.octree, compute });
  const differ = async (r: AreaReceipt): Promise<string[]> => (await again(r)).checks.filter((c) => !c.same).map((c) => c.name);

  it('names a moved grid origin, another ground count and another measured count', async () => {
    const { grid, counts, result } = drawn.receipt;
    expect(await differ(withField(drawn.receipt, ['grid', 'origin', 0], grid.origin[0] + 100))).toEqual(['grid origin']);
    expect(await differ(withField(drawn.receipt, ['counts', 'groundEligible'], counts.groundEligible + 1))).toEqual(['points offered to the ground filter']);
    expect(await differ(withField(drawn.receipt, ['result', 'measuredCells'], result.measuredCells + 1))).toEqual(['measured cells']);
    expect(await differ(withField(drawn.receipt, ['selection', 'order'], 'random'))).toEqual(['rules']);
    expect(await differ(drawn.receipt)).toEqual([]);
  });

  it('names only the rules that differ, with both values, and gives every rule on a match', async () => {
    const rules = async (r: AreaReceipt) => (await again(r)).checks.find((c) => c.name === 'rules')!;
    const { order } = drawn.receipt.selection;
    expect(await rules(withField(drawn.receipt, ['selection', 'order'], 'random'))).toEqual({ name: 'rules', stated: 'order random', repeated: `order ${order}`, same: false });
    const two = withField(withField(drawn.receipt, ['selection', 'edge'], null), ['result', 'heightTolerance'], 0.5);
    expect(await rules(two)).toMatchObject({ stated: 'edge not stated; height tolerance 0.5', repeated: 'edge included; height tolerance 0.001', same: false });
    const plain = await rules(drawn.receipt);
    expect(plain).toMatchObject({ same: true, repeated: plain.stated });
    expect(plain.stated).toMatch(/^coordinates source; edge included; .*height tolerance 0\.001$/);
  });

  it('lists what it does not compare, and says when the receipt states no file hash', async () => {
    const stated = await byCheck(drawn, drawn.receipt);
    expect(stated.notChecked.split('\n')).toEqual([
      'SHA-256 of the whole scan file',
      'coordinate system and units against those of the scan',
      'settings the repeat took from the receipt (density scale, choice of points, use of degrees)',
      'names of the area, the scan file and the software',
    ]);
    expect((await byCheck(clip, clip.receipt)).notChecked).toContain('SHA-256 of the whole scan file (the receipt states none)');
    expect((await byCheck(clip, clip.receipt)).notChecked).toContain('height range');
    expect((await byCheck(boundary, boundary.receipt)).notChecked).toContain('boundary file');
    expect((await byPackage(drawn, drawn.receipt)).notChecked).toContain('points selected');
  });

  it('lists a field this version does not know as not checked', async () => {
    for (const [path, name] of [[['rmse'], 'rmse'], [['result', 'rmse'], 'result.rmse'], [['area', 'epoch'], 'area.epoch']] as const) {
      const r = withField(drawn.receipt, path, 0.01);
      const said = await byCheck(drawn, r);
      expect(said).toMatchObject({ refused: false, same: true });
      expect(said.notChecked.split('\n')).toContain(`fields this version does not know (${name})`);
      expect(await byRepeat(drawn, r)).toMatchObject({ refused: true });
    }
  });

  it.each([
    ['a UTM position in metres', undefined, undefined, [512_345.678, 5_412_987.654, 0]],
    ['a State Plane position on a foot grid', 0.3048, 2231, [3_137_042.133, 1_694_310.407, 0]],
    ['a position in US survey feet', 1200 / 3937, 2225, [6_051_233.917, 13_123_359.58, 0]],
  ] as const)('gives no false difference at %s', async (_what, unit, epsg, offset) => {
    const crs = () => (unit ? sceneCrs({ kind: 'projected', name: 'Grid', epsg, linearUnitToMetres: unit, linearUnitKnown: true, linearUnit: 'foot' }) : sceneCrs());
    const scene = await makeScene({ offset, appGrid: true, crs: crs() });
    expect(scene.receipt.grid.origin[0]).toBeGreaterThan(500_000);
    if (unit) expect(scene.receipt.grid.cellSize).toBe(0.25 / unit);
    expect(await byCheck(scene, scene.receipt)).toMatchObject({ refused: false, same: true });
    expect(await byPackage(scene, scene.receipt)).toMatchObject({ refused: false, same: true });
    expect(await byRepeat(scene, scene.receipt, crs())).toMatchObject({ refused: false, same: true });
    // A thousandth of a unit is a difference.
    const { origin } = scene.receipt.grid;
    expect(await byCheck(scene, withField(scene.receipt, ['grid', 'origin', 0], origin[0] + 0.001))).toMatchObject({ same: false });
  });
});

describe('a receipt that contradicts itself', () => {
  /** The drawn receipt with the grid its settings give at this edge tolerance and spacing. */
  function gridded(edgeTolerance: number, cellSize: number): AreaReceipt {
    const { area, frame, settings, margin, selection } = drawn.receipt;
    const [ox, oy] = frame.renderOrigin;
    const e = areaExtent(area.ring, frame.renderOrigin, edgeTolerance);
    return {
      ...drawn.receipt, selection: { ...selection, edgeTolerance }, settings: { ...settings, cellSizeM: cellSize, gridExtent: e }, margin: { ...margin, distance: margin.cells * cellSize },
      grid: { ...drawn.receipt.grid, origin: [e.minH1 + ox, e.minH2 + oy], cellSize, cols: gridSpan(e.maxH1 - e.minH1, cellSize), rows: gridSpan(e.maxH2 - e.minH2, cellSize) },
    };
  }

  it('accepts a grid from a file whose coordinate step is wider than a cell', () => {
    expect(receiptContradiction(gridded(0.0005, 0.25))).toBeNull();
    expect(receiptContradiction(gridded(0.5, 0.25))).toBeNull();
  });

  it('refuses a grid that lies off its outline', () => {
    const r = gridded(0.0005, 0.25);
    const far = r.area.ring.map(([x, y]) => [x + 1, y] as const);
    const bounds = [r.area.bounds[0] + 1, r.area.bounds[1], r.area.bounds[2] + 1, r.area.bounds[3]] as const;
    expect(receiptContradiction({ ...r, area: { ...r.area, ring: far, bounds } })).toMatch(/does not lie on its outline/);
  });

  it('refuses more points inside and in the margin than a whole read of the file gives, and takes a partial read of a file with a wrong total', () => {
    const r = drawn.receipt;
    const held = r.counts.selected + r.counts.marginPoints;
    expect(receiptContradiction({ ...r, source: { ...r.source, pointCount: held } })).toBeNull();
    const short = { ...r, source: { ...r.source, pointCount: held - 1 } };
    expect(receiptContradiction(short)).toMatch(/its points inside and in the margin are more than its scan file holds/);
    const partial = { ...short, read: { ...short.read, status: 'partial' as const }, settings: { ...short.settings, sampled: true } };
    expect(receiptContradiction(partial)).toBeNull();
  });

  it('refuses points that come of no node, and takes a read that found none', () => {
    const r = drawn.receipt;
    expect(receiptContradiction({ ...r, read: { ...r.read, nodesRequired: 0, nodesRead: 0 } })).toMatch(/it counts points and no node read/);
    expect(receiptContradiction({ ...r, read: { ...r.read, nodesRead: r.read.nodesRequired + 1 } })).toMatch(/it reads more nodes than it needs/);
    const none = { selected: 0, withheldExcluded: 0, sentToEstimator: 0, marginPoints: 0, groundEligible: 0, acceptedGround: 0 };
    const empty = { ...r, read: { ...r.read, nodesRequired: 0, nodesRead: 0 }, counts: none, settings: { ...r.settings, withheldExcludedCount: 0 } };
    expect(receiptContradiction(empty)).toBeNull();
  });
});

describe('reading a receipt', () => {
  const parse = (r: unknown) => () => parseAreaReceipt(JSON.stringify(r));
  const set = (path: Path, value: unknown) => parse(withField(drawn.receipt, path, value));

  it('refuses a receipt without one of the blocks every version 1 receipt holds', () => {
    for (const block of ['area', 'frame', 'units', 'grid', 'margin', 'selection', 'source', 'read', 'counts', 'settings', 'inputs', 'result']) {
      const { [block]: _left, ...rest } = JSON.parse(jsonOf(drawn.receipt)) as Record<string, unknown>;
      expect(parse(rest), block).toThrow(new RegExp(`missing fields a repeat needs: ${block}`));
      expect(parse({ ...rest, [block]: null }), block).toThrow(/missing fields/);
    }
  });

  it('refuses counts that are not whole numbers of zero or more', () => {
    for (const path of [
      ['counts', 'selected'], ['counts', 'withheldExcluded'], ['counts', 'sentToEstimator'], ['counts', 'marginPoints'], ['counts', 'groundEligible'], ['counts', 'acceptedGround'],
      ['read', 'nodesRequired'], ['read', 'nodesRead'], ['source', 'pointCount'], ['result', 'measuredCells'], ['result', 'filledCells'], ['margin', 'cells'],
    ]) {
      for (const bad of [-1, 1.5, null, '3']) expect(set(path, bad), `${path.join('.')} ${String(bad)}`).toThrow(/^This area receipt/);
    }
    // JSON text can hold a number past the double range.
    expect(() => parseAreaReceipt(jsonOf(drawn.receipt).replace(/"groundEligible": \d+/, '"groundEligible": 1e999'))).toThrow(/groundEligible/);
  });

  it('refuses an extent, bounds or height range that runs downwards', () => {
    const { minH1, minH2, maxH1, maxH2 } = drawn.receipt.settings.gridExtent!;
    expect(set(['settings', 'gridExtent'], { minH1: maxH1, maxH1: minH1, minH2: maxH2, maxH2: minH2 })).toThrow(/extent/);
    expect(set(['settings', 'gridExtent'], { minH1: maxH1, maxH1: minH1, minH2, maxH2 })).toThrow(/extent/);
    const [x0, y0, x1, y1] = drawn.receipt.area.bounds;
    expect(set(['area', 'bounds'], [x1, y0, x0, y1])).toThrow(/area\.bounds/);
    expect(set(['area', 'heightRange'], [100, 2])).toThrow(/area\.heightRange/);
    expect(set(['area', 'heightRange'], [2, 2])).not.toThrow();
  });

  it('refuses an outline with fewer than three distinct corners', () => {
    const [a, b, c] = drawn.receipt.area.ring;
    expect(set(['area', 'ring'], [a, b, a, b])).toThrow(/three distinct corners/);
    expect(set(['area', 'ring'], [a, b])).toThrow(/three distinct corners/);
    expect(set(['area', 'ring'], [a, b, c])).not.toThrow();
  });

  it('reads the receipts version 0.7.2 wrote: no boundary file, no height range, no fingerprint, no file hash', () => {
    const old = buildAreaReceipt({ run: drawn.run, dtm: drawn.dtm, software: 'OpenLiDARViewer 0.7.2', sourceSha256: null, sourceSha256Note: 'not computed' });
    expect(old.area).not.toHaveProperty('imported');
    expect(old.area).not.toHaveProperty('heightRange');
    expect(parse(old)).not.toThrow();
    expect(parse(withField(old, ['source', 'headFingerprint'], null))).not.toThrow();
  });
});
