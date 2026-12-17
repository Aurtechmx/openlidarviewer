/**
 * annotationAttachments.test.ts: attachment references on annotations, their
 * type check from the bytes, the session round trip, and the byte store.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  AttachmentRefusal,
  AttachmentStore,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_ANNOTATION,
  THUMBNAIL_MAX_SIDE,
  attachmentExtension,
  cleanAttachmentName,
  describeAttachment,
  imageThumbnail,
  parseAttachmentRefs,
  sniffAttachmentType,
  withAttachments,
  type AttachmentRef,
} from '../src/model/annotationAttachments';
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

describe('attachment limits and ids', () => {
  it('refuses a file over the size limit before reading it', async () => {
    const huge = { size: MAX_ATTACHMENT_BYTES + 1, slice: () => { throw new Error('read'); } } as unknown as Blob;
    await expect(describeAttachment(huge, 'site/plan.pdf')).rejects.toThrow('plan.pdf is larger than 50 MiB.');
  });

  it('adds a new file to the list', async () => {
    const a = await describeAttachment(new Blob([PNG]), 'a.png');
    const b = await describeAttachment(new Blob([PDF]), 'b.pdf');
    expect(withAttachments(undefined, [a, b]).map((x) => x.name)).toEqual(['a.png', 'b.pdf']);
  });

  it('gives an id even where randomUUID is missing', async () => {
    const c = globalThis.crypto as unknown as Record<string, unknown>;
    Object.defineProperty(c, 'randomUUID', { value: undefined, configurable: true });
    try {
      const a = await describeAttachment(new Blob([PNG]), 'a.png');
      const b = await describeAttachment(new Blob([PNG]), 'a.png');
      expect(a.id).toMatch(/^att_[0-9a-z]+$/);
      expect(a.id).not.toBe(b.id);
    } finally {
      delete c.randomUUID;
    }
  });

  it('names the package file extension for each type', () => {
    expect((['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] as const).map(attachmentExtension)).toEqual(['png', 'jpg', 'webp', 'pdf']);
  });

  it('returns held bytes and forgets them all on clear', async () => {
    const a = await describeAttachment(new Blob([PNG]), 'a.png');
    const store = new AttachmentStore();
    const blob = new Blob([PNG]);
    store.put(a, blob);
    expect(store.get(a)).toBe(blob);
    store.clear();
    expect(store.get(a)).toBeUndefined();
  });
});

describe('image thumbnails', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  afterEach(() => {
    delete g.createImageBitmap;
    delete g.OffscreenCanvas;
  });

  function fakeDecoder(width: number, height: number, o: { noContext?: boolean; fail?: boolean } = {}) {
    const rec = { closed: 0, canvas: [] as Array<[number, number]>, drawn: [] as Array<[number, number]>, type: '' };
    g.createImageBitmap = async () => {
      if (o.fail) throw new Error('damaged image');
      return { width, height, close: () => { rec.closed++; } };
    };
    g.OffscreenCanvas = class {
      constructor(w: number, h: number) { rec.canvas.push([w, h]); }
      getContext() { return o.noContext ? null : { drawImage: (_b: unknown, _x: number, _y: number, w: number, h: number) => rec.drawn.push([w, h]) }; }
      async convertToBlob(opts: { type: string }) { rec.type = opts.type; return new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: opts.type }); }
    };
    return rec;
  }

  it('is null where the browser has no image decoder', async () => {
    expect(await imageThumbnail(new Blob([PNG]))).toBeNull();
  });

  it('scales the longer side down to the limit as a JPEG and releases the decoded image', async () => {
    const rec = fakeDecoder(1280, 640);
    const out = await imageThumbnail(new Blob([PNG]));
    expect(out?.type).toBe('image/jpeg');
    expect(rec.canvas).toEqual([[THUMBNAIL_MAX_SIDE, THUMBNAIL_MAX_SIDE / 2]]);
    expect(rec.drawn).toEqual([[THUMBNAIL_MAX_SIDE, THUMBNAIL_MAX_SIDE / 2]]);
    expect(rec.closed).toBe(1);
  });

  it('keeps a small image at its own size', async () => {
    const rec = fakeDecoder(100, 40);
    await imageThumbnail(new Blob([PNG]));
    expect(rec.canvas).toEqual([[100, 40]]);
  });

  it('is null when no 2D context is available, and still releases the image', async () => {
    const rec = fakeDecoder(800, 800, { noContext: true });
    expect(await imageThumbnail(new Blob([PNG]))).toBeNull();
    expect(rec.closed).toBe(1);
  });

  it('is null for an image that cannot be decoded', async () => {
    const rec = fakeDecoder(0, 0, { fail: true });
    expect(await imageThumbnail(new Blob([PNG]))).toBeNull();
    expect(rec.closed).toBe(0);
  });
});
