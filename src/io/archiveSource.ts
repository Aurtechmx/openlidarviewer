/**
 * archiveSource.ts: the archive a scan was read from. A scan opened from
 * inside a .zip, .tar or .tar.gz is held as its own File (named by the inner
 * file, hashed over the inner file's bytes); this records the archive's name
 * beside it so reports and review packages can say where the bytes came from.
 */
const archives = new WeakMap<File, string>();

/** Record that `file` was read from inside the archive named `archiveName`. */
export function rememberArchiveName(file: File, archiveName: string): void {
  archives.set(file, archiveName);
}

/** The name of the archive `file` was read from, if it was read from one. */
export function archiveNameOf(file: File | null | undefined): string | undefined {
  return file ? archives.get(file) : undefined;
}

/** `scan.las, read from inside job.zip`, or the file name alone. */
export function readFromArchiveText(fileName: string, archiveName: string | undefined): string {
  return archiveName ? `${fileName}, read from inside ${archiveName}` : fileName;
}
