/**
 * exportProvenanceLines.ts — the plain-text provenance lines shared by the
 * converter's XYZ / ASC / LAS writers and the measurement CSV sidecar.
 *
 * Each line names one fact a reader needs to trace an exported file back to
 * its source: the build that wrote it, the source file, the point basis and
 * whether the classification was edited in the app.
 *
 * The measurement CSV carries the same facts in a `<name>.provenance.txt`
 * sidecar: a CSV has no comment convention every parser honours, so the record
 * travels beside it rather than inside it.
 *
 * Pure data: no DOM, no I/O.
 */

import { singleLine } from './safeText';
import { CLASS_FRAME_REPLACED_TEXT, CLASS_ORIGIN_UNKNOWN_TEXT, CLEARED_CLASS_NOTE } from './clearedClassNote';
import { BUILD_IDENTITY, treeMarker, type BuildIdentity } from '../build/buildIdentity';
import { classificationDiffersFromSource } from './fullResClassGuard';
import { pointBasisLine } from './exportSummary';
import { truncatedBasisLine, truncationOf, type Truncation } from '../io/truncation';
import { crsOriginLine } from '../science/crsOrigin';
import { sourceSha256Text } from '../science/exportDigestRecord';
import { lightProvenance, type LightProvenanceInput } from './lightProvenance';

/** "Software: OpenLiDARViewer 0.7.0 (a1b2c3d)"; an unresolved commit is left out. */
export function softwareLine(id: Pick<BuildIdentity, 'version' | 'commit' | 'dirty'> = BUILD_IDENTITY): string {
  const hasCommit = id.commit.length > 0 && id.commit !== 'unknown';
  if (!hasCommit) return `Software: OpenLiDARViewer ${id.version}`;
  return `Software: OpenLiDARViewer ${id.version} (${id.commit}${treeMarker(id)})`;
}

/** "Source file: scan.las"; any directory part is stripped so no host path is written. */
export function sourceFileLine(name: string | null | undefined): string {
  const parts = (name ?? '').split(/[\\/]/);
  const base = parts[parts.length - 1];
  return `Source file: ${singleLine(base) || 'unknown'}`;
}

/**
 * "Classes edited in app: yes" or "... no"; when the export leaves the classes
 * out, the file has none to describe. Source codes of unknown origin (an
 * earlier build changed them without recording how) are never "no": the line
 * says the origin is unknown, and whether they were also edited since.
 */
export function classEditLine(edited: boolean, omitted = false, editedEarlier = false, originUnknown = false): string {
  if (omitted) return 'Classes edited in app: not applicable (classes omitted)';
  if (originUnknown) return `Classes edited in app: origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT})${edited || editedEarlier ? '; edited by hand since' : ''}`;
  // Codes reopened from an OpenLiDARViewer file that says they were edited by hand.
  if (!edited && editedEarlier) return 'Classes edited in app: yes, in an earlier session (as the source file records)';
  return `Classes edited in app: ${edited ? 'yes' : 'no'}`;
}

/** The derived-class facts of one cloud: its provenance and the run's mark. */
export interface DerivedClassFacts {
  readonly provenance: string;
  /** `methodRegistry` id@version of the classifier. */
  readonly method?: string;
  /** Fill unclassified: the producer classes were kept, only the gaps derived. */
  readonly filled?: boolean;
  /** The codes were derived before the coordinate system of the scan was changed. */
  readonly frameReplaced?: boolean;
}

/**
 * "Classes: derived by the viewer (heuristic, <method>), not survey-grade..."
 * for codes the viewer's classifier wrote, or "Classes: source classes cleared
 * in viewer..." for cleared ones, so a file that leaves the app still says
 * so. Null for source codes, or when the export leaves the classes out.
 */
export function derivedClassLine(f: DerivedClassFacts, omitted = false): string | null {
  if (!omitted && f.provenance === 'cleared') return `Classes: ${CLEARED_CLASS_NOTE}.`;
  if (omitted || f.provenance !== 'derived') return null;
  const by = `derived by the viewer (heuristic${f.method ? `, ${singleLine(f.method)}` : ''}), not survey-grade. Validate before use.${f.frameReplaced ? ` The codes are ${CLASS_FRAME_REPLACED_TEXT}.` : ''}`;
  return f.filled ? `Classes: producer classes kept; unclassified points ${by}` : `Classes: ${by}`;
}

/**
 * "Classes: origin unknown (...)" for source codes an earlier
 * OpenLiDARViewer build changed without recording how, so the file never
 * reads them as the producer's classes. Null otherwise, or when the export
 * leaves the classes out.
 */
export function unknownClassOriginLine(originUnknown: boolean, omitted = false): string | null {
  return originUnknown && !omitted ? `Classes: origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT})` : null;
}

/** The classification facts of one cloud, as the class-edit line reads them. */
export interface ClassEditFacts {
  readonly provenance: string;
  readonly editEpoch: number;
}

/** Whether the classes were edited in the app: an edit epoch above 0, or codes not from the source. */
export function classesEdited(f: ClassEditFacts): boolean {
  return classificationDiffersFromSource(f.provenance, f.editEpoch);
}

/** The fields of a loaded cloud the point-basis line reads. */
export interface PointBasisCloud {
  readonly pointCount: number;
  /** Decode stride the loader applied; above 1 means a strided display sample. */
  readonly loadStride?: number;
  readonly sourceDeclaredPointCount?: number;
  readonly declaredPointCount?: number;
  readonly metadata?: { readonly truncation?: Truncation } | null;
}

