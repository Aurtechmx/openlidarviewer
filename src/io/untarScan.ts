/**
 * untarScan.ts: open the one LAS, LAZ or COPC file a tar archive holds.
 *
 * A .tar.gz reaches here after gunzipFile.ts has unpacked it under the
 * whole-file limit. Tar entries are stored uncompressed, so the scan opens as
 * a slice of the archive. The rule for which file opens is the ZIP rule
 * (archivePick.ts): exactly one scan, metadata and directories ignored.
 * Links, devices and FIFOs are ignored too, unless one is named as a scan,
 * which is refused: its data is not in the archive. The opened File is named
 * by the inner file and holds only its bytes; the archive's name is recorded
 * beside it (archiveSource.ts).
 */
import type { LoadError } from './loadErrors';
import { rememberArchiveName } from './archiveSource';
import { archiveBaseName, archiveRefusal, isArchiveMetadata, isScanName, pickOneScan } from './archivePick';
import { DEFAULT_TAR_READ_LIMITS, notRegularError, readTarEntries, tarEntryBlob, TarReadError, type TarEntry, type TarReadLimits } from './tarRead';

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
 * the name recorded as the source; it defaults to `file.name` and is the
 * .tar.gz name when the tar was unpacked from one. `signal` stops the header
 * walk; an aborted walk rejects with the signal's reason.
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
  const notRegularScan = entries.find((e) => (e.kind === 'link' || e.kind === 'special') && isScanName(e.name) && !isArchiveMetadata(e.name));
  if (notRegularScan) throw fromTarError(notRegularError(notRegularScan));
  const files = entries.filter((e) => e.kind === 'file' && !isArchiveMetadata(e.name));
  const entry = pickOneScan(files, 'tar archive');
  const inner = new File([tarEntryBlob(file, entry)], archiveBaseName(entry.name), { lastModified: file.lastModified });
  rememberArchiveName(inner, opts.archiveName ?? file.name);
  return inner;
}
