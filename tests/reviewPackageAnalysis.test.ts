/**
 * reviewPackageAnalysis.test.ts: analysis records in a review package, from
 * the author's selection to the reader. A package with none keeps the bytes
 * of format 1, and a format 1 copy says what it leaves out.
 */
import { describe, it, expect } from 'vitest';
import { buildZip } from '../src/convert/zipStore';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';
import { serializeSession, type InspectionSession } from '../src/io/session';
import { assembleReviewPackage, type AssembleInput } from '../src/review/assemblePackage';
import { buildReviewPackage, formatOneCopy, type ReviewPackageInput } from '../src/review/buildPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { analysisRecordFile, readAnalysisRecord } from '../src/review/analysisRecords';
import { openReviewPackage } from '../src/review/openPackage';
import { parseReviewManifest as parseFormatOneManifest } from './fixtures/review-format-1/packageManifest';
import { checkpointRecord, terrainFindingRecord, zoneRecord } from './helpers/analysisRecords';

const enc = (s: string) => new TextEncoder().encode(s);
const digestOf = async (b: Blob) => sha256OfBytes(new Uint8Array(await b.arrayBuffer()));

async function plain(): Promise<ReviewPackageInput> {
  const scan = new Uint8Array(5000).map((_, i) => i % 251);
  const sha = await sha256OfBytes(scan);
  return {
    title: 'Quarry face review', createdAt: '2026-12-14T10:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' }, project: { site: 'North pit' },
    files: [
      { path: 'session/review.olvsession', type: 'session', mediaType: 'application/json', bytes: enc('{"version":8}') },
      { path: 'report/report.pdf', type: 'report', mediaType: 'application/pdf', bytes: enc('%PDF-1.7 report') },
      { path: 'views/v1.png', type: 'thumbnail', mediaType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) },
    ],
    scans: [{ sourceId: 's1', path: 'sources/scan.laz', file: new Blob([scan]), sha256: sha }],
    sources: [{ id: 's1', name: 'scan.laz', sha256: sha }],
    views: [{ id: 'v1', title: 'Overview', sourceIds: ['s1'], thumbnail: 'views/v1.png', sessionView: 0 }],
    findings: [{ id: 'ann-1', title: 'Crack', sourceId: 's1', viewId: 'v1', attachments: [] }],
  };
}
/** SHA-256 of the format 1 package of `plain()`. */
const FORMAT_1_SHA256 = '2f16a533fcf0075f4e10754148b268887f8304f3d087252c98242532df183e29';

async function withRecords(): Promise<ReviewPackageInput> {
  const made = [terrainFindingRecord(), checkpointRecord(), zoneRecord()].map(analysisRecordFile);
  const p = await plain();
  return { ...p, files: [...p.files, ...made.map((m) => m.file)], analysisRecords: made.map((m) => m.entry) };
}

describe('review package writer and reader limits', () => {
  it('opens 500 analysis records and rejects 501 before reading any included scan', async () => {
    const base = await plain();
    const records = Array.from({ length: 501 }, (_, i) => analysisRecordFile({ ...zoneRecord(), id: `zone-${i}` }));
    const make = (n: number): ReviewPackageInput => ({
      ...base,
      files: [...base.files, ...records.slice(0, n).map((m) => m.file)],
      analysisRecords: records.slice(0, n).map((m) => m.entry),
    });
    const good = await buildReviewPackage(make(500));
    expect((await openReviewPackage(good.blob)).manifest.analysisRecords).toHaveLength(500);
    let read = false;
    await expect(buildReviewPackage(make(501), { onProgress: () => { read = true; } })).rejects.toThrow('500');
    expect(read).toBe(false);
  });

  it('preserves a 100-character finding ID and rejects 101 before reading any included scan', async () => {
    const base = await plain();
    const make = (n: number): ReviewPackageInput => ({ ...base, findings: [{ ...base.findings[0]!, id: 'a'.repeat(n) }] });
    const good = await buildReviewPackage(make(100));
    expect((await openReviewPackage(good.blob)).manifest.findings[0]!.id).toBe('a'.repeat(100));
    let read = false;
    await expect(buildReviewPackage(make(101), { onProgress: () => { read = true; } })).rejects.toThrow('100');
    expect(read).toBe(false);
  });

  it('caps the manifest in encoded bytes before reading any included scan, even when each note fits', async () => {
    const base = await plain();
    const findings = Array.from({ length: 400 }, (_, i) => ({ ...base.findings[0]!, id: `ann-${i}`, note: '測'.repeat(4000) }));
    let read = false;
    await expect(buildReviewPackage({ ...base, findings }, { onProgress: () => { read = true; } })).rejects.toThrow('4 MiB');
    expect(read).toBe(false);
  });
});

