/**
 * reviewPackageManifest.test.ts: the review package manifest checked against
 * the archive directory.
 */
import { describe, it, expect } from 'vitest';
import { parseReviewManifest, REVIEW_PACKAGE_VERSION } from '../src/review/packageManifest';
import type { ZipDirEntry } from '../src/io/zipRead';
import { compareRemote } from '../src/io/remoteSourceIdentity';
import { canonicalSource } from '../src/model/sourceCredit';
import { MAX_REMOTE_COPC_URL_LENGTH } from '../src/io/range/RangeSource';

const H = (c: string) => c.repeat(64);

function dir(entries: Record<string, number>): ZipDirEntry[] {
  return Object.entries(entries).map(([name, size]) => ({ name, size, compressedSize: size, method: 0, crc: 0, headerOffset: 0, dataLimit: 0 }));
}

function base(): Record<string, unknown> {
  return {
    format: 'olv-review-package',
    version: 1,
    title: 'Quarry face review',
    createdAt: '2026-12-14T10:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    project: { site: 'North pit' },
    session: 'session/review.olvsession',
    reports: ['report/report.pdf'],
    sources: [{ id: 's1', name: 'scan.laz', sha256: H('a') }],
    views: [{ id: 'v1', title: 'Overview', sourceIds: ['s1'], thumbnail: 'views/v1.png', sessionView: 0 }],
    findings: [{ id: 'ann-1', title: 'Crack', sourceId: 's1', viewId: 'v1', attachments: [] }],
    artifacts: [
      { path: 'session/review.olvsession', type: 'session', mediaType: 'application/json', bytes: 100, sha256: H('b') },
      { path: 'report/report.pdf', type: 'report', mediaType: 'application/pdf', bytes: 200, sha256: H('c') },
      { path: 'views/v1.png', type: 'thumbnail', mediaType: 'image/png', bytes: 50, sha256: H('d') },
    ],
  };
}
const baseDir = () => dir({ 'review.json': 10, 'session/review.olvsession': 100, 'report/report.pdf': 200, 'views/v1.png': 50 });

