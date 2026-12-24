/**
 * packageContents.ts: what a review package holds, stated for the author
 * before it is downloaded.
 *
 * Pure: no DOM.
 */
import type { ReviewArtifact, ReviewManifest } from './packageManifest';

/** A caution the author reads before sharing a package. */
export const SHARING_CAUTION = 'Anyone who has the file can read all of it. Check the notes, file names, attachments and pictures for anything private before you send it.';

export function fileSize(bytes: number): string {
  if (bytes < 100 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('en-US')} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString('en-US', { maximumFractionDigits: 1 })} MB`;
}

const FILE_LABEL: Readonly<Record<Exclude<ReviewArtifact['type'], 'session' | 'comparison'>, string>> = {
  report: 'Report',
  thumbnail: 'Picture',
  attachment: 'Attachment',
  source: 'Scan',
  image: 'Image layer',
  analysis: 'Analysis record',
};

/** One line for each file, with a total for the comparison files, then the notes and dates the manifest carries. */
export function packageContentLines(m: ReviewManifest): string[] {
  const out: string[] = [];
  const scanName = new Map(m.sources.map((s) => [s.path, s.name]));
  const comparison = m.artifacts.filter((a) => a.type === 'comparison');
  for (const a of m.artifacts) {
    if (a.type === 'comparison') continue;
    if (a.type === 'session') {
      out.push(`Saved session (${fileSize(a.bytes)}): positions of findings and measurements, layer and scan file names, camera and display settings, and the dates each finding was made and changed.`);
      continue;
    }
    const name = a.name ?? scanName.get(a.path) ?? a.path.split('/').pop() ?? a.path;
    out.push(`${FILE_LABEL[a.type]}: ${name} (${fileSize(a.bytes)})`);
  }
  const files = comparison.length === 1 ? '1 file' : `${comparison.length} files`;
  if (comparison.length > 0) out.push(`Comparison: ${files} (${fileSize(comparison.reduce((n, a) => n + a.bytes, 0))}), with the acquisition dates you gave and the days read from the points.`);
  for (const a of comparison) out.push(`Comparison file: ${a.name ?? a.path.split('/').pop() ?? a.path} (${fileSize(a.bytes)})`);
  const notes = m.findings.filter((f) => f.note).length;
  if (notes > 0) out.push(`Notes on ${notes} ${notes === 1 ? 'finding' : 'findings'}.`);
  const remote = m.sources.filter((s) => s.remote).map((s) => s.remote!.address);
  if (remote.length > 0) out.push(`Web addresses of scans: ${remote.join(', ')}`);
  out.push('The date the package was made.');
  return out;
}
