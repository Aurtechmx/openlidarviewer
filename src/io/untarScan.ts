/**
 * untarScan.ts: open the one LAS, LAZ or COPC file a tar archive holds.
 *
 * Tar entries are stored uncompressed, so a scan in a .tar opens as a slice of
 * the archive. A .tar.gz is read once as it decompresses (gunzipFile.ts):
 * every header is checked, the bytes of the first scan are kept and the bytes
 * of every other entry are dropped, so only the scan stays in memory. The
 * rule for which file opens is the ZIP rule (archivePick.ts): exactly one
 * scan, metadata and directories ignored. Links, devices and FIFOs are
 * ignored too, unless one is named as a scan, which is refused: its data is
 * not in the archive. The opened File is named by the inner file and holds
 * only its bytes; the archive's name is recorded beside it (archiveSource.ts).
 */
import type { LoadError } from './loadErrors';
import { displayEntryName } from '../export/safeText';
import { rememberArchiveName } from './archiveSource';
import { archiveBaseName, archiveRefusal, isArchiveMetadata, isScanName, pickOneScan } from './archivePick';
import { DEFAULT_TAR_READ_LIMITS, notRegularError, readTarEntries, readTarStream, tarEntryBlob, TarReadError, type TarEntry, type TarReadLimits, type TarStreamRead } from './tarRead';
import { GzipTarStream } from './gunzipFile';

function fromTarError(e: TarReadError): LoadError {
  switch (e.code) {
    case 'not-tar': return archiveRefusal('This file is not a readable tar archive.', 'malformed-file', e);
    case 'unsupported': return archiveRefusal(`${e.message} Extract the scan and open it.`, 'unsupported-format', e);
    default: return archiveRefusal(`This tar archive cannot be read: ${e.message}`, 'malformed-file', e);
  }
}

/**
 * The one scan `file` (a tar archive) holds, as a File named by the inner
 * file. Refuses an archive with no scan, more than one, a scan that is a
 * link, device or FIFO, or a header or entry it cannot read. `archiveName` is
 * the name recorded as the source; it defaults to `file.name`. `signal` stops
 * the header walk; an aborted walk rejects with the signal's reason.
 */
export async function scanFromTar(
  file: File,
  opts: { archiveName?: string; limits?: TarReadLimits; signal?: AbortSignal } = {},
): Promise<File> {
  let entries: TarEntry[];
  try {
    entries = await readTarEntries(file, opts.limits ?? DEFAULT_TAR_READ_LIMITS, opts.signal);
  } catch (e) {
    throw e instanceof TarReadError ? fromTarError(e) : e;
  }
  const entry = pickScanEntry(entries);
  const inner = new File([tarEntryBlob(file, entry)], archiveBaseName(entry.name), { lastModified: file.lastModified });
  rememberArchiveName(inner, opts.archiveName ?? file.name);
  return inner;
}

/** The one regular scan among `entries`, by the archivePick.ts rule. */
function pickScanEntry(entries: readonly TarEntry[]): TarEntry {
  const notRegularScan = entries.find((e) => (e.kind === 'link' || e.kind === 'special') && isScanName(e.name) && !isArchiveMetadata(e.name));
  if (notRegularScan) throw fromTarError(notRegularError(notRegularScan));
  const files = entries.filter((e) => e.kind === 'file' && !isArchiveMetadata(e.name));
  return pickOneScan(files, 'tar archive');
}

/**
 * The one scan the gzip-compressed tar `file` holds, as a File named by the
 * inner file that holds only the scan's bytes. The tar is read once as it
 * decompresses, with the checks and refusals of scanFromTar; the gzip stream
 * is read to its end, so a damaged gzip, or a tar that decompresses past
 * `maxBytes` (the whole-file limit by default), is refused. `archiveName`
 * defaults to `file.name`. `signal` stops the read; an aborted read rejects
 * with the signal's reason.
 */
export async function scanFromTarGz(
  file: File,
  opts: { archiveName?: string; limits?: TarReadLimits; maxBytes?: number; signal?: AbortSignal } = {},
): Promise<File> {
  const stream = new GzipTarStream(file, opts.maxBytes, opts.signal);
  let read: TarStreamRead;
  // Only the first scan's bytes are kept: an archive with a second scan is refused below.
  let scanKept = false;
  const keep = (e: TarEntry): boolean => {
    if (scanKept || !isScanName(e.name) || isArchiveMetadata(e.name)) return false;
    scanKept = true;
    return true;
  };
  try {
    read = await readTarStream(stream, { limits: opts.limits ?? DEFAULT_TAR_READ_LIMITS, signal: opts.signal, keep });
    await stream.drain();
  } catch (e) {
    stream.cancel();
    throw e instanceof TarReadError ? fromTarError(e) : e;
  }
  const entry = pickScanEntry(read.entries);
  const parts = read.kept.get(entry);
  if (!parts) throw new Error(`The bytes of "${displayEntryName(entry.name)}" were not kept from the tar archive.`);
  const inner = new File(parts as BlobPart[], archiveBaseName(entry.name), { lastModified: file.lastModified });
  rememberArchiveName(inner, opts.archiveName ?? file.name);
  return inner;
}