describe('parseReviewManifest', () => {
  it('reads a remote source address without its query, so it matches the reopened stream', () => {
    const m = base();
    m.sources = [{ id: 's1', name: 'scan.copc.laz', sha256: null, sha256Note: 'streamed', remote: { address: 'https://u:p@localhost/a/scan.copc.laz?key=SECRET9#v', headFingerprint: 'copc:v1:abc', etag: '"e1"', extra: 1 } }];
    const r = parseReviewManifest(m, baseDir());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.sources[0]!.remote).toEqual({ address: 'https://localhost/a/scan.copc.laz', addressPartial: true, headFingerprint: 'copc:v1:abc', etag: '"e1"' });
    expect(compareRemote(r.manifest.sources[0]!.remote, { address: 'https://localhost/a/scan.copc.laz', headFingerprint: 'copc:v1:abc', etag: '"e1"' })?.same).toBe(true);
  });

  it('keeps the mark of an address that was shortened when the package was made', () => {
    const m = base();
    const remote = { address: 'https://h.test/a/scan.copc.laz', headFingerprint: 'copc:v1:abc' };
    const read = (r: object) => {
      m.sources = [{ id: 's1', name: 'scan.copc.laz', sha256: null, sha256Note: 'streamed', remote: r }];
      const out = parseReviewManifest(m, baseDir());
      return out.ok ? out.manifest.sources[0]!.remote : null;
    };
    expect(read({ ...remote, addressPartial: true })).toEqual({ ...remote, addressPartial: true });
    expect(read({ ...remote, addressPartial: 'yes' })).toEqual(remote);
    expect(read(remote)).toEqual(remote);
  });

  describe('the record of a remote scan', () => {
    const TILES = 'https://h.test/t/tileset.json';
    /** What is read of the record, or the problems the package is refused for. */
    const read = (remote: unknown) => {
      const m = base();
      m.sources = [{ id: 's1', name: 'tileset.json', sha256: null, sha256Note: 'not available for streamed sources', remote }];
      const r = parseReviewManifest(JSON.parse(JSON.stringify(m)), baseDir());
      return r.ok ? r.manifest.sources[0]!.remote : r.problems;
    };

    it('keeps the address of a scan that has no fingerprint, as a 3D Tiles tileset has none', () => {
      expect(read({ address: TILES })).toEqual({ address: TILES });
      expect(read({ address: TILES, addressPartial: true })).toEqual({ address: TILES, addressPartial: true });
      expect(read({ address: `${TILES}?key=SECRET9` })).toEqual({ address: TILES, addressPartial: true });
      // An ETag is compared only beside a fingerprint, so one that stands by itself is not kept.
      expect(read({ address: TILES, etag: '"e1"' })).toEqual({ address: TILES });
    });

    it.each([
      'javascript:alert(1)//https://h.test/tileset.json', 'file:///data/tileset.json', 'data:application/json,{}', 'blob:https://h.test/1', 'ftp://h.test/tileset.json', 'h.test/tileset.json', '', 7, null,
    ])('refuses an address that is not http or https: %s', (address) => {
      const refused = ['Source "tileset.json" has no valid web address.'];
      expect(read({ address, headFingerprint: 'copc:v1:abc', etag: '"e1"' })).toEqual(refused);
      expect(read({ address })).toEqual(refused);
      expect(read(address)).toEqual(refused);
    });

    it('keeps the longest address a scan can be opened from, as it is written, and refuses a longer one', () => {
      // Each of these characters is written as three bytes of three characters.
      const folder = '測'.repeat(MAX_REMOTE_COPC_URL_LENGTH - 'https://h.test/'.length - '/tileset.json'.length);
      const opened = `https://h.test/${folder}/tileset.json`;
      expect(opened).toHaveLength(MAX_REMOTE_COPC_URL_LENGTH);
      const address = canonicalSource(opened);
      expect(read({ address })).toEqual({ address });
      expect(read({ address: `https://h.test/${'a'.repeat(9 * MAX_REMOTE_COPC_URL_LENGTH)}` })).toEqual(['Source "tileset.json" has no valid web address.']);
    });

    it.each([['no text', ''], ['a number', 7], ['an object', {}], ['2,001 characters', 'f'.repeat(2001)]])('refuses a fingerprint of %s', (_what, headFingerprint) => {
      expect(read({ address: TILES, headFingerprint })).toEqual(['Source "tileset.json" has no valid fingerprint.']);
    });
  });

  it('accepts a complete minimal package', () => {
    const r = parseReviewManifest(base(), baseDir());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.findings[0]).toEqual({ id: 'ann-1', title: 'Crack', sourceId: 's1', viewId: 'v1', attachments: [] });
      expect(r.manifest.project).toEqual({ site: 'North pit' });
    }
  });

  it('keeps the names of attachments left out, and refuses a malformed list', () => {
    const m = base();
    (m.findings as Record<string, unknown>[])[0]!.attachmentsLeftOut = ['site photo.jpg'];
    const r = parseReviewManifest(m, baseDir());
    expect(r.ok && r.manifest.findings[0]!.attachmentsLeftOut).toEqual(['site photo.jpg']);
    (m.findings as Record<string, unknown>[])[0]!.attachmentsLeftOut = [42];
    const bad = parseReviewManifest(m, baseDir());
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems.join(' ')).toContain('invalid list of attachments left out');
  });

  it('accepts a package with no session and no scans included', () => {
    const m = base();
    m.session = null;
    m.artifacts = (m.artifacts as unknown[]).slice(1);
    (m.views as Record<string, unknown>[])[0]!.sessionView = null;
    const r = parseReviewManifest(m, dir({ 'review.json': 10, 'report/report.pdf': 200, 'views/v1.png': 50 }));
    expect(r.ok).toBe(true);
  });

  it('rejects something that is not a review package', () => {
    expect(parseReviewManifest({ format: 'other' }, baseDir())).toEqual({ ok: false, problems: ['This is not an OLV review package.'] });
  });

  it('names a newer format version', () => {
    const m = { ...base(), version: REVIEW_PACKAGE_VERSION + 1 };
    const r = parseReviewManifest(m, baseDir());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]).toMatch(/newer OLV/);
  });

  it('reports a listed file missing from the archive', () => {
    const d = baseDir().filter((e) => e.name !== 'views/v1.png');
    const r = parseReviewManifest(base(), d);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toContain('"views/v1.png" is listed but missing from the package.');
  });

  it('reports a file in the archive that is not listed', () => {
    const r = parseReviewManifest(base(), [...baseDir(), ...dir({ 'extra.exe': 5 })]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toContain('"extra.exe" is in the package but not listed.');
  });

  it('leaves a size that differs from the listed one to the per-file read', () => {
    const d = baseDir().map((e) => (e.name === 'report/report.pdf' ? { ...e, size: 201 } : e));
    expect(parseReviewManifest(base(), d).ok).toBe(true);
  });

  it('rejects unsafe artifact paths and the manifest path itself', () => {
    for (const path of ['../x', 'review.json']) {
      const m = base();
      (m.artifacts as Record<string, unknown>[])[0]!.path = path;
      expect(parseReviewManifest(m, baseDir()).ok).toBe(false);
    }
  });

  it('rejects a reference to an unknown view, source or wrong artifact type', () => {
    const cases: Array<(m: Record<string, unknown>) => void> = [
      (m) => ((m.findings as Record<string, unknown>[])[0]!.viewId = 'nope'),
      (m) => ((m.findings as Record<string, unknown>[])[0]!.sourceId = 'nope'),
      (m) => ((m.views as Record<string, unknown>[])[0]!.sourceIds = ['nope']),
      (m) => (m.reports = ['views/v1.png']),
      (m) => ((m.findings as Record<string, unknown>[])[0]!.attachments = ['report/report.pdf']),
    ];
    for (const change of cases) {
      const m = base();
      change(m);
      expect(parseReviewManifest(m, baseDir()).ok).toBe(false);
    }
  });

  it('links a view to a saved view of the packaged session, and only when there is a session', () => {
    const ok = parseReviewManifest(base(), baseDir());
    expect(ok.ok && ok.manifest.views[0]!.sessionView).toBe(0);
    const m = base();
    (m.views as Record<string, unknown>[])[0]!.sessionView = -1;
    expect(parseReviewManifest(m, baseDir()).ok).toBe(false);
    const n = base();
    n.session = null;
    n.artifacts = (n.artifacts as unknown[]).slice(1);
    expect(parseReviewManifest(n, dir({ 'review.json': 10, 'report/report.pdf': 200, 'views/v1.png': 50 })).ok).toBe(false);
  });

  it('reads the image layer records and checks each points to a packaged image', () => {
    const m = base();
    (m.artifacts as unknown[]).push(
      { path: 'image/ortho.tif', type: 'image', mediaType: 'image/tiff', bytes: 30, sha256: H('e') },
      { path: 'image/hillshade.tif', type: 'image', mediaType: 'image/tiff', bytes: 20, sha256: H('f') },
    );
    m.imageLayers = [{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.5 }, { path: 'image/hillshade.tif', name: 'hillshade.tif', opacity: 1 }];
    const d = dir({ 'review.json': 10, 'session/review.olvsession': 100, 'report/report.pdf': 200, 'views/v1.png': 50, 'image/ortho.tif': 30, 'image/hillshade.tif': 20 });
    const ok = parseReviewManifest(m, d);
    expect(ok.ok && ok.manifest.imageLayers).toEqual([{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.5 }, { path: 'image/hillshade.tif', name: 'hillshade.tif', opacity: 1 }]);
    const wrongType = parseReviewManifest({ ...m, imageLayers: [{ path: 'report/report.pdf', name: 'x.tif', opacity: 1 }] }, d);
    expect(!wrongType.ok && wrongType.problems).toContain('The image layer does not point to a packaged image.');
    const badOpacity = parseReviewManifest({ ...m, imageLayers: [{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 2 }] }, d);
    expect(!badOpacity.ok && badOpacity.problems).toContain('The image layer record is incomplete.');
    const five = Array.from({ length: 5 }, () => ({ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 1 }));
    const tooMany = parseReviewManifest({ ...m, imageLayers: five }, d);
    expect(!tooMany.ok && tooMany.problems).toContain('The image layers are not a list of at most 4 records.');
    const notList = parseReviewManifest({ ...m, imageLayers: { path: 'image/ortho.tif', name: 'ortho.tif', opacity: 1 } }, d);
    expect(notList.ok).toBe(false);
  });

  it('reads a package that records one image layer on its own', () => {
    const m = base();
    (m.artifacts as unknown[]).push({ path: 'image/ortho.tif', type: 'image', mediaType: 'image/tiff', bytes: 30, sha256: H('e') });
    m.imageLayer = { path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.5 };
    const d = dir({ 'review.json': 10, 'session/review.olvsession': 100, 'report/report.pdf': 200, 'views/v1.png': 50, 'image/ortho.tif': 30 });
    const ok = parseReviewManifest(m, d);
    expect(ok.ok && ok.manifest.imageLayers).toEqual([{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.5 }]);
    const bad = parseReviewManifest({ ...m, imageLayer: { path: 'image/ortho.tif', name: 'ortho.tif', opacity: 2 } }, d);
    expect(!bad.ok && bad.problems).toContain('The image layer record is incomplete.');
  });

  it('requires a reason when a source has no SHA-256', () => {
    const m = base();
    (m.sources as Record<string, unknown>[])[0]!.sha256 = null;
    expect(parseReviewManifest(m, baseDir()).ok).toBe(false);
    (m.sources as Record<string, unknown>[])[0]!.sha256Note = 'streamed from a URL';
    expect(parseReviewManifest(m, baseDir()).ok).toBe(true);
  });

  it('refuses an included scan with no SHA-256, since an included scan is checked when it opens', () => {
    const m = base();
    const path = 'sources/scan.laz';
    (m.artifacts as unknown[]).push({ path, type: 'source', mediaType: 'application/octet-stream', bytes: 4096, sha256: H('a') });
    const read = (hash: object) => {
      m.sources = [{ id: 's1', name: 'scan.laz', path, ...hash }];
      return parseReviewManifest(m, [...baseDir(), ...dir({ [path]: 4096 })]);
    };
    expect(read({ sha256: H('a') }).ok).toBe(true);
    expect(read({ sha256: null, sha256Note: 'not computed' })).toEqual({ ok: false, problems: [`The included scan "${path}" has no whole-file SHA-256.`] });
  });

  it('rejects malformed digests and duplicate ids', () => {
    const m1 = base();
    (m1.artifacts as Record<string, unknown>[])[0]!.sha256 = 'XYZ';
    expect(parseReviewManifest(m1, baseDir()).ok).toBe(false);
    const m2 = base();
    m2.findings = [...(m2.findings as unknown[]), ...(m2.findings as unknown[])];
    expect(parseReviewManifest(m2, baseDir()).ok).toBe(false);
  });

  it('reads findings written without an attachment list as having none', () => {
    const m = base();
    delete (m.findings as Record<string, unknown>[])[0]!.attachments;
    const r = parseReviewManifest(m, baseDir());
    expect(r.ok && r.manifest.findings[0]!.attachments).toEqual([]);
  });
});

