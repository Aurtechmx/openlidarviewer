/**
 * packageReplay.test.ts: an area terrain computed again from a review package
 * alone, and what stops or fails it.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { replayPackagedTerrain, type PackagedReplay, type PackagedReplayInput } from '../src/app/packageReplay';
import { replayInputsOffer } from '../src/app/replayInputsOffer';
import type { ReplayInputs } from '../src/review/assemblePackage';
import { buildReviewPackage, formatOneCopy, type ReviewPackageInput } from '../src/review/buildPackage';
import { openReviewPackage, ReviewPackageError } from '../src/review/openPackage';
import { packageContentLines } from '../src/review/packageContents';
import { REPLAY_MAX_ROWS, REPLAY_PATHS } from '../src/review/replayEntry';
import { MAX_AREA_ESTIMATOR_POINTS } from '../src/io/copc/copcAreaReader';
import { recordAreaRun, type AreaPoints, type AreaRunFacts } from '../src/terrain/export/areaRunFacts';
import type { AreaReceipt } from '../src/terrain/export/areaReceipt';
import { sha256Hex } from '../src/terrain/export/sha256';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import { areaInputDigests, differenceLine } from '../src/app/areaReceiptReplay';
import { setTerrainCoreClientFactory } from '../src/terrain/worker/computeTerrainCoreAsync';
import { makeScene, type Scene } from './helpers/repeatScene';

let scene: Scene;
let inputs: ReplayInputs;
const source = (over: object = {}) => ({ id: 'L1', headFingerprint: scene.cloud.source.sourceDigest, sha256: null, sha256Note: 'not computed', ...over });
/** The scene's terrain as a result on screen, with a run changed by `run`. */
function result(run: Partial<AreaRunFacts> = {}, reread: null | (() => Promise<AreaPoints>) = async () => scene.read) {
  const dtm = { ...scene.dtm };
  recordAreaRun(dtm, { ...scene.run, ...run }, reread ?? undefined);
  return { dtm, execution: scene.execution };
}
const offer = (r = result(), s: object | null = source()) => replayInputsOffer(r, s as never, 'OpenLiDARViewer test')!;

beforeAll(async () => {
  scene = await makeScene();
  inputs = await offer().inputs();
}, 120_000);

/** `listed` adds what the package's own list states of the scan: its point count, or the identity of a stream. */
const packageInput = (replay: ReplayInputs | null = inputs, sha256: string | null = null, listed: object = {}): ReviewPackageInput => ({
  title: 'Stockpile', createdAt: '2026-12-24T10:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' }, project: {},
  files: replay ? replay.files : [], scans: [], sources: [{ id: 'L1', name: 's.copc.laz', sha256, ...(sha256 ? {} : { sha256Note: 'not computed' }), ...listed }], views: [], findings: [],
  ...(replay ? { replay: replay.entry } : {}),
});

type Edit = { readonly [K in keyof typeof REPLAY_PATHS]?: (bytes: Uint8Array) => Uint8Array };
/** The inputs with files changed before their digests are taken: a package made wrong, not one damaged later. */
const edited = (edit: Edit, entry: object = {}): ReplayInputs => ({
  entry: { ...inputs.entry, ...entry },
  files: inputs.files.map((f) => {
    const key = (Object.keys(REPLAY_PATHS) as Array<keyof typeof REPLAY_PATHS>).find((k) => REPLAY_PATHS[k] === f.path)!;
    return { ...f, bytes: edit[key]?.(f.bytes.slice()) ?? f.bytes };
  }),
});
const editReceipt = (change: (r: Record<string, any>) => void): Edit => ({
  receipt: (b) => {
    const r = JSON.parse(new TextDecoder().decode(b)) as AreaReceipt;
    change(r as unknown as Record<string, any>);
    return new TextEncoder().encode(JSON.stringify(r));
  },
});

/** Build the package, open its bytes and compute the terrain from them. */
async function replayed(input: ReviewPackageInput, over: Partial<PackagedReplayInput> = {}): Promise<PackagedReplay> {
  const pkg = await openReviewPackage((await buildReviewPackage(input)).blob);
  return replayPackagedTerrain({
    manifest: pkg.manifest, signal: new AbortController().signal,
    read: async (path) => { const r = await pkg.readArtifact(path); return r.ok ? r.bytes : null; },
    ...over,
  });
}
/** A compute that must not be reached. */
const never = async (): Promise<never> => { throw new Error('the terrain was computed'); };
const why = (r: PackagedReplay): string => (r.kind === 'stopped' ? r.message : r.kind);

