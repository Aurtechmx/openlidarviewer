/**
 * reviewPackageAttachments.test.ts: attachments on findings go into a review
 * package once each, keep their names, and a missing one leaves the finding readable.
 */
import { describe, it, expect } from 'vitest';
import { AttachmentStore, describeAttachment } from '../src/model/annotationAttachments';
import { createAnnotation, editAnnotation } from '../src/render/annotate/types';
import { attachmentSlug, planAttachmentFiles } from '../src/review/packageAttachments';
import { buildReviewPackage } from '../src/review/buildPackage';
import { openReviewPackage } from '../src/review/openPackage';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');

async function setup() {
  const store = new AttachmentStore();
  const photo = await describeAttachment(new Blob([PNG]), 'Grieta – muro norte.png');
  const memo = await describeAttachment(new Blob([PDF]), 'inspection.pdf');
  const gone = await describeAttachment(new Blob([PNG, PNG]), 'lost.png');
  store.put(photo, new Blob([PNG]));
  store.put(memo, new Blob([PDF]));
  const at = { x: 0, y: 0, z: 0 };
  const a = editAnnotation(createAnnotation({ title: 'Crack', type: 'issue', localPosition: at }, 1), { attachments: [photo, memo] }, 2);
  const b = editAnnotation(createAnnotation({ title: 'Spall', type: 'issue', localPosition: at }, 1), { attachments: [memo, gone] }, 2);
  return { store, a, b, photo, memo, gone };
}

describe('attachmentSlug', () => {
  it('makes an ASCII stem and keeps something for any name', () => {
    expect(attachmentSlug('Grieta – muro norte.png')).toBe('grieta-muro-norte');
    expect(attachmentSlug('Ñandú.JPG')).toBe('nandu');
    expect(attachmentSlug('日本.pdf')).toBe('file');
    expect(attachmentSlug('North_quarry_2026_classified_projected_clipped_2-technical-report.pdf')).toBe('north-quarry-2026-classified-projected-clipped-2-technical');
    expect(attachmentSlug(`${'a'.repeat(70)}.pdf`)).toBe('a'.repeat(60));
  });
});

describe('planAttachmentFiles', () => {
  it('packages each file once, in finding order, and reports what is not held', async () => {
    const { store, a, b } = await setup();
    const plan = await planAttachmentFiles([a, b], (r) => store.get(r));
    expect(plan.files.map((f) => f.path)).toEqual(['attachments/1-grieta-muro-norte.png', 'attachments/2-inspection.pdf']);
    expect(plan.files[0]!.name).toBe('Grieta – muro norte.png');
    expect(plan.byFinding.get(a.id)).toEqual(['attachments/1-grieta-muro-norte.png', 'attachments/2-inspection.pdf']);
    expect(plan.byFinding.get(b.id)).toEqual(['attachments/2-inspection.pdf']);
    expect(plan.missing).toEqual([{ findingId: b.id, findingTitle: 'Spall', name: 'lost.png', reason: 'not-held' }]);
  });

  it('leaves out a file whose bytes no longer match what was attached', async () => {
    const { a, photo } = await setup();
    const wrong = new Uint8Array(PNG);
    wrong[11] = 99;
    const plan = await planAttachmentFiles([a], (r) => (r.id === photo.id ? new Blob([wrong]) : new Blob([PDF])));
    expect(plan.missing.map((m) => [m.name, m.reason])).toEqual([['Grieta – muro norte.png', 'changed']]);
    expect(plan.files.map((f) => f.path)).toEqual(['attachments/1-inspection.pdf']);
  });

  it('round-trips through a package with names and digests intact', async () => {
    const { store, a, b } = await setup();
    const plan = await planAttachmentFiles([a, b], (r) => store.get(r));
    const { blob } = await buildReviewPackage({
      title: 'Wall review',
      createdAt: '2026-12-14T10:00:00.000Z',
      generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      project: {},
      files: plan.files,
      scans: [],
      sources: [],
      views: [],
      findings: [a, b].map((f) => ({ id: f.id, title: f.title, attachments: plan.byFinding.get(f.id) ?? [] })),
    });
    const pkg = await openReviewPackage(blob);
    const art = pkg.manifest.artifacts.find((x) => x.path === 'attachments/1-grieta-muro-norte.png')!;
    expect(art).toMatchObject({ type: 'attachment', mediaType: 'image/png', name: 'Grieta – muro norte.png' });
    const read = await pkg.readArtifact(art.path);
    expect(read.ok && Array.from(read.bytes)).toEqual(Array.from(PNG));
    expect(pkg.manifest.findings[1]!.attachments).toEqual(['attachments/2-inspection.pdf']);
  });
});
