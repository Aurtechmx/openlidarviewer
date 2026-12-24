/**
 * reviewPackageRoundTrip.test.ts: build a review package, open it, read each
 * file, and check that one changed file fails on its own.
 */
import { describe, it, expect } from 'vitest';
import { buildZip } from '../src/convert/zipStore';
import { buildReviewPackage, type ReviewPackageInput } from '../src/review/buildPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { openReviewPackage, ReviewPackageError } from '../src/review/openPackage';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';
import { SparseBlob, zip64Layout, zipBlob } from './helpers/zip64Writer';

const enc = (s: string) => new TextEncoder().encode(s);

async function input(withScan: boolean): Promise<ReviewPackageInput> {
  const scan = new Uint8Array(5000).map((_, i) => i % 251);
  const sha = await sha256OfBytes(scan);
  return {
    title: 'Quarry face review',
    createdAt: '2026-12-14T10:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    project: { site: 'North pit' },
    files: [
      { path: 'session/review.olvsession', type: 'session', mediaType: 'application/json', bytes: enc('{"version":8}') },
      { path: 'report/report.pdf', type: 'report', mediaType: 'application/pdf', bytes: enc('%PDF-1.7 report') },
      { path: 'views/v1.png', type: 'thumbnail', mediaType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) },
    ],
    scans: withScan ? [{ sourceId: 's1', path: 'sources/scan.laz', file: new Blob([scan]), sha256: sha }] : [],
    sources: [{ id: 's1', name: 'scan.laz', sha256: sha }],
    views: [{ id: 'v1', title: 'Overview', sourceIds: ['s1'], thumbnail: 'views/v1.png', sessionView: 0 }],
    findings: [{ id: 'ann-1', title: 'Crack', sourceId: 's1', viewId: 'v1', attachments: [] }],
  };
}

/** Rewrite one member of a built package, keeping the original manifest. */
async function withMember(blob: Blob, path: string, bytes: Uint8Array): Promise<Blob> {
  const dir = await readZipDirectory(blob);
  const entries = [];
  for (const e of dir) entries.push({ name: e.name, bytes: e.name === path ? bytes : await readZipEntry(blob, e) });
  return new Blob([buildZip(entries) as Uint8Array<ArrayBuffer>]);
}

describe('review package round trip', () => {
  it('reads every packaged file back, verified', async () => {
    const { blob, manifest } = await buildReviewPackage(await input(false));
    const pkg = await openReviewPackage(blob);
    expect(pkg.manifest).toEqual(manifest);
    for (const a of manifest.artifacts) {
      const r = await pkg.readArtifact(a.path);
      expect(r.ok).toBe(true);
    }
    expect(await pkg.sourceFile('s1')).toBeNull();
  });

  it('hands an included scan back as a file with the same bytes', async () => {
    const inp = await input(true);
    const progress: number[] = [];
    const { blob, manifest } = await buildReviewPackage(inp, { onProgress: (f) => progress.push(f) });
    expect(manifest.sources[0]!.path).toBe('sources/scan.laz');
    expect(progress.at(-1)).toBe(1);
    const pkg = await openReviewPackage(blob);
    const file = await pkg.sourceFile('s1');
    expect(file?.name).toBe('scan.laz');
    expect(await sha256OfBytes(new Uint8Array(await file!.arrayBuffer()))).toBe(inp.sources[0]!.sha256);
  });

  it('fails only the changed file when one file is edited', async () => {
    const { blob } = await buildReviewPackage(await input(false));
    const pkg = await openReviewPackage(await withMember(blob, 'report/report.pdf', enc('%PDF-1.7 REPORT')));
    const report = await pkg.readArtifact('report/report.pdf');
    expect(report).toMatchObject({ ok: false, reason: 'digest' });
    expect((await pkg.readArtifact('views/v1.png')).ok).toBe(true);
    expect((await pkg.readArtifact('session/review.olvsession')).ok).toBe(true);
  });

  it('fails only the changed file when its size changes', async () => {
    const { blob } = await buildReviewPackage(await input(false));
    const pkg = await openReviewPackage(await withMember(blob, 'views/v1.png', new Uint8Array([1, 2, 3, 4, 5])));
    expect(await pkg.readArtifact('views/v1.png')).toMatchObject({ ok: false, reason: 'digest' });
    expect((await pkg.readArtifact('report/report.pdf')).ok).toBe(true);
  });

  it('opens a package rewritten as a ZIP64 archive', async () => {
    const { blob, manifest } = await buildReviewPackage(await input(true));
    const dir = await readZipDirectory(blob);
    const entries = [];
    for (const e of dir) entries.push({ name: e.name, data: await readZipEntry(blob, e) });
    const pkg = await openReviewPackage(zipBlob(zip64Layout(entries)));
    expect(pkg.manifest).toEqual(manifest);
    for (const a of manifest.artifacts.filter((x) => x.type !== 'source')) expect((await pkg.readArtifact(a.path)).ok).toBe(true);
    expect((await pkg.sourceFile('s1'))?.size).toBe(5000);
  });

  it('refuses a ZIP64 package that unpacks to more than 4 GiB', async () => {
    const big = SparseBlob.of(zip64Layout([
      { name: 'review.json', data: enc('{}') },
      { name: 'sources/scan.laz', length: 5 * 1024 ** 3 },
    ]));
    await expect(openReviewPackage(big.asBlob())).rejects.toThrow(/unpacks to more data than is allowed/);
  });

  it('refuses a ZIP with no manifest, naming why', async () => {
    const zip = new Blob([buildZip([{ name: 'a.txt', bytes: enc('x') }]) as Uint8Array<ArrayBuffer>]);
    await expect(openReviewPackage(zip)).rejects.toThrow(/no review.json/);
  });

  it('lists every manifest problem when the package is invalid', async () => {
    const { blob } = await buildReviewPackage(await input(false));
    const dir = await readZipDirectory(blob);
    const entries = [];
    for (const e of dir) if (e.name !== 'views/v1.png') entries.push({ name: e.name, bytes: await readZipEntry(blob, e) });
    const broken = new Blob([buildZip(entries) as Uint8Array<ArrayBuffer>]);
    const err = await openReviewPackage(broken).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReviewPackageError);
    expect((err as ReviewPackageError).problems).toContain('"views/v1.png" is listed but missing from the package.');
  });

  it('refuses unsafe or duplicate paths when building', async () => {
    const inp = await input(false);
    await expect(buildReviewPackage({ ...inp, files: [...inp.files, { ...inp.files[0]! }] })).rejects.toThrow(/twice/);
    await expect(buildReviewPackage({ ...inp, files: [{ ...inp.files[0]!, path: '../x' }] })).rejects.toThrow(/Cannot package/);
  });
});