describe('a terrain computed from its package', { timeout: 120_000 }, () => {
  it('has the support and heights of the receipt, from the package alone', async () => {
    const r = await replayed(packageInput());
    expect(r.kind === 'done' && r.checks.filter((c) => !c.same)).toEqual([]);
    expect(r).toMatchObject({ kind: 'done', same: true });
    expect(r.kind === 'done' && r.checks.map((c) => c.name)).toEqual(expect.arrayContaining(['point positions', 'methods', 'rules', 'grid origin', 'grid extent', 'support mask', 'terrain heights']));
  });

  it('is written as format 2, and the inputs are named in the contents and left out of the format 1 copy', async () => {
    const { manifest } = await buildReviewPackage(packageInput());
    expect(manifest.version).toBe(2);
    expect(packageContentLines(manifest).join('\n')).toContain(`coordinates and classes of ${inputs.entry.rows.toLocaleString('en-US')} points of s.copc.laz`);
    const copy = formatOneCopy(packageInput());
    expect(copy.omitted).toEqual(['Terrain replay inputs (s.copc.laz)']);
    const one = await buildReviewPackage(copy.input);
    expect(one.manifest).toMatchObject({ version: 1, artifacts: [] });
    expect((await buildReviewPackage(packageInput(null))).manifest.version).toBe(1);
  });

  it.each([
    ['two swapped points', { xyz: (b: Uint8Array) => { const first = b.slice(0, 12); b.copyWithin(0, 12, 24); b.set(first, 12); return b; } }, /Different: point positions\./],
    ['positions in the other byte order', { xyz: (b: Uint8Array) => { for (let i = 0; i < b.length; i += 4) b.subarray(i, i + 4).reverse(); return b; } }, /not a finite number|Different: point positions/],
    ['one flipped inside flag', { inside: (b: Uint8Array) => { b[0] = 1 - b[0]!; return b; } }, /Different: points sent to the estimator, margin points, (points offered to the ground filter, )?inside flags/],
    ['an inside flag of 2', { inside: (b: Uint8Array) => { b[0] = 2; return b; } }, /neither 0 nor 1/],
    ['one other class', { classes: (b: Uint8Array) => { b[0] = 9; return b; } }, /Different: point classes/],
  ])('is not computed from %s', async (_what, edit, message) => {
    expect(why(await replayed(packageInput(edited(edit)), { compute: never }))).toMatch(message);
  });

  it('names the result that differs when the receipt states another', async () => {
    const r = await replayed(packageInput(edited(editReceipt((x) => { x.result.heights = 'f'.repeat(64); }))));
    expect(r).toMatchObject({ kind: 'done', same: false });
    expect(r.kind === 'done' && r.checks.filter((c) => !c.same).map((c) => c.name)).toEqual(['terrain heights']);
  });

  it('names the methods when the package states others than those that run', async () => {
    const r = await replayed(packageInput(edited({}, { algorithm: [methodTag(methodRef('olv.ground.asprs-class2'))] })));
    expect(r).toMatchObject({ kind: 'done', same: false });
    expect(r.kind === 'done' && r.checks.filter((c) => !c.same).map((c) => c.name)).toEqual(['methods']);
    // The methods are stated by the package's entry, not by its receipt.
    expect(r.kind === 'done' && r.checks.filter((c) => !c.same).map(differenceLine)).toEqual([expect.stringMatching(/^methods: \S+ stated, \S+, \S+ here$/)]);
  });

  it.each([
    ['a receipt that contradicts itself', editReceipt((x) => { x.counts.selected += 1; }), /point counts do not add up/],
    ['a receipt with a partial read', editReceipt((x) => { x.read.status = 'partial'; }), /parts of the scan missing/],
    ['a margin no replay can hold', editReceipt((x) => { x.margin.cells = 3000; x.margin.distance = 6000; }), /needs about .* MiB of memory/],
    ['a file that is not a receipt', { receipt: () => new TextEncoder().encode('{}') }, /not an area receipt/],
  ] as Array<[string, Edit, RegExp]>)('is not computed from %s', async (_what, edit, message) => {
    expect(why(await replayed(packageInput(edited(edit)), { compute: never }))).toMatch(message);
  });

  it('is not computed by a method version this build does not have', async () => {
    const later = methodTag({ ...methodRef('olv.ground.smrf'), version: 999 });
    const r = await replayed(packageInput(edited({}, { algorithm: [later] })), { compute: never });
    expect(why(r)).toBe(`This version of OLV does not have ${later}, which the package names.`);
  });

  it('is not computed when the receipt names another file than the package lists', async () => {
    const own = edited(editReceipt((x) => { x.source.sha256 = 'a'.repeat(64); x.source.sha256Note = null; }));
    expect(why(await replayed(packageInput(own, 'b'.repeat(64)), { compute: never }))).toMatch(/another scan file/);
    expect((await replayed(packageInput(own, 'a'.repeat(64)))).kind).toBe('done');
  });

  /** What the package's list states of a scan opened from an address. */
  const stream = (headFingerprint: string | null = scene.cloud.source.sourceDigest) => ({ remote: { address: 'https://example.com/s.copc.laz', headFingerprint } });

  it('matches when the package lists the fingerprint and point count the receipt states', async () => {
    expect(scene.receipt.source.headFingerprint).toMatch(/\S/);
    const listed = { ...stream(), pointCount: scene.receipt.source.pointCount };
    expect(await replayed(packageInput(inputs, null, listed))).toMatchObject({ kind: 'done', same: true });
  });

  it.each([
    ['another point count for the scan than the package lists', {}, { pointCount: 1 }, /^The receipt and the package state different point counts for the scan file: [\d,]+ and 1\.$/],
    ['another fingerprint of the scan than the package lists', {}, stream('f'.repeat(64)), /^The receipt names another scan file than the package does: their fingerprints differ\.$/],
    ['more points inside and in the margin than the scan file holds', editReceipt((x) => { x.source.pointCount = x.counts.selected; }), {}, /its points inside and in the margin are more than its scan file holds/],
    ['points and no node read', editReceipt((x) => { x.read.nodesRead = x.read.nodesRequired = 0; }), {}, /it counts points and no node read/],
    ['a height range its points lie outside', editReceipt((x) => { x.area.heightRange = [100_000, 100_001]; }), {}, /^The included points are not those of the receipt: point 1 lies outside its height range\.$/],
  ] as Array<[string, Edit, object, RegExp]>)('is not computed when the receipt states %s', async (_what, edit, listed, message) => {
    expect(why(await replayed(packageInput(edited(edit), null, listed), { compute: never }))).toMatch(message);
  });

  it('leaves a fingerprint or point count that one side does not state uncompared', async () => {
    const bare = edited(editReceipt((x) => { x.source.headFingerprint = null; }));
    expect(await replayed(packageInput(bare, null, stream('f'.repeat(64))))).toMatchObject({ kind: 'done', same: true });
    const r = await replayed(packageInput());
    expect(r).toMatchObject({ kind: 'done', same: true });
    expect(r.kind === 'done' && r.notChecked.join(' ')).toMatch(/facts of the scan \(fingerprint, .*points in the scan file/);
  });

  it('takes a receipt with a height range when every included point lies in it, and stops at the first that does not', async () => {
    const clipped = await makeScene({ clip: [20.5, 26] });
    const dtm = { ...clipped.dtm };
    recordAreaRun(dtm, clipped.run, async () => clipped.read);
    const own = await replayInputsOffer({ dtm, execution: clipped.execution }, { id: 'L1', headFingerprint: clipped.cloud.source.sourceDigest, sha256: null, sha256Note: 'not computed' }, 'OpenLiDARViewer test')!.inputs();
    const [low, high] = clipped.receipt.area.heightRange!;
    expect(clipped.read.xyz.length).toBeGreaterThan(0);
    expect(await replayed(packageInput(own))).toMatchObject({ kind: 'done', same: true });

    // The highest included height, in source coordinates.
    let top = -Infinity;
    for (let i = 2; i < clipped.read.xyz.length; i += 3) top = Math.max(top, clipped.read.xyz[i]!);
    top += clipped.receipt.frame.renderOrigin[2];
    expect(top).toBeGreaterThan(low);
    expect(top).toBeLessThanOrEqual(high);
    const narrowed: ReplayInputs = {
      entry: own.entry,
      files: own.files.map((f) => (f.path === REPLAY_PATHS.receipt
        ? { ...f, bytes: editReceipt((x) => { x.area.heightRange = [low, (low + top) / 2]; }).receipt!(f.bytes.slice()) }
        : f)),
    };
    expect(why(await replayed(packageInput(narrowed), { compute: never }))).toMatch(/lies outside its height range/);
  });

  it('is not computed from a file that changed after the package was made', async () => {
    const { blob } = await buildReviewPackage(packageInput());
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const at = new TextDecoder('latin1').decode(bytes).indexOf('"heightTolerance"');
    bytes[at + 1] = 0x48;
    const pkg = await openReviewPackage(new Blob([bytes]));
    const r = await replayPackagedTerrain({ manifest: pkg.manifest, signal: new AbortController().signal, compute: never, read: async (p) => { const x = await pkg.readArtifact(p); return x.ok ? x.bytes : null; } });
    expect(why(r)).toMatch(/area-receipt\.json" could not be read, or does not match/);
  });

  it('does not open with a missing member or a size its points do not give', async () => {
    const missing = { ...inputs, files: inputs.files.slice(0, 3) };
    await expect(buildReviewPackage(packageInput(missing))).rejects.toThrow(/not those the replay entry lists/);
    const { blob } = await buildReviewPackage(packageInput(edited({}, { rows: 899 })));
    const opened = openReviewPackage(blob);
    await expect(opened).rejects.toThrow(ReviewPackageError);
    await expect(opened).rejects.toMatchObject({ problems: expect.arrayContaining([expect.stringMatching(/xyz\.f32le" is not the size its 899 points need/)]) });
  });

  it('stops when it is cancelled, before and during the computation', async () => {
    const early = new AbortController();
    early.abort();
    expect(await replayed(packageInput(), { signal: early.signal, compute: never })).toEqual({ kind: 'cancelled' });
    const late = new AbortController();
    const compute = (_xyz: unknown, _params: unknown, signal: AbortSignal) => new Promise<never>((_ok, fail) => {
      signal.addEventListener('abort', () => fail(new Error('Terrain analysis aborted')));
      late.abort();
    });
    expect(await replayed(packageInput(), { signal: late.signal, compute })).toEqual({ kind: 'cancelled' });
  });
});

describe('a package whose terrain the worker does not finish', { timeout: 120_000 }, () => {
  /** Four points of the area, few enough for the terrain core to take them on the page's own thread. */
  const four = (): ReplayInputs => {
    const at = [...scene.read.inside.keys()].filter((i) => scene.read.inside[i] === 1).slice(0, 4);
    const points = { xyz: Float32Array.from(at.flatMap((i) => [...scene.read.xyz.subarray(i * 3, i * 3 + 3)])), classification: new Uint8Array(4), inside: new Uint8Array(4).fill(1) };
    return edited({
      ...editReceipt((x) => {
        Object.assign(x.counts, { selected: 4, withheldExcluded: 0, sentToEstimator: 4, marginPoints: 0, groundEligible: 4, acceptedGround: 0 });
        x.settings.withheldExcludedCount = 0;
        x.inputs = areaInputDigests(points);
      }),
      xyz: () => new Uint8Array(points.xyz.buffer), classes: () => points.classification, inside: () => points.inside,
    }, { rows: 4 });
  };

  it('is stopped with the reason and never computed on the page itself', async () => {
    expect((await replayed(packageInput(four()))).kind).toBe('done');
    vi.stubGlobal('Worker', class {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setTerrainCoreClientFactory(async () => ({ computeCore: async () => { throw new Error('missed its reply deadline'); } }));
    try {
      expect(why(await replayed(packageInput(four())))).toMatch(/^The terrain worker gave no result/);
    } finally {
      setTerrainCoreClientFactory(null);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});

describe('the replay inputs of the terrain on screen', () => {
  it('state their size and what they disclose, and read the points only when asked', async () => {
    let reads = 0;
    const o = offer(result({}, async () => { reads++; return scene.read; }));
    const { sentToEstimator, marginPoints } = scene.receipt.counts;
    const fmt = (v: number): string => v.toLocaleString('en-US');
    expect(o).toMatchObject({ unavailable: null, rows: sentToEstimator + marginPoints });
    expect(o.lines[0]).toContain(`${fmt(o.rows)} points: ${fmt(sentToEstimator)} inside the area and ${fmt(marginPoints)} in the margin`);
    expect(o.lines.join(' ')).toMatch(/give the location: X /);
    expect(reads).toBe(0);
    const made = await o.inputs();
    expect(reads).toBe(1);
    expect(o.bytes).toBe(made.files.reduce((n, f) => n + f.bytes.length, 0));
    expect(sha256Hex(made.files[1]!.bytes)).toBe(scene.receipt.inputs.xyz);
  });

  it('are absent for a terrain that is not of an area, and refused with a reason when they cannot be repeated', () => {
    expect(replayInputsOffer({ dtm: { ...scene.dtm }, execution: scene.execution }, source() as never, 'x')).toBeNull();
    expect(offer(result(), null).unavailable).toBe('Its scan is not open.');
    expect(offer(result(), source({ headFingerprint: 'other' })).unavailable).toBe('Its scan is not open.');
    expect(offer(result({}, null)).unavailable).toMatch(/does not record how to read its points/);
    expect(offer(result({ area: { ...scene.run.area, complete: false, problems: ['node 1 could not be read'] } })).unavailable).toMatch(/parts of the scan missing/);
    expect(offer(result({ area: { ...scene.run.area, name: ['', 'Users', 'me', 'site.geojson'].join('/') } })).unavailable).toMatch(/local path/);
  });

  it('fail when the scan gives other points', async () => {
    const o = offer(result({}, async () => { throw new Error('the source changed'); }));
    await expect(o.inputs()).rejects.toThrow('the source changed');
  });

  it('hold as many points as an area run takes', () => {
    expect(REPLAY_MAX_ROWS).toBe(MAX_AREA_ESTIMATOR_POINTS);
  });
});
