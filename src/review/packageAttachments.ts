/**
 * packageAttachments.ts: turn the attachments on chosen findings into package files.
 *
 * Each file is read from the session's attachment store and checked against
 * the SHA-256 recorded when it was attached. A file attached to two findings
 * is packaged once. A file whose bytes are not held, or no longer match, is
 * left out and reported by name so the author can attach it again.
 */
import type { Annotation } from '../render/annotate/types';
import { attachmentExtension, type AttachmentRef } from '../model/annotationAttachments';
import type { PackageFile } from './buildPackage';
import { sha256OfBytes } from '../io/heavy/sha256OfBytes';

export interface MissingAttachment {
  readonly findingId: string;
  readonly findingTitle: string;
  readonly name: string;
  readonly reason: 'not-held' | 'changed';
}

export interface AttachmentPlan {
  readonly files: PackageFile[];
  /** Package paths per annotation id, in the annotation's order. */
  readonly byFinding: ReadonlyMap<string, readonly string[]>;
  readonly missing: readonly MissingAttachment[];
}

/** ASCII file-name stem for a package path; the original name travels as the display name. */
export function attachmentSlug(name: string): string {
  const stem = name.replace(/\.[^.]{1,8}$/, '');
  const ascii = stem
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // Past 60 characters, end at the last word break so no word is cut short.
  const head = ascii.slice(0, 61);
  const brk = head.lastIndexOf('-');
  const short = ascii.length <= 60 ? ascii : brk >= 20 ? head.slice(0, brk) : ascii.slice(0, 60).replace(/-+$/g, '');
  return short.length > 0 ? short : 'file';
}

export async function planAttachmentFiles(
  findings: readonly Annotation[],
  blobOf: (ref: AttachmentRef) => Blob | undefined,
  signal?: AbortSignal,
): Promise<AttachmentPlan> {
  const files: PackageFile[] = [];
  const pathBySha = new Map<string, string>();
  const byFinding = new Map<string, string[]>();
  const missing: MissingAttachment[] = [];
  for (const f of findings) {
    const paths: string[] = [];
    for (const ref of f.attachments ?? []) {
      signal?.throwIfAborted();
      const known = pathBySha.get(ref.sha256);
      if (known) {
        if (!paths.includes(known)) paths.push(known);
        continue;
      }
      const blob = blobOf(ref);
      if (!blob) {
        missing.push({ findingId: f.id, findingTitle: f.title, name: ref.name, reason: 'not-held' });
        continue;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.length !== ref.bytes || (await sha256OfBytes(bytes)) !== ref.sha256) {
        missing.push({ findingId: f.id, findingTitle: f.title, name: ref.name, reason: 'changed' });
        continue;
      }
      const path = `attachments/${files.length + 1}-${attachmentSlug(ref.name)}.${attachmentExtension(ref.mediaType)}`;
      files.push({ path, type: 'attachment', mediaType: ref.mediaType, bytes, name: ref.name });
      pathBySha.set(ref.sha256, path);
      paths.push(path);
    }
    byFinding.set(f.id, paths);
  }
  return { files, byFinding, missing };
}