describe('building with analysis records', () => {
  it('writes format 1 with the same bytes when there is none', async () => {
    const a = await buildReviewPackage(await plain());
    expect(a.manifest.version).toBe(1);
    expect(await digestOf(a.blob)).toBe(FORMAT_1_SHA256);
    expect(await digestOf((await buildReviewPackage({ ...(await plain()), analysisRecords: [] })).blob)).toBe(FORMAT_1_SHA256);
  });

  it('writes format 2 with each record once, and reads all three kinds back', async () => {
    const { blob, manifest } = await buildReviewPackage(await withRecords());
    expect(manifest.version).toBe(2);
    const pkg = await openReviewPackage(blob);
    expect(pkg.manifest).toEqual(manifest);
    const names = (await readZipDirectory(blob)).map((e) => e.name).filter((n) => n.startsWith('analysis/'));
    expect(names).toEqual(['analysis/terrain-finding-1.json', 'analysis/checkpoint-summary-1.json', 'analysis/zone-summary-1.json']);
    const got = [];
    for (const e of pkg.manifest.analysisRecords!) {
      const r = await pkg.readArtifact(e.path);
      if (!r.ok) throw new Error(r.message);
      const read = readAnalysisRecord(e, r.bytes);
      got.push(read.ok ? read.record : read.message);
    }
    expect(got).toEqual([terrainFindingRecord(), checkpointRecord(), zoneRecord()]);
  });

  it('refuses a record with no file, and a file with no record', async () => {
    const p = await withRecords();
    await expect(buildReviewPackage({ ...p, analysisRecords: p.analysisRecords!.slice(1) })).rejects.toThrow('no record lists it');
    await expect(buildReviewPackage({ ...p, files: p.files.slice(0, -1) })).rejects.toThrow('has no packaged file');
  });

  it('fails the digest of an edited record before it is parsed', async () => {
    const { blob } = await buildReviewPackage(await withRecords());
    const dir = await readZipDirectory(blob);
    const entries = [];
    for (const e of dir) {
      const bytes = await readZipEntry(blob, e);
      entries.push({ name: e.name, bytes: e.name === 'analysis/zone-summary-1.json' ? enc(new TextDecoder().decode(bytes).replace('"missing": 2', '"missing": 3')) : bytes });
    }
    const pkg = await openReviewPackage(new Blob([buildZip(entries) as Uint8Array<ArrayBuffer>]));
    expect(await pkg.readArtifact('analysis/zone-summary-1.json')).toMatchObject({ ok: false, reason: 'digest' });
    expect((await pkg.readArtifact('analysis/checkpoint-summary-1.json')).ok).toBe(true);
  });
});

