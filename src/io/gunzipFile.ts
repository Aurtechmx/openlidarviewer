/**
 * gunzipFile.ts: open a gzip-compressed LAS (`.las.gz`, as the Compress export
 * writes) as the LAS or LAZ file it holds.
 *
 * The gzip magic bytes (1f 8b) decide, not the name. The file is decompressed
 * with the browser's DecompressionStream and held whole, so it is refused past
 * the whole-file limit. Only a LAS or LAZ inside is opened; an archive (zip,
 * tar) is not unpacked.
 */
import { LoadError } from './loadErrors';
import { MAX_WHOLE_FILE_BYTES } from './loadPlan';
import { isGzipHead } from './gzipMagic';

export { isGzipHead };

/** The refusal for a gzip file that holds something other than LAS or LAZ. */
export const GZIP_NOT_LAS = 'This gzip file does not hold a LAS or LAZ file. Only a .las.gz is opened; extract other compressed files first.';

/** The refusal for a .las.gz whose LAS is past the whole-file limit. */
export function gzipTooLargeMessage(maxBytes: number): string {
  return `The LAS inside this .las.gz is larger than ${formatMiB(maxBytes)}, the most a compressed file can be opened at. Extract it and open the LAS file, which streams from disk.`;
}

function formatMiB(bytes: number): string {
  return bytes >= 1024 * 1024 * 1024 ? `${bytes / (1024 * 1024 * 1024)} GiB` : `${Math.round(bytes / 1024)} KiB`;
}

/** `site.las.gz` becomes `site.las`; a `.gz` with no inner extension becomes LAS. */
function innerName(name: string): string {
  const bare = name.replace(/\.(gz|gzip)$/i, '');
  return /\.(las|laz)$/i.test(bare) ? bare : `${bare}.las`;
}

/**
 * The file a gzip holds when `file` is gzip, otherwise `file` itself. Refuses
 * a gzip that does not hold LAS or LAZ, that is damaged, or that decompresses
 * past `maxBytes`.
 */
export async function gunzipIfGzip(
  file: File,
  opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<File> {
  if (!isGzipHead(await file.slice(0, 2).arrayBuffer())) return file;
  const maxBytes = opts.maxBytes ?? MAX_WHOLE_FILE_BYTES;
  if (typeof DecompressionStream === 'undefined') {
    throw new LoadError('unsupported-format', 'This browser cannot decompress a .las.gz. Extract the LAS and open it.', undefined, { userFacing: true });
  }
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new LoadError('memory-constraint', gzipTooLargeMessage(maxBytes), undefined, { userFacing: true });
      if (parts.length === 0 && value.byteLength >= 4 && !isLasMagic(value)) {
        throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
      }
      parts.push(value);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    if (err instanceof LoadError || (opts.signal?.aborted ?? false)) throw err;
    throw new LoadError('malformed-file', 'This .las.gz is damaged and cannot be decompressed.', undefined, { cause: err, userFacing: true });
  }
  const head = parts.length > 0 ? new Uint8Array(await new Blob(parts.slice(0, 4) as BlobPart[]).slice(0, 4).arrayBuffer()) : null;
  if (!head || !isLasMagic(head)) throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
  return new File(parts as BlobPart[], innerName(file.name), { lastModified: file.lastModified });
}

function isLasMagic(b: Uint8Array): boolean {
  return b.byteLength >= 4 && b[0] === 0x4c && b[1] === 0x41 && b[2] === 0x53 && b[3] === 0x46;
}