describe('format 2', () => {
  const record = { id: 'checkpoint-summary-1', kind: 'checkpoint-summary', version: 1, sourceId: 's1', path: 'analysis/checkpoint-summary-1.json' };
  const file = { path: record.path, type: 'analysis', mediaType: 'application/json', bytes: 20, sha256: H('e') };
  type Loose = Record<string, unknown> & { artifacts: Record<string, unknown>[]; analysisRecords: Record<string, unknown>[] };
  const two = (edit: (m: Loose) => void = () => {}): Loose => {
    const m = { ...base(), version: 2, analysisRecords: [{ ...record }] } as unknown as Loose;
    m.artifacts = [...m.artifacts, { ...file }];
    edit(m);
    return m;
  };
  const read = (m: Loose) => {
    const names: Record<string, number> = { 'review.json': 10 };
    for (const a of m.artifacts) names[a.path as string] = a.bytes as number;
    const r = parseReviewManifest(m, dir(names));
    return r.ok ? 'read' : r.problems.join(' ');
  };

  it('reads its analysis records', () => {
    const r = parseReviewManifest(two(), [...baseDir(), ...dir({ [record.path]: 20 })]);
    expect(r.ok && r.manifest.version).toBe(2);
    expect(r.ok && r.manifest.analysisRecords).toEqual([record]);
  });

  it.each([
    ['no record list', (m: Loose) => { delete (m as Record<string, unknown>).analysisRecords; }, /lists 1 to 500 analysis records/],
    ['an empty record list', (m: Loose) => { m.analysisRecords = []; m.artifacts.pop(); }, /lists 1 to 500 analysis records/],
    ['a record listed twice', (m: Loose) => { m.analysisRecords.push({ ...record }); }, /is listed twice/],
    ['a path that is not the ID’s', (m: Loose) => { m.analysisRecords[0]!.path = 'analysis/other.json'; }, /another path than its ID gives/],
    ['a path that leaves the folder', (m: Loose) => { m.analysisRecords[0]!.path = '../review.json'; }, /another path than its ID gives/],
    ['a record with no file', (m: Loose) => { m.artifacts.pop(); }, /does not point to a packaged analysis file/],
    ['a file no record lists', (m: Loose) => { m.artifacts.push({ ...file, path: 'analysis/extra.json' }); }, /"analysis\/extra.json" is an analysis file that no record lists/],
    ['another media type', (m: Loose) => { m.artifacts.at(-1)!.mediaType = 'text/html'; }, /is not a JSON file/],
    ['a record over 1 MiB', (m: Loose) => { m.artifacts.at(-1)!.bytes = 1024 * 1024 + 1; }, /is over 1 MiB/],
    ['an unknown source', (m: Loose) => { m.analysisRecords[0]!.sourceId = 's2'; }, /names an unknown source/],
    ['an unknown view', (m: Loose) => { m.analysisRecords[0]!.viewId = 'v9'; }, /names an unknown view/],
    ['an unknown finding', (m: Loose) => { m.analysisRecords[0]!.findingId = 'ann-9'; }, /names an unknown finding/],
    ['another source than its finding', (m: Loose) => {
      (m.sources as unknown[]).push({ id: 's2', name: 'b.laz', sha256: H('b') });
      Object.assign(m.analysisRecords[0]!, { sourceId: 's2', findingId: 'ann-1' });
    }, /names another source than its finding/],
    ['an ID in another form', (m: Loose) => { m.analysisRecords[0]!.id = 'Bad_ID'; }, /not in the expected form/],
    ['a version of 0', (m: Loose) => { m.analysisRecords[0]!.version = 0; }, /under 1/],
    ['an unknown entry field', (m: Loose) => { m.analysisRecords[0]!.run = true; }, /unknown field "run"/],
  ])('refuses %s', (_what, edit, message) => {
    expect(read(two())).toBe('read');
    expect(read(two(edit))).toMatch(message);
  });

  it('leaves the analysis type unknown to format 1, and ignores a record list there', () => {
    expect(read(two((m) => { m.version = 1; }))).not.toBe('read');
    const one = { ...base(), analysisRecords: [record] };
    const r = parseReviewManifest(one, baseDir());
    expect(r.ok && r.manifest.analysisRecords).toBeUndefined();
  });
});
