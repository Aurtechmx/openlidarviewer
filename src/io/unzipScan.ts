/**
 * unzipScan.ts: open the one LAS, LAZ or COPC file a .zip holds.
 *
 * Directory entries and macOS metadata (`__MACOSX/`, `._` files, `.DS_Store`)
 * are ignored. A stored entry opens as a slice of the archive, so it streams
 * from disk like the file itself, including one over 4 GiB in a ZIP64 archive.
 * A deflated entry is unpacked in memory up to the whole-file limit and into
 * browser storage past it, as a .las.gz is; it is refused where storage is not
 * available. The opened File is named by the inner file and holds only its
 * bytes, so its digest is the inner file's; the archive's name is recorded
 * beside it (archiveSource.ts).
 */
import type { LoadError } from './loadErrors';
import { MAX_WHOLE_FILE_BYTES } from './loadPlan';
import { DEFAULT_ZIP_READ_LIMITS, readZipDirectory, readZipEntry, zipEntryBlob, zipPackedBlob, ZipReadError, type ZipDirEntry, type ZipReadLimits } from './zipRead';
import { rememberArchiveName } from './archiveSource';
import type { StoreScan } from './storedScans';
import { displayEntryName } from '../export/safeText';
import { archiveRefusal as refuse, isArchiveMetadata as isMetadata, pickOneScan, scanFileName } from './archivePick';

const REVIEW_MANIFEST = 'review.json';

/** The refusal for a deflated scan past the in-memory limit. */
export function zipScanTooLargeMessage(name: string, maxBytes: number): string {
  return `"${displayEntryName(name)}" in this ZIP is compressed and larger than ${formatSize(maxBytes)}, the most a compressed file can be opened at. Extract it and open the file, which streams from disk.`;
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 * 1024 ? `${bytes / (1024 * 1024 * 1024)} GiB` : `${Math.round(bytes / 1024)} KiB`;
}

function fromZipError(e: ZipReadError): LoadError {
  const name = e.entry === null ? 'A file' : `"${displayEntryName(e.entry)}"`;
  switch (e.code) {
    case 'encrypted': return refuse(`${name} in this ZIP is encrypted. Extract it and open the file.`, 'unsupported-format', e);
    case 'method': return refuse(`${name} in this ZIP uses a compression method OLV does not read. Only stored and deflated files are opened; extract it and open the file.`, 'unsupported-format', e);
    case 'not-zip': return refuse('This file is named .zip but is not a readable ZIP archive.', 'malformed-file', e);
    default: return refuse(`This ZIP cannot be read: ${e.message}`, e.code === 'unsupported' ? 'unsupported-format' : 'malformed-file', e);
  }
}

/**
 * Read limits for a zipped scan. The total unpacked size is not capped at
 * 4 GiB: a stored entry is a slice of the archive, so it cannot be larger than
 * the archive, and a deflated entry is capped at `maxBytes` and by the ratio
 * in memory, and by scanUnpack.ts in storage.
 */
export function zipScanReadLimits(maxBytes: number): ZipReadLimits {
  return { ...DEFAULT_ZIP_READ_LIMITS, maxEntryBytes: maxBytes, maxTotalBytes: Number.MAX_SAFE_INTEGER };
}

/**
 * The one scan `file` (a ZIP) holds, as a File named by the inner file.
 * Refuses an archive with no scan, more than one, a review package, an entry
 * it cannot read, or a deflated scan past `maxBytes` that `store` does not
 * unpack.
 */
export async function scanFromZip(file: File, opts: { maxBytes?: number; store?: StoreScan } = {}): Promise<File> {
  const maxBytes = opts.maxBytes ?? MAX_WHOLE_FILE_BYTES;
  const limits = zipScanReadLimits(maxBytes);
  let entries: ZipDirEntry[];
  try {
    entries = await readZipDirectory(file, limits);
  } catch (e) {
    throw e instanceof ZipReadError ? fromZipError(e) : e;
  }
  const files = entries.filter((e) => !isMetadata(e.name));
  if (files.some((e) => e.name === REVIEW_MANIFEST)) {
    throw refuse('This ZIP is a review package. Rename it to end in .olvreview and open it.');
  }
  const entry = pickOneScan(files, 'ZIP');
  const name = scanFileName(entry.name);
  let inner: File;
  try {
    if (entry.method === 8 && entry.size > maxBytes) {
      const stored = await opts.store?.({ kind: 'zip', packed: await zipPackedBlob(file, entry), name, size: entry.size, crc: entry.crc }, file.lastModified);
      if (!stored) throw refuse(zipScanTooLargeMessage(name, maxBytes), 'memory-constraint');
      rememberArchiveName(stored, file.name);
      return stored;
    }
    const part: BlobPart = entry.method === 0 ? await zipEntryBlob(file, entry) : (await readZipEntry(file, entry, limits)) as BlobPart;
    inner = new File([part], name, { lastModified: file.lastModified });
  } catch (e) {
    throw e instanceof ZipReadError ? fromZipError(e) : e;
  }
  rememberArchiveName(inner, file.name);
  return inner;
}
