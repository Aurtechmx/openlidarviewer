/**
 * packageContents.ts: what a review package holds, stated for the author
 * before it is downloaded.
 *
 * Pure: no DOM.
 */
import type { InspectionSession } from '../io/session';
import type { ReviewArtifact, ReviewManifest } from './packageManifest';

/** What a session can hold beyond what every session does. */
export interface SessionHoldings {
  /** Names of the job details that are set. */
  readonly jobDetails: readonly string[];
  readonly flightPath: { readonly name: string; readonly positionCount: number } | null;
  /** Scans whose class changes it holds. */
  readonly classChanges: number;
  /** Streamed scans whose web address it holds. */
  readonly streamAddresses: number;
  /** Whether a profile holds text written for its drawing. */
  readonly drawingWords: boolean;
}

export function sessionHoldings(s: Pick<InspectionSession, 'job' | 'flightPath' | 'classChanges' | 'scanSummary' | 'sourceCredits' | 'measurements'>): SessionHoldings {
  const addresses = [s.scanSummary?.sourceAddress, ...(s.sourceCredits ?? []).map((c) => c.address)];
  return {
    jobDetails: Object.keys(s.job ?? {}),
    flightPath: s.flightPath ? { name: s.flightPath.name, positionCount: s.flightPath.runs.reduce((n, r) => n + r.length / 3, 0) } : null,
    classChanges: s.classChanges?.layers.length ?? 0,
    streamAddresses: new Set(addresses.filter((a) => a !== undefined && /^https?:/i.test(a))).size,
    drawingWords: s.measurements.some((m) => m.sheet !== undefined),
  };
}

/** "a, b and c". */
export const listed = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

export const positionsText = (n: number): string => `${n.toLocaleString('en-US')} ${n === 1 ? 'position' : 'positions'}`;

/** One sentence, with a space before it, for what {@link SessionHoldings} names, or nothing. */
export function alsoHolds(h: SessionHoldings | undefined): string {
  if (!h) return '';
  const parts = [
    ...(h.jobDetails.length > 0 ? [`the job details (${listed(h.jobDetails)})`] : []),
    ...(h.flightPath ? [`the flight path ${h.flightPath.name} with its ${positionsText(h.flightPath.positionCount)}`] : []),
    ...(h.classChanges > 0 ? [`the class changes of ${h.classChanges === 1 ? '1 scan' : `${h.classChanges} scans`}`] : []),
    ...(h.streamAddresses > 0 ? [h.streamAddresses === 1 ? 'the address of a streamed scan' : `the addresses of ${h.streamAddresses} streamed scans`] : []),
    ...(h.drawingWords ? ['the titles, notes and issues written for profile drawings'] : []),
  ];
  return parts.length > 0 ? ` It also holds ${listed(parts)}.` : '';
}

/** Told to the author about a scan whose whole-file SHA-256 the package does not record. `copy` names the file the recipient opens. */
export const uncheckedCopyText = (copy = 'their own copy'): string => `The recipient opens ${copy}, which cannot be checked against the package and opens as it is.`;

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
  replay: 'Terrain replay input',
};

/** One line for each file, with a total for the comparison files, then the notes and dates the manifest carries. */
export function packageContentLines(m: ReviewManifest, session?: SessionHoldings): string[] {
  const out: string[] = [];
  const scanName = new Map(m.sources.map((s) => [s.path, s.name]));
  const comparison = m.artifacts.filter((a) => a.type === 'comparison');
  for (const a of m.artifacts) {
    if (a.type === 'comparison') continue;
    if (a.type === 'session') {
      out.push(`Saved session (${fileSize(a.bytes)}): positions of findings and measurements, layer and scan file names, camera and display settings, and the dates each finding was made and changed.${alsoHolds(session)}`);
      continue;
    }
    const name = a.name ?? scanName.get(a.path) ?? a.path.split('/').pop() ?? a.path;
    out.push(`${FILE_LABEL[a.type]}: ${name} (${fileSize(a.bytes)})`);
  }
  const files = comparison.length === 1 ? '1 file' : `${comparison.length} files`;
  if (comparison.length > 0) out.push(`Comparison: ${files} (${fileSize(comparison.reduce((n, a) => n + a.bytes, 0))}), with the acquisition dates you gave and the days read from the points.`);
  for (const a of comparison) out.push(`Comparison file: ${a.name ?? a.path.split('/').pop() ?? a.path} (${fileSize(a.bytes)})`);
  if (m.replay) out.push(`The coordinates and classes of ${m.replay.rows.toLocaleString('en-US')} points of ${m.sources.find((s) => s.id === m.replay!.sourceId)?.name ?? 'a scan'}, which give the location of the area.`);
  const notes = m.findings.filter((f) => f.note).length;
  if (notes > 0) out.push(`Notes on ${notes} ${notes === 1 ? 'finding' : 'findings'}.`);
  const remote = m.sources.filter((s) => s.remote).map((s) => s.remote!.address);
  if (remote.length > 0) out.push(`Web addresses of scans: ${remote.join(', ')}`);
  out.push('The date the package was made.');
  return out;
}
