import { describe, expect, it } from 'vitest';
import { compareChoiceLabels } from '../src/app/comparePair';
import { COMPARE_STEM_MAX_BYTES, nameCompareSources, resolveCompareNames } from '../src/app/compareExport';
import { MAX_ENTRY_NAME_BYTES, safeEntryName } from '../src/export/safeText';
import { sourceDigestOf } from '../src/export/exportDigests';
import { fileSourceFingerprint, FILE_FINGERPRINT_WINDOW_BYTES } from '../src/io/sourceFingerprint';
import { knownSourceSha256, rememberCloudFile } from '../src/io/sourceFiles';
import { changeRasterSidecars } from '../src/terrain/change/changeRaster';

// Two surveys of one tile: same size, same first and last windows, different interior.
const SIZE = FILE_FINGERPRINT_WINDOW_BYTES * 3;
function survey(interior: number): File {
  const bytes = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i++) bytes[i] = i % 251;
  bytes[Math.floor(SIZE / 2)] = interior;
  return new File([bytes], 'tile.las');
}

async function openTwo(): Promise<{ a: { name: string }; b: { name: string }; fa: File; fb: File }> {
  const fa = survey(1), fb = survey(2);
  const a = { name: 'tile.las' }, b = { name: 'tile.las' };
  rememberCloudFile(a, fa);
  rememberCloudFile(b, fb);
  return { a, b, fa, fb };
}

const digestOf = async (cloud: object) => (await sourceDigestOf({ key: cloud, streamed: false })).sha256;
const metaOf = (before: string, after: string) =>
  changeRasterSidecars({ crs: { kind: 'local', name: 'local' }, valueUnit: 'metre', beforeScan: before, afterScan: after, nodata: -9999 }).metadata;

describe('compare with two same-named scans', () => {
  it('tells apart files the head/tail fingerprint cannot, by whole-file SHA-256', async () => {
    const { a, b, fa, fb } = await openTwo();
    expect(await fileSourceFingerprint(fa)).toBe(await fileSourceFingerprint(fb));
    const ha = await digestOf(a), hb = await digestOf(b);
    expect(ha).toMatch(/^[0-9a-f]{64}$/);
    expect(ha).not.toBe(hb);

    const labels = compareChoiceLabels([{ id: 'x', name: a.name, sha256: knownSourceSha256(a) }, { id: 'y', name: b.name, sha256: knownSourceSha256(b) }]);
    expect(labels.get('x')).toMatch(/^tile\.las \(sha256 [0-9a-f]{8,}\)$/);
    expect(labels.get('x')).not.toBe(labels.get('y'));

    const n = await resolveCompareNames(a, b, digestOf);
    expect(n.ok).toBe(true);
    expect(n.before.stem).not.toBe(n.after.stem);
    expect(n.before.label).not.toBe(n.after.label);
    expect(`${n.before.stem}-to-${n.after.stem}-difference`).toMatch(/^tile-[0-9a-f]{8,}-to-tile-[0-9a-f]{8,}-difference$/);
    const meta = metaOf(n.before.metadata, n.after.metadata);
    expect(meta).toContain(`Before scan: tile.las (sha256:${ha})`);
    expect(meta).toContain(`After scan: tile.las (sha256:${hb})`);
  });

  it('swaps identities when the order is swapped', async () => {
    const { a, b } = await openTwo();
    const fwd = await resolveCompareNames(a, b, digestOf), rev = await resolveCompareNames(b, a, digestOf);
    expect(rev.before).toEqual(fwd.after);
    expect(rev.after).toEqual(fwd.before);
    expect(`${rev.before.stem}-to-${rev.after.stem}`).not.toBe(`${fwd.before.stem}-to-${fwd.after.stem}`);
  });

  it('refuses the attributable export when the digests are missing or equal', async () => {
    const missing = await resolveCompareNames({ name: 'tile.las' }, { name: 'tile.las' }, async () => null);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain('Reopen the files under distinct names');
    const h = 'a'.repeat(64);
    expect(nameCompareSources({ name: 'tile.las', sha256: h }, { name: 'dir/tile.las', sha256: `sha256:${h}` }).ok).toBe(false);
    const failed = await resolveCompareNames({ name: 'tile.las' }, { name: 'tile.las' }, () => Promise.reject(new Error('read failed')));
    expect(failed.ok).toBe(false);
  });

  it('lengthens the prefix until the digests differ', () => {
    const shared = '0123456789ab';
    const n = nameCompareSources({ name: 't.las', sha256: `${shared}${'1'.repeat(52)}` }, { name: 't.las', sha256: `${shared}${'2'.repeat(52)}` });
    expect([n.before.stem, n.after.stem]).toEqual([`t-${shared}1`, `t-${shared}2`]);
  });

  it('labels by load order while a digest is pending, and leaves distinct names untouched', () => {
    const pending = compareChoiceLabels([{ id: 'x', name: 'tile.las' }, { id: 'y', name: 'tile.las', sha256: 'b'.repeat(64) }, { id: 'z', name: 'other.las' }]);
    expect([pending.get('x'), pending.get('y'), pending.get('z')]).toEqual(['tile.las (1)', `tile.las (sha256 ${'b'.repeat(8)})`, 'other.las']);
    const n = nameCompareSources({ name: 'a.las', sha256: null }, { name: 'b.las', sha256: 'c'.repeat(64) });
    expect(n.ok).toBe(true);
    expect([n.before.stem, n.after.label, n.before.metadata]).toEqual(['a', 'b', 'a.las (sha256: not available)']);
  });
});

