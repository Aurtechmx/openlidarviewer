/**
 * attachments.ts: photos and PDFs attached to an annotation.
 *
 * An annotation carries references only: name, type, size and SHA-256. The
 * bytes stay in an {@link AttachmentStore} for the session and travel inside a
 * review package. A session saved to `.olvsession` keeps the references, so a
 * reopened session lists each attachment by name and marks it unavailable
 * until the file is attached again or the session is opened from a package.
 *
 * The type is read from the file's first bytes, never from its name, and only
 * PNG, JPEG, WebP and PDF are accepted.
 */

export type AttachmentMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'application/pdf';

export interface AttachmentRef {
  /** Stable id, unique within the session. */
  readonly id: string;
  /** File name as attached, shown to the reader. */
  readonly name: string;
  readonly mediaType: AttachmentMediaType;
  readonly bytes: number;
  /** Lower-case hex SHA-256 of the bytes. */
  readonly sha256: string;
}

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_ANNOTATION = 20;
export const MAX_ATTACHMENT_NAME_CHARS = 200;

export class AttachmentRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentRefusal';
  }
}

/** The media type the leading bytes declare, or null for anything else. */
export function sniffAttachmentType(head: Uint8Array): AttachmentMediaType | null {
  const at = (i: number, bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  if (at(0, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

/** File-name extension that matches a media type, for package paths. */
export function attachmentExtension(t: AttachmentMediaType): string {
  return t === 'image/png' ? 'png' : t === 'image/jpeg' ? 'jpg' : t === 'image/webp' ? 'webp' : 'pdf';
}

async function sha256Hex(blob: Blob): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

function freshId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return `att_${c.randomUUID()}`;
  const b = new Uint32Array(2);
  c.getRandomValues(b);
  return `att_${b[0]!.toString(36)}${b[1]!.toString(36)}`;
}

/** Clean a file name for display and package paths: no folders, no control characters. */
export function cleanAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const cut = clean.length > MAX_ATTACHMENT_NAME_CHARS ? clean.slice(0, MAX_ATTACHMENT_NAME_CHARS) : clean;
  return cut.length > 0 ? cut : 'attachment';
}

/** Check a file and describe it. Refuses an unsupported type, an empty file or one over the size limit. */
export async function describeAttachment(file: Blob, name: string): Promise<AttachmentRef> {
  if (file.size === 0) throw new AttachmentRefusal(`${cleanAttachmentName(name)} is empty.`);
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentRefusal(`${cleanAttachmentName(name)} is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MiB.`);
  }
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const mediaType = sniffAttachmentType(head);
  if (!mediaType) throw new AttachmentRefusal(`${cleanAttachmentName(name)} is not a PNG, JPEG, WebP or PDF file.`);
  return { id: freshId(), name: cleanAttachmentName(name), mediaType, bytes: file.size, sha256: await sha256Hex(file) };
}

/** Add references to a list, refusing past the per-annotation limit and skipping exact duplicates. */
export function withAttachments(list: readonly AttachmentRef[] | undefined, add: readonly AttachmentRef[]): AttachmentRef[] {
  const out = [...(list ?? [])];
  for (const a of add) {
    if (out.some((x) => x.sha256 === a.sha256)) continue;
    if (out.length >= MAX_ATTACHMENTS_PER_ANNOTATION) {
      throw new AttachmentRefusal(`An annotation holds at most ${MAX_ATTACHMENTS_PER_ANNOTATION} attachments.`);
    }
    out.push(a);
  }
  return out;
}

const SHA_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const TYPES: readonly AttachmentMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

/** Read references from a saved session. Malformed entries are dropped; a list that is not an array is empty. */
export function parseAttachmentRefs(v: unknown): AttachmentRef[] {
  if (!Array.isArray(v)) return [];
  const out: AttachmentRef[] = [];
  const seen = new Set<string>();
  for (const item of v.slice(0, MAX_ATTACHMENTS_PER_ANNOTATION)) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || seen.has(r.id)) continue;
    if (typeof r.sha256 !== 'string' || !SHA_RE.test(r.sha256)) continue;
    if (typeof r.mediaType !== 'string' || !TYPES.includes(r.mediaType as AttachmentMediaType)) continue;
    if (typeof r.bytes !== 'number' || !Number.isInteger(r.bytes) || r.bytes <= 0 || r.bytes > MAX_ATTACHMENT_BYTES) continue;
    if (typeof r.name !== 'string') continue;
    seen.add(r.id);
    out.push({ id: r.id, name: cleanAttachmentName(r.name), mediaType: r.mediaType as AttachmentMediaType, bytes: r.bytes, sha256: r.sha256 });
  }
  return out;
}

/** Attachment bytes held for the session, keyed by SHA-256 so one file attached twice is stored once. */
export class AttachmentStore {
  private readonly blobs = new Map<string, Blob>();

  put(ref: AttachmentRef, blob: Blob): void {
    if (blob.size !== ref.bytes) throw new AttachmentRefusal(`${ref.name} changed size since it was attached.`);
    this.blobs.set(ref.sha256, blob);
  }

  get(ref: AttachmentRef): Blob | undefined {
    return this.blobs.get(ref.sha256);
  }

  has(ref: AttachmentRef): boolean {
    return this.blobs.has(ref.sha256);
  }

  /** Drop bytes no annotation still references. */
  retainOnly(refs: Iterable<AttachmentRef>): void {
    const keep = new Set<string>();
    for (const r of refs) keep.add(r.sha256);
    for (const k of [...this.blobs.keys()]) if (!keep.has(k)) this.blobs.delete(k);
  }

  clear(): void {
    this.blobs.clear();
  }
}

export const THUMBNAIL_MAX_SIDE = 320;

/**
 * A small JPEG preview of an image attachment, or null where the browser cannot
 * decode it here (no `createImageBitmap` or `OffscreenCanvas`, or a damaged file).
 */
export async function imageThumbnail(blob: Blob, maxSide = THUMBNAIL_MAX_SIDE): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return null;
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k));
    const h = Math.max(1, Math.round(bmp.height * k));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, w, h);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}