/**
 * The point-basis line for a loaded cloud.
 *
 * `reduced` is the caller's own record of whether the held points are a
 * display sample (true) or every record the file yields (false, e.g. a
 * full-resolution re-decode). Even then, a cloud holding fewer points than
 * its file declares is not called the full file. Null falls back to the cloud: a load stride
 * above 1, or a file that declares more points than the cloud holds.
 *
 * A truncated file (its body held fewer records than the header declares) is
 * never called a display sample on the count gap alone. It reads "truncated
 * file (n of N declared points read)", or, when the read points were also
 * sampled for display, names both with each count.
 */
export function pointBasisOfCloud(c: PointBasisCloud, reduced: boolean | null): string {
  const trunc = truncationOf(c);
  const declared = c.sourceDeclaredPointCount ?? c.declaredPointCount;
  if (trunc) {
    const sampled = reduced ?? ((c.loadStride ?? 1) > 1 || c.pointCount < trunc.read);
    return truncatedBasisLine(trunc, c.pointCount, sampled);
  }
  const larger = declared !== undefined && Number.isFinite(declared) && declared > c.pointCount ? declared : null;
  // "Full file" only when the cloud holds every declared point; a re-decode
  // that held fewer (a capped loader) reads as a sample with both counts.
  if (reduced === false && larger === null) return pointBasisLine(true, c.pointCount, null);
  const sampled = larger !== null || (reduced ?? (c.loadStride ?? 1) > 1);
  return sampled ? pointBasisLine(false, c.pointCount, larger) : pointBasisLine(true, c.pointCount, null);
}

/** The classification facts a figure's `olv:classification` PNG chunk reads. */
export interface FigureClassFacts {
  readonly provenance: 'source' | 'cleared' | 'derived' | 'unknown';
  readonly edited: boolean;
  /** Hand edits from an earlier session, as the file or the session records (`ClassMark.edited`). */
  readonly editedEarlier?: boolean;
  /** Fill unclassified: the producer classes were kept, only the gaps derived. */
  readonly filled?: boolean;
  /** `methodRegistry` id@version of the classifier behind derived codes. */
  readonly method?: string;
}

/**
 * The `olv:classification` chunk text for a figure captured in
 * classification colour: the same derived and edited-in-app wording the
 * LAS / XYZ / ASC provenance lines already state, joined into one fact. Null
 * for the producer's own, untouched codes, a fact plain enough to need no
 * chunk, mirroring {@link derivedClassLine}'s own silence on source codes.
 */
export function figureClassificationLine(f: FigureClassFacts): string | null {
  const originUnknown = f.provenance === 'unknown';
  const derived = derivedClassLine({ provenance: f.provenance, method: f.method, filled: f.filled });
  if (derived === null && !f.edited && f.editedEarlier !== true && !originUnknown) return null;
  const edit = classEditLine(f.edited, false, f.editedEarlier === true, originUnknown);
  return derived ? `${derived} ${edit}.` : `${edit}.`;
}

/** The scan facts the sidecar adds to the light provenance record. */
export interface MeasurementCsvBasis {
  /** "Point basis: ..." line for the scan the measurements were taken on. */
  readonly pointBasis: string;
  /** Classes edited in the app; null when not recorded (several scans, or none active). */
  readonly classesEdited: boolean | null;
  /** The scan's source codes are of unknown origin (`ClassMark.originUnknown`). */
  readonly classOriginUnknown?: boolean;
  /** The scan's codes were read from a file that says they were edited by hand (`ClassMark.edited`). */
  readonly classesEditedEarlier?: boolean;
  /** 'derived' when the scan's codes came from the viewer's heuristic classifier, 'cleared' when they were cleared; unset otherwise. */
  readonly classificationProvenance?: string;
  /** `methodRegistry` id@version of the classifier behind derived codes. */
  readonly derivedMethod?: string;
  /** Fill unclassified: the producer classes were kept, only the gaps derived. */
  readonly classFilled?: boolean;
  /** Full source file name when one scan is the source; else the record's basename is used. */
  readonly sourceName?: string | null;
}

/** The sidecar file name for a CSV: `a-measurements.csv` → `a-measurements.provenance.txt`. */
export function provenanceSidecarName(filename: string): string {
  return `${filename.replace(/\.[^./\\]+$/, '')}.provenance.txt`;
}

/** The sidecar text, one `Key: value` fact per line. */
export function measurementCsvProvenance(input: LightProvenanceInput, basis: MeasurementCsvBasis): string {
  const p = lightProvenance(input);
  const edited = basis.classesEdited === null
    ? 'Classes edited in app: not recorded'
    : classEditLine(basis.classesEdited, false, basis.classesEditedEarlier === true, basis.classOriginUnknown === true);
  // Derived codes say so, with the method, the same as the point-cloud exports.
  const derived = derivedClassLine({ provenance: basis.classificationProvenance ?? 'source', method: basis.derivedMethod, filled: basis.classFilled });
  const lines = [
    'OpenLiDARViewer measurement CSV provenance',
    softwareLine({ version: p.version, commit: p.commit, dirty: p.dirty }),
    `Generated: ${p.generatedAt}`,
    sourceFileLine(basis.sourceName ?? p.source),
    `Source SHA-256: ${sourceSha256Text(p)}`,
    `CRS: ${p.crs}`,
    crsOriginLine(p.crsOrigin),
    basis.pointBasis,
    edited,
    ...(derived ? [derived] : []),
  ];
  return lines.map(singleLine).join('\n') + '\n';
}
