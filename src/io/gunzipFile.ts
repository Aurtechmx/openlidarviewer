/**
 * gunzipFile.ts: open a gzip-compressed LAS (`.las.gz`, as the Compress export
 * writes) as the LAS or LAZ file it holds, and a gzip-compressed tar
 * (`.tar.gz`, `.tgz`) as the tar archive it holds.
 *
 * The gzip magic bytes (1f 8b) decide, not the name. The file is decompressed
 * with the browser's DecompressionStream and held whole, so it is refused past
 * the whole-file limit. Only a LAS, LAZ or tar inside is opened; the tar goes
 * on to untarScan.ts, which opens the one scan it holds. A ZIP or any other
 * file inside a gzip is refused.
 */
import { LoadError } from './loadErrors';
import { MAX_WHOLE_FILE_BYTES } from './loadPlan';
import { isGzipHead, isTarHead } from './gzipMagic';

export { isGzipHead };

/** The refusal for a gzip file that holds something other than LAS, LAZ or tar. */
export const GZIP_NOT_LAS = 'This gzip file does not hold a LAS, LAZ or tar file. Only a .las.gz or .tar.gz is opened; extract other compressed files first.';

/** The refusal for a .las.gz or .tar.gz whose inner file is past the whole-file limit. */
export function gzipTooLargeMessage(maxBytes: number, inner: 'las' | 'tar' = 'las'): string {
  return inner === 'tar'
    ? `The tar archive inside this .tar.gz is larger than ${formatMiB(maxBytes)}, the most a compressed file can be opened at. Extract the scan and open it, which streams from disk.`
    : `The LAS inside this .las.gz is larger than ${formatMiB(maxBytes)}, the most a compressed file can be opened at. Extract it and open the LAS file, which streams from disk.`;
}

function formatMiB(bytes: number): string {
  return bytes >= 1024 * 1024 * 1024 ? `${bytes / (1024 * 1024 * 1024)} GiB` : `${Math.round(bytes / 1024)} KiB`;
}

/** The bytes read before the inner file is judged: one tar header. */
const HEAD_BYTES = 512;

/**
 * `site.las.gz` becomes `site.las`; a `.gz` with no inner extension becomes LAS.
 * A tar is named `site.tar` from `site.tar.gz`, `site.tgz`, `site.gz` or a
 * misnamed `site.las.gz`.
 */
function innerName(name: string, inner: 'las' | 'tar'): string {
  if (inner === 'tar') {
    const bare = name.replace(/\.tgz$/i, '').replace(/\.(gz|gzip)$/i, '').replace(/\.(las|laz)$/i, '');
    return /\.tar$/i.test(bare) ? bare : `${bare}.tar`;
  }
  const bare = name.replace(/\.(gz|gzip)$/i, '');
  return /\.(las|laz)$/i.test(bare) ? bare : `${bare}.las`;
}

function classify(head: Uint8Array): 'las' | 'tar' | null {
  if (isLasMagic(head)) return 'las';
  if (isTarHead(head.slice().buffer)) return 'tar';
  return null;
}

async function headOf(parts: readonly Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await new Blob([...parts] as BlobPart[]).slice(0, HEAD_BYTES).arrayBuffer());
}

/**
 * The file a gzip holds when `file` is gzip, otherwise `file` itself. Refuses
 * a gzip that does not hold LAS, LAZ or tar, that is damaged, or that
 * decompresses past `maxBytes`.
 */
export async function gunzipIfGzip(
  file: File,
  opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<File> {
  if (!isGzipHead(await file.slice(0, 2).arrayBuffer())) return file;
  const maxBytes = opts.maxBytes ?? MAX_WHOLE_FILE_BYTES;
  if (typeof DecompressionStream === 'undefined') {
    throw new LoadError('unsupported-format', 'This browser cannot decompress a gzip file. Extract the scan and open it.', undefined, { userFacing: true });
  }
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  let inner: 'las' | 'tar' | null = null;
  try {
    for (;;) {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      parts.push(value);
      if (inner === null && total >= HEAD_BYTES) {
        inner = classify(await headOf(parts));
        if (inner === null) throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
      }
      if (total > maxBytes) {
        const known = inner ?? classify(await headOf(parts)) ?? 'las';
        throw new LoadError('memory-constraint', gzipTooLargeMessage(maxBytes, known), undefined, { userFacing: true });
      }
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    if (err instanceof LoadError || (opts.signal?.aborted ?? false)) throw err;
    throw new LoadError('malformed-file', 'This gzip file is damaged and cannot be decompressed.', undefined, { cause: err, userFacing: true });
  }
  // A file shorter than one tar header can still be a LAS.
  if (inner === null && parts.length > 0) inner = classify(await headOf(parts));
  if (inner === null) throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
  return new File(parts as BlobPart[], innerName(file.name, inner), { lastModified: file.lastModified });
}

function isLasMagic(b: Uint8Array): boolean {
  return b.byteLength >= 4 && b[0] === 0x4c && b[1] === 0x41 && b[2] === 0x53 && b[3] === 0x46;
}