describe('compare download names after sanitizing', () => {
  const file = (n: ReturnType<typeof nameCompareSources>) => safeEntryName(`${n.before.stem}-to-${n.after.stem}-difference-metadata.txt`);
  const grid = (n: ReturnType<typeof nameCompareSources>) => safeEntryName(`${n.before.stem}-to-${n.after.stem}-difference.asc`);
  const both = (a: CompareSideIn, b: CompareSideIn) => ({ fwd: nameCompareSources(a, b), rev: nameCompareSources(b, a) });
  type CompareSideIn = { name: string; sha256: string | null };

  const pairs: Record<string, [CompareSideIn, CompareSideIn]> = {
    'colon vs underscore, digests known': [{ name: 'tile-09:30.las', sha256: 'a'.repeat(64) }, { name: 'tile-09_30.las', sha256: 'b'.repeat(64) }],
    'colon vs underscore, no digests': [{ name: 'tile-09:30.las', sha256: null }, { name: 'tile-09_30.las', sha256: null }],
    '201-char same name': [{ name: `${'x'.repeat(201)}.las`, sha256: 'c'.repeat(64) }, { name: `${'x'.repeat(201)}.las`, sha256: 'd'.repeat(64) }],
    'ordinary distinct names': [{ name: 'north.las', sha256: null }, { name: 'south.las', sha256: null }],
  };

  for (const [label, [a, b]] of Object.entries(pairs)) {
    it(`keeps forward and reverse downloads apart: ${label}`, () => {
      const { fwd, rev } = both(a, b);
      expect(fwd.ok && rev.ok).toBe(true);
      expect(fwd.before.stem).not.toBe(fwd.after.stem);
      expect(grid(fwd)).not.toBe(grid(rev));
      expect(file(fwd)).not.toBe(file(rev));
      // The longest companion still fits under the cap, so the stems are not cut.
      expect(file(fwd)).toBe(`${fwd.before.stem}-to-${fwd.after.stem}-difference-metadata.txt`);
      expect(utf8Bytes(file(fwd))).toBeLessThanOrEqual(MAX_ENTRY_NAME_BYTES);
    });
  }

  it('leaves short distinct names readable and unchanged', () => {
    const n = nameCompareSources({ name: 'north.las', sha256: null }, { name: 'south.las', sha256: null });
    expect([n.before.stem, n.after.stem, n.before.label, n.after.label]).toEqual(['north', 'south', 'north', 'south']);
  });

  it('keeps the digest prefix on a 201-char same-named pair', () => {
    const [a, b] = pairs['201-char same name'];
    const n = nameCompareSources(a, b);
    expect(n.before.stem).toMatch(/-c{8}$/);
    expect(n.after.stem).toMatch(/-d{8}$/);
    expect(utf8Bytes(n.before.stem)).toBeLessThanOrEqual(COMPARE_STEM_MAX_BYTES);
  });

  it('labels the colon pair by its own names and tags the stems', () => {
    const [a, b] = pairs['colon vs underscore, digests known'];
    const n = nameCompareSources(a, b);
    expect([n.before.label, n.after.label]).toEqual(['tile-09:30', 'tile-09_30']);
    expect([n.before.stem, n.after.stem]).toEqual([`tile-09_30-${'a'.repeat(8)}`, `tile-09_30-${'b'.repeat(8)}`]);
  });
});

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