describe('a format 1 copy', () => {
  it('is the package without its records, and names them', async () => {
    const copy = formatOneCopy(await withRecords());
    expect(copy.omitted).toEqual(['Terrain record (scan.laz)', 'Checkpoint summary (scan.laz)', 'Zone summary (scan.laz)']);
    const { blob, manifest } = await buildReviewPackage(copy.input);
    expect(manifest.version).toBe(1);
    expect(manifest.project).toEqual({ site: 'North pit', 'Not in this copy': 'Terrain record (scan.laz), Checkpoint summary (scan.laz), Zone summary (scan.laz)' });
    expect((await readZipDirectory(blob)).some((e) => e.name.startsWith('analysis/'))).toBe(false);
    const { 'Not in this copy': _left, ...project } = manifest.project;
    expect(await digestOf((await buildReviewPackage({ ...copy.input, project })).blob)).toBe(FORMAT_1_SHA256);
  });

  it('counts records of one kind and scan', async () => {
    const p = await withRecords();
    const twice = analysisRecordFile({ ...zoneRecord(), id: 'zone-summary-2' });
    const copy = formatOneCopy({ ...p, files: [...p.files, twice.file], analysisRecords: [...p.analysisRecords!, twice.entry] });
    expect(copy.omitted.at(-1)).toBe('2 zone summaries (scan.laz)');
  });
});

describe('assembling with analysis records', () => {
  const input = (over: Partial<AssembleInput> = {}): AssembleInput => ({
    title: 'Deck', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: serializeSession({
      upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
      annotations: [{ id: 'ann-1', title: 'Gap', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 's1', cameraState: { position: [0, 0, 9], target: [0, 0, 0] } }],
    } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>),
    findings: [{ id: 'ann-1', choice: { kind: 'snapshot' } }],
    sources: [{ id: 's1', name: 'scan.laz', sha256: null, file: null }],
    includeScans: false, report: null, overview: null, attachmentBlob: () => undefined,
    ...over,
  });
  const { viewId: _v, ...finding } = terrainFindingRecord();

  it('links a record to its finding and to the view that finding opens', async () => {
    const { input: made, notes } = await assembleReviewPackage(input({ analysis: [finding, checkpointRecord()] }));
    expect(notes).toEqual([]);
    expect(made.analysisRecords).toMatchObject([{ id: 'terrain-finding-1', findingId: 'ann-1', viewId: made.findings[0]!.viewId }, { id: 'checkpoint-summary-1' }]);
    const { blob } = await buildReviewPackage(made);
    expect((await openReviewPackage(blob)).manifest.analysisRecords).toHaveLength(2);
  });

  it('leaves out a record whose finding or scan is not in the package, and says so', async () => {
    const { input: made, notes } = await assembleReviewPackage(input({ findings: [], analysis: [finding, checkpointRecord('s9')] }));
    expect(made.analysisRecords).toBeUndefined();
    expect(notes).toEqual([
      'The terrain record terrain-finding-1 is left out: its finding is not in the package.',
      'The checkpoint summary checkpoint-summary-1 is left out: its scan is not in the package.',
    ]);
  });
});

describe('a reader of format 1 only', () => {
  /** What that reader makes of a package: its manifest, or its problems. */
  async function readAsFormatOne(input: ReviewPackageInput) {
    const { blob } = await buildReviewPackage(input);
    const dir = await readZipDirectory(blob);
    const manifest = await readZipEntry(blob, dir.find((e) => e.name === 'review.json')!);
    return parseFormatOneManifest(JSON.parse(new TextDecoder().decode(manifest)), dir);
  }

  it('refuses format 2 and names the format, with no other complaint', async () => {
    expect(await readAsFormatOne(await withRecords())).toEqual({ ok: false, problems: ['The package was made by a newer OLV (format 2); this version reads format 1.'] });
  });

  it('opens a package with no records, and the format 1 copy of one with records', async () => {
    expect(await readAsFormatOne(await plain())).toMatchObject({ ok: true, manifest: { version: 1, title: 'Quarry face review' } });
    const copy = await readAsFormatOne(formatOneCopy(await withRecords()).input);
    expect(copy).toMatchObject({ ok: true, manifest: { version: 1, findings: [{ id: 'ann-1' }] } });
    if (copy.ok) expect(copy.manifest.project['Not in this copy']).toContain('Checkpoint summary');
  });
});
