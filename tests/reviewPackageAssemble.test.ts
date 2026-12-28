/**
 * reviewPackageAssemble.test.ts: the author's choices become a package that
 * opens, with the findings' views in the packaged session, attachments named,
 * scans included only by choice and with a whole-file SHA-256, and everything
 * left out named with its reason.
 */
import { describe, it, expect } from 'vitest';
import { serializeSession, parseSession, type InspectionSession } from '../src/io/session';
import { assembleReviewPackage, PACKAGED_SESSION_PATH, OVERVIEW_PATH, type AssembleInput } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { openReviewPackage } from '../src/review/openPackage';
import type { AttachmentRef } from '../src/model/annotationAttachments';

const cam = (x: number) => ({ position: [x, 0, 10] as [number, number, number], target: [x, 0, 0] as [number, number, number] });
const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function setup() {
  const photoRef: AttachmentRef = { id: 'att-1', name: 'Pier 2 crack.png', mediaType: 'image/png', bytes: photo.length, sha256: await sha256OfBytes(photo) };
  const lost: AttachmentRef = { id: 'att-2', name: 'gone.pdf', mediaType: 'application/pdf', bytes: 10, sha256: 'a'.repeat(64) };
  const scanBytes = new Uint8Array(3000).map((_, i) => i % 199);
  const scanSha = await sha256OfBytes(scanBytes);
  const json = serializeSession({
    upAxis: 'z',
    origin: [0, 0, 0],
    unitSystem: 'metric',
    views: [{ name: 'Overview', camera: cam(1) }],
    measurements: [],
    annotations: [
      { id: 'a1', title: 'Crack', note: 'Runs 2 m along the joint.', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'north.laz', owner: { layerId: 'L-north', frame: 'source-local' }, cameraState: cam(5), attachments: [photoRef, lost], linkedMeasurementId: 'm1' },
      { id: 'a2', title: 'Spall', type: 'warning', createdAt: 2, updatedAt: 2, localPosition: { x: 4, y: 5, z: 6 }, layerId: 'south.laz', owner: { layerId: 'L-south', frame: 'source-local' } },
    ],
    colorMode: 'intensity',
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  const input: AssembleInput = {
    title: 'Bridge deck review',
    project: { Project: 'Deck 4', 'Prepared by': 'Field team' },
    createdAt: '2026-12-14T12:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: json,
    findings: [
      { id: 'a1', choice: { kind: 'snapshot' } },
      { id: 'a2', choice: { kind: 'existing', viewName: 'Overview' } },
    ],
    sources: [
      { id: 'L-north', name: 'north.laz', sha256: scanSha, file: new File([scanBytes], 'north.laz'), pointCount: 1000, crs: 'EPSG:32612' },
      { id: 'L-south', name: 'south.copc.laz', sha256: null, sha256Note: 'streamed', file: null, remote: { address: 'https://example.org/south.copc.laz', headFingerprint: 'f'.repeat(64) } },
    ],
    includeScans: true,
    report: { name: 'north-survey-summary.pdf', bytes: new TextEncoder().encode('%PDF-1.7 report') },
    overview: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    attachmentBlob: (ref) => (ref.sha256 === photoRef.sha256 ? new Blob([photo]) : undefined),
    measurements: new Map([['a1', { label: 'Crack length', value: 2.04, unit: 'm', sigma: 0.03, caveats: ['Support grade: Good'] }]]),
  };
  return { input, scanSha };
}

describe('assembleReviewPackage', () => {
  it('packages the session with each finding’s view, and the package opens verified', async () => {
    const { input, scanSha } = await setup();
    const { input: pkgIn, notes } = await assembleReviewPackage(input);
    const { blob } = await buildReviewPackage(pkgIn);
    const pkg = await openReviewPackage(blob, 'deck.olvreview');
    const m = pkg.manifest;

    const sessionRead = await pkg.readArtifact(PACKAGED_SESSION_PATH);
    expect(sessionRead.ok).toBe(true);
    const packaged = parseSession(new TextDecoder().decode(sessionRead.ok ? sessionRead.bytes : new Uint8Array()));
    expect(packaged.views.map((v) => v.name)).toEqual(['Overview', 'Finding: Crack']);
    expect(packaged.views[1]!.camera).toEqual(cam(5));
    expect(packaged.views[1]!.colorMode).toBe('intensity');

    const crack = m.findings.find((f) => f.id === 'a1')!;
    const spall = m.findings.find((f) => f.id === 'a2')!;
    expect(m.views.find((v) => v.id === crack.viewId)!.sessionView).toBe(1);
    expect(m.views.find((v) => v.id === spall.viewId)!.sessionView).toBe(0);
    expect(crack.sourceId).toBe('L-north');
    expect(crack.note).toBe('Runs 2 m along the joint.');
    expect(crack.measurement).toEqual({ label: 'Crack length', value: 2.04, unit: 'm', sigma: 0.03, caveats: ['Support grade: Good'] });
    expect(spall.note).toBeUndefined();
    expect(spall.measurement).toBeUndefined();
    expect(spall.sourceId).toBe('L-south');
    expect(m.views[0]).toMatchObject({ id: 'overview', thumbnail: OVERVIEW_PATH, sessionView: null });

    expect(crack.attachments).toHaveLength(1);
    expect(crack.attachmentsLeftOut).toEqual(['gone.pdf']);
    expect(spall.attachmentsLeftOut).toBeUndefined();
    const att = m.artifacts.find((x) => x.path === crack.attachments[0]);
    expect(att).toMatchObject({ type: 'attachment', name: 'Pier 2 crack.png' });
    expect((await pkg.readArtifact(att!.path)).ok).toBe(true);

    expect(m.reports).toHaveLength(1);
    expect((await pkg.sourceFile('L-north'))?.name).toBe('north.laz');
    expect(m.sources.find((s) => s.id === 'L-north')!.sha256).toBe(scanSha);
    expect(await pkg.sourceFile('L-south')).toBeNull();
    expect(m.sources.find((s) => s.id === 'L-south')).toMatchObject({ sha256: null, sha256Note: 'streamed', remote: { address: 'https://example.org/south.copc.laz' } });

    expect(notes).toEqual([
      'gone.pdf on “Crack” is left out: its bytes are not held in this session.',
      'south.copc.laz is not included: it was not opened from a local file, so the package refers to its address.',
    ]);
  });

  it('says of a scan opened from an address with no fingerprint, as a 3D Tiles tileset, that nothing can confirm its data', async () => {
    const { input } = await setup();
    const address = 'https://example.org/quay/tileset.json';
    const notesOf = async (remote: AssembleInput['sources'][number]['remote']) =>
      (await assembleReviewPackage({ ...input, sources: [input.sources[0]!, { id: 'L-south', name: 'tileset.json', sha256: null, file: null, remote }] })).notes.filter((n) => n.startsWith('tileset.json'));
    expect(await notesOf({ address })).toEqual([
      'tileset.json is not included: it was not opened from a local file, so the package refers to its address. Nothing in the package can confirm that a scan opened from that address is the same data.',
    ]);
    expect(await notesOf({ address, addressPartial: true })).toEqual([
      'tileset.json is not included: it was not opened from a local file, so the package refers to its address without the query string or sign-in. Nothing in the package can confirm that a scan opened from that address is the same data.',
    ]);
  });

  it('leaves unchosen findings out of the packaged session', async () => {
    const { input } = await setup();
    const { input: pkgIn } = await assembleReviewPackage({ ...input, findings: [{ id: 'a1', choice: { kind: 'snapshot' } }] });
    const sessionFile = pkgIn.files.find((f) => f.type === 'session')!;
    const session = JSON.parse(new TextDecoder().decode(sessionFile.bytes as Uint8Array)) as { annotations: { id: string }[] };
    expect(session.annotations.map((x) => x.id)).toEqual(['a1']);
  });

  it('records the ZIP a scan was read from, and the package opens with it', async () => {
    const { input } = await setup();
    const sources = input.sources.map((x) => (x.id === 'L-north' ? { ...x, archive: 'north job.zip' } : x));
    const { input: pkgIn } = await assembleReviewPackage({ ...input, sources });
    expect(pkgIn.sources.find((x) => x.id === 'L-north')).toMatchObject({ name: 'north.laz', archive: 'north job.zip' });
    expect(pkgIn.sources.find((x) => x.id === 'L-south')).not.toHaveProperty('archive');
    const built = await buildReviewPackage(pkgIn);
    const opened = await openReviewPackage(built.blob, 'deck.olvreview');
    expect(opened.manifest.sources.find((x) => x.id === 'L-north')?.archive).toBe('north job.zip');
  });

  it('includes no scan unless asked', async () => {
    const { input } = await setup();
    const { input: pkgIn } = await assembleReviewPackage({ ...input, includeScans: false });
    expect(pkgIn.scans).toEqual([]);
  });

  it('refuses a finding that is not in the saved session', async () => {
    const { input } = await setup();
    await expect(assembleReviewPackage({ ...input, findings: [{ id: 'zz', choice: { kind: 'snapshot' } }] })).rejects.toThrow('The finding "zz" is not in the saved session.');
  });
});
