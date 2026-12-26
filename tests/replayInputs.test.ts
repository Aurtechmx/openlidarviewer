/**
 * replayInputs.test.ts: the replay entry of a review package and the point
 * files it lists, checked before anything is computed from them.
 */
import { describe, it, expect } from 'vitest';
import type { ZipDirEntry } from '../src/io/zipRead';
import { parseReviewManifest } from '../src/review/packageManifest';
import { REPLAY_MAX_ROWS, REPLAY_PATHS } from '../src/review/replayEntry';
import { decodeReplayPoints, encodeReplayXyz, replayBytes, replayMemoryBytes, REPLAY_MEMORY_LIMIT } from '../src/review/replayInputs';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import { pointsSha256 } from '../src/science/pointsSha256';
import { sha256Hex } from '../src/terrain/export/sha256';

const sha = (c: string): string => c.repeat(64);
const ROWS = 4;

function packaged() {
  const file = (path: string, bytes: number, mediaType = 'application/octet-stream') => ({ path, type: 'replay', mediaType, bytes, sha256: sha('d') });
  const m = {
    format: 'olv-review-package', version: 2, title: 'Pier', createdAt: '2026-12-24T10:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    project: {}, session: null, reports: [], sources: [{ id: 'L1', name: 'a.copc.laz', sha256: sha('a') }], views: [], findings: [],
    replay: { kind: 'area-terrain', algorithm: ['olv.ground.smrf', 'olv.dtm.idw-void-fill'].map((id) => methodTag(methodRef(id))), sourceId: 'L1', rows: ROWS, ...REPLAY_PATHS },
    artifacts: [file(REPLAY_PATHS.receipt, 900, 'application/json'), file(REPLAY_PATHS.xyz, 12 * ROWS), file(REPLAY_PATHS.classes, ROWS), file(REPLAY_PATHS.inside, ROWS)],
  };
  return m as Record<string, any>;
}
const dirOf = (m: Record<string, any>, method: (path: string) => number = () => 0): ZipDirEntry[] =>
  (m.artifacts as Array<{ path: string; bytes: number }>).map((a) => ({ name: a.path, method: method(a.path), size: a.bytes, compressedSize: a.bytes, crc: 0, offset: 0 }) as unknown as ZipDirEntry);
const problemsOf = (m: Record<string, any>, dir = dirOf(m)): string => {
  const r = parseReviewManifest(m, dir);
  return r.ok ? '' : r.problems.join(' ');
};

describe('the replay entry of a manifest', () => {
  it('is read from a format 2 package that holds no analysis record', () => {
    const m = packaged();
    const r = parseReviewManifest(m, dirOf(m));
    expect(r.ok && r.manifest.replay).toEqual(m.replay);
    expect(r.ok && r.manifest.analysisRecords).toBeUndefined();
  });

  it('opens with methods this build does not know, so the rest of the package stays readable', () => {
    const m = packaged();
    m.replay.algorithm = [methodTag({ id: 'olv.ground.other', version: 9 })];
    expect(problemsOf(m)).toBe('');
  });

  it.each([
    ['a format 1 package', (m: any) => { m.version = 1; }, /unknown type/],
    ['a field it does not have', (m: any) => { m.replay.script = 'x'; }, /replay entry/i],
    ['another kind', (m: any) => { m.replay.kind = 'other'; }, /replay entry/i],
    ['no methods', (m: any) => { m.replay.algorithm = []; }, /names no method/],
    ['a method that is not a tag', (m: any) => { m.replay.algorithm = ['https://x.test/run.js']; }, /replay entry/i],
    ['another path', (m: any) => { m.replay.xyz = 'replay/other.bin'; }, /replay entry/i],
    ['an unknown scan', (m: any) => { m.replay.sourceId = 'L9'; }, /unknown source/],
    ['no rows', (m: any) => { m.replay.rows = 0; }, /replay entry/i],
    ['more rows than a run takes', (m: any) => { m.replay.rows = REPLAY_MAX_ROWS + 1; }, /replay entry/i],
    ['a point file of another size', (m: any) => { m.artifacts[1].bytes += 4; }, /xyz\.f32le" is not the size/],
    ['a class file of another size', (m: any) => { m.artifacts[2].bytes -= 1; }, /class\.u8" is not the size/],
    ['a receipt over the limit', (m: any) => { m.artifacts[0].bytes = 17 * 1024 * 1024; }, /receipt\.json" is too large/],
    ['a missing member', (m: any) => { m.artifacts.splice(3, 1); }, /inside\.u8" is not a packaged replay file/],
    ['a file no entry lists', (m: any) => { m.artifacts.push({ ...m.artifacts[3], path: 'replay/more.bin' }); }, /more\.bin" is a replay file that no entry lists/],
    ['files with no entry', (m: any) => { delete m.replay; }, /replay file that no entry lists/],
  ])('refuses %s', (_what, change, why) => {
    const m = packaged();
    change(m);
    expect(problemsOf(m)).toMatch(why);
  });

  it('refuses a compressed member', () => {
    const m = packaged();
    expect(problemsOf(m, dirOf(m, (p) => (p === REPLAY_PATHS.xyz ? 8 : 0)))).toMatch(/must be stored uncompressed/);
  });
});

describe('the packaged points', () => {
  const xyz = Float32Array.of(1.5, -2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2);
  const files = () => ({ xyz: encodeReplayXyz(xyz), classes: Uint8Array.of(2, 2, 1, 6), inside: Uint8Array.of(1, 0, 1, 1) });

  it('are little-endian float32, with the digest the receipt states', () => {
    const bytes = encodeReplayXyz(xyz);
    expect([...bytes.subarray(0, 4)]).toEqual([0x00, 0x00, 0xc0, 0x3f]);
    expect(sha256Hex(bytes)).toBe(pointsSha256(xyz));
    const p = decodeReplayPoints(ROWS, files());
    expect('problem' in p ? p.problem : [...p.xyz]).toEqual([...xyz]);
    expect(replayBytes(ROWS)).toBe(14 * ROWS);
  });

  it.each([
    ['a short point file', (f: any) => { f.xyz = f.xyz.subarray(4); }, /positions/],
    ['a long class file', (f: any) => { f.classes = new Uint8Array(5); }, /classes/],
    ['a value that is not a number', (f: any) => { new DataView(f.xyz.buffer).setFloat32(16, Number.NaN, true); }, /point 2 .* not a finite number/],
    ['an infinite value', (f: any) => { new DataView(f.xyz.buffer).setFloat32(0, Infinity, true); }, /point 1 /],
    ['an inside value of 2', (f: any) => { f.inside[3] = 2; }, /point 4 .* neither 0 nor 1/],
  ])('refuses %s', (_what, change, why) => {
    const f = files();
    change(f);
    const p = decodeReplayPoints(ROWS, f);
    expect('problem' in p ? p.problem : '').toMatch(why);
  });
});

describe('the memory a recompute needs', () => {
  it('fits for the largest run an area takes, and not for a forged grid', () => {
    const grid = { cols: 257, rows: 257, margin: 80 };
    expect(replayMemoryBytes(REPLAY_MAX_ROWS, grid)).toBeLessThan(REPLAY_MEMORY_LIMIT);
    expect(replayMemoryBytes(10, { cols: 7000, rows: 7000, margin: 500 })).toBeGreaterThan(REPLAY_MEMORY_LIMIT);
  });
});
