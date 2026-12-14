/**
 * annotationAttachments.test.ts: attachment references on annotations, their
 * type check from the bytes, the session round trip, and the byte store.
 */
import { describe, it, expect } from 'vitest';
import {
  AttachmentRefusal,
  AttachmentStore,
  MAX_ATTACHMENTS_PER_ANNOTATION,
  cleanAttachmentName,
  describeAttachment,
  parseAttachmentRefs,
  sniffAttachmentType,
  withAttachments,
  type AttachmentRef,
} from '../src/render/annotate/attachments';
import { createAnnotation, editAnnotation, type Annotation } from '../src/render/annotate/types';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const PDF = new TextEncoder().encode('%PDF-1.7\n%\u00e2\u00e3\n1 0 obj');

function sessionWith(annotations: Annotation[]): Omit<InspectionSession, 'app' | 'kind' | 'version'> {
  return { upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations };
}

const base = () => createAnnotation({ title: 'Crack', type: 'issue', localPosition: { x: 1, y: 2, z: 3 } }, 1000);

describe('sniffAttachmentType', () => {
  it('reads the type from the leading bytes', () => {
    expect(sniffAttachmentType(PNG)).toBe('image/png');
    expect(sniffAttachmentType(JPEG)).toBe('image/jpeg');
    expect(sniffAttachmentType(WEBP)).toBe('image/webp');
    expect(sniffAttachmentType(PDF)).toBe('application/pdf');
    expect(sniffAttachmentType(new TextEncoder().encode('<svg xmlns='))).toBeNull();
    expect(sniffAttachmentType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]))).toBeNull();
  });
});

describe('describeAttachment', () => {
  it('describes a supported file by its bytes, whatever its name says', async () => {
    const ref = await describeAttachment(new Blob([PDF]), 'site/photo.png');
    expect(ref.mediaType).toBe('application/pdf');
    expect(ref.name).toBe('photo.png');
    expect(ref.bytes).toBe(PDF.length);
    expect(ref.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an empty or unsupported file', async () => {
    await expect(describeAttachment(new Blob([]), 'a.png')).rejects.toBeInstanceOf(AttachmentRefusal);
    await expect(describeAttachment(new Blob(['<html>']), 'a.pdf')).rejects.toThrow(/not a PNG, JPEG, WebP or PDF/);
  });

  it('cleans names of folders and control characters', () => {
    expect(cleanAttachmentName('C:\\fotos\\a\u0007b.jpg')).toBe('ab.jpg');
    expect(cleanAttachmentName('   ')).toBe('attachment');
  });
});

describe('withAttachments', () => {
  it('skips an exact duplicate and refuses past the limit', async () => {
    const a = await describeAttachment(new Blob([PNG]), 'a.png');
    const again = await describeAttachment(new Blob([PNG]), 'copy.png');
    expect(withAttachments([a], [again])).toHaveLength(1);
    const many: AttachmentRef[] = Array.from({ length: MAX_ATTACHMENTS_PER_ANNOTATION }, (_, i) => ({ ...a, id: `x${i}`, sha256: i.toString(16).padStart(64, '0') }));
    expect(() => withAttachments(many, [{ ...a, sha256: 'f'.repeat(64) }])).toThrow(AttachmentRefusal);
  });
});

describe('annotations and sessions', () => {
  it('sets and clears the list through an edit', async () => {
    const ref = await describeAttachment(new Blob([JPEG]), 'a.jpg');
    const withIt = editAnnotation(base(), { attachments: [ref] }, 2000);
    expect(withIt.attachments).toEqual([ref]);
    expect('attachments' in editAnnotation(withIt, { attachments: [] }, 3000)).toBe(false);
  });

  it('round-trips references through a session file, without the bytes', async () => {
    const ref = await describeAttachment(new Blob([PDF]), 'report.pdf');
    const a = editAnnotation(base(), { attachments: [ref] }, 2000);
    const text = serializeSession(sessionWith([a]));
    expect(text).not.toContain('%PDF');
    const back = parseSession(text);
    expect(back.annotations[0]!.attachments).toEqual([ref]);
  });

  it('opens an older session with no attachment list', () => {
    const back = parseSession(serializeSession(sessionWith([base()])));
    expect(back.annotations[0]!.attachments).toBeUndefined();
  });

  it('drops malformed references and keeps the rest', () => {
    const good = { id: 'att_1', name: 'a.png', mediaType: 'image/png', bytes: 10, sha256: 'a'.repeat(64) };
    const refs = parseAttachmentRefs([
      good,
      { ...good, id: 'att_2', mediaType: 'image/svg+xml' },
      { ...good, id: 'att_3', sha256: 'xyz' },
      { ...good, id: 'att_4', bytes: -1 },
      { ...good, id: '../evil' },
      { ...good },
    ]);
    expect(refs.map((r) => r.id)).toEqual(['att_1']);
    expect(parseAttachmentRefs('nope')).toEqual([]);
  });
});

describe('AttachmentStore', () => {
  it('holds bytes by digest and drops what no annotation uses', async () => {
    const a = await describeAttachment(new Blob([PNG]), 'a.png');
    const b = await describeAttachment(new Blob([PDF]), 'b.pdf');
    const store = new AttachmentStore();
    store.put(a, new Blob([PNG]));
    store.put(b, new Blob([PDF]));
    expect(() => store.put(a, new Blob([PNG, PNG]))).toThrow(/changed size/);
    store.retainOnly([b]);
    expect(store.has(a)).toBe(false);
    expect(store.has(b)).toBe(true);
  });
});
