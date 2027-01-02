/**
 * measurementScanHooks.ts — the active scan's point basis and class-edit
 * state, for the measurement CSV's provenance sidecar.
 *
 * Read from the export frame's own source reference (the loaded cloud, with
 * its class edit history state, or the streaming snapshot) and the active
 * scan's classification epoch, both of which the measurement-export deps
 * already carry. A loaded cloud's display
 * sample is read from its load stride, with the declared-count gap as a
 * fallback, and a truncated file is named as truncated (pointBasisOfCloud).
 * A stream reads "full file" only once its hierarchy is whole and every
 * record is resident (streamFullyLoaded), as the Export panel does, so a
 * preview sample reads "display sample". A stream of a file that was not read
 * whole is named as truncated, as the loaded file is.
 */

import { pointBasisLine } from '../export/exportSummary';
import { classesEdited, pointBasisOfCloud, type PointBasisCloud } from '../export/exportProvenanceLines';
import { classesChangedInApp, type ClassOriginFacts } from '../export/fullResClassGuard';
import { streamedClassFacts, type OlvClassOrigin } from '../io/olvDeclaration';
import { streamFullyLoaded } from '../intelligence/scanStory';
import { truncatedBasisLine, type Truncation } from '../io/truncation';

/** The active scan's point basis and class-edit state. */
export interface ActiveScanBasis {
  readonly pointBasis: string;
  readonly classesEdited: boolean;
  /** Source codes of unknown origin: an earlier build changed them without recording how. */
  readonly classOriginUnknown?: boolean;
  /** Codes read from a file that says they were edited by hand. */
  readonly classesEditedEarlier?: boolean;
  /** 'derived' when the viewer's heuristic classifier wrote the codes, 'cleared' when they were cleared; unset otherwise. */
  readonly classificationProvenance?: string;
  /** `methodRegistry` id@version of the classifier behind derived codes. */
  readonly derivedMethod?: string;
  /** Fill unclassified: the producer classes were kept, only the gaps derived. */
  readonly classFilled?: boolean;
}

/** The fields a loaded cloud or a streaming snapshot may carry. */
interface SourceCounts {
  readonly pointCount?: number;
  readonly sourceDeclaredPointCount?: number;
  readonly declaredPointCount?: number;
  readonly classificationProvenance?: string;
  readonly classMark?: { readonly edited?: boolean; readonly originUnknown?: boolean; readonly method?: string; readonly filled?: boolean };
  /** A stream's class origin, as its file declares it (`StreamingSource.classOrigin`). */
  readonly classOrigin?: OlvClassOrigin | null;
  /** Hand edits still applied, from the class edit history (`PointCloud.classHandEdits`). */
  readonly classHandEdits?: boolean;
  readonly loadStride?: number;
  readonly metadata?: PointBasisCloud['metadata'];
  readonly residentPointCount?: number;
  readonly sourcePointCount?: number | null;
  /** A stream whose file was not read whole (`StreamingSource.truncation`). */
  readonly truncation?: Truncation | null;
  /** A stream's hierarchy: whole or still being read. */
  readonly octree?: { readonly isComplete: boolean };
}

const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** "Point basis: …" for a loaded cloud (display sample when the file declares more) or a streaming snapshot. */
function basisLine(c: SourceCounts, streamed: boolean): string | null {
  if (streamed) {
    if (!finite(c.residentPointCount)) return null;
    const total = finite(c.sourcePointCount) ? c.sourcePointCount : null;
    const resident = c.residentPointCount;
    if (c.truncation) return truncatedBasisLine(c.truncation, resident, true);
    if (total !== null && c.octree && streamFullyLoaded({ residentPointCount: resident, sourcePointCount: total, octree: c.octree })) {
      return pointBasisLine(true, total, null);
    }
    return pointBasisLine(false, resident, total);
  }
  if (!finite(c.pointCount)) return null;
  return pointBasisOfCloud(c as PointBasisCloud, null);
}

/**
 * The basis of the scan the export frame names, or null when the frame has no
 * source. A loaded cloud's source codes count as edited only while hand edits
 * are still applied (its class edit history); cleared or derived codes always
 * do. A streaming snapshot's codes arose as its file declares, by the rules of
 * a whole-file load.
 */
export function activeScanBasisOf(
  source: { readonly key: object; readonly streamed: boolean } | undefined,
  editEpoch: number,
): ActiveScanBasis | null {
  if (!source) return null;
  const c = source.key as SourceCounts;
  const pointBasis = basisLine(c, source.streamed);
  if (pointBasis === null) return null;
  const k: ClassOriginFacts & Pick<SourceCounts, 'classMark'> = source.streamed ? streamedClassFacts(c.classOrigin) : c;
  const provenance = k.classificationProvenance ?? 'source';
  const originUnknown = provenance === 'source' && k.classMark?.originUnknown === true;
  return {
    pointBasis,
    classesEdited: k.classificationProvenance === undefined ? classesEdited({ provenance, editEpoch }) : classesChangedInApp(k),
    ...(originUnknown ? { classOriginUnknown: true } : {}),
    ...(k.classMark?.edited === true ? { classesEditedEarlier: true } : {}),
    // Derived codes carry the heuristic method and fill mark so the CSV
    // sidecar can give the same warning the point-cloud exports give.
    ...(provenance === 'cleared' ? { classificationProvenance: provenance } : {}),
    ...(provenance === 'derived' ? {
      classificationProvenance: provenance,
      ...(k.classMark?.method ? { derivedMethod: k.classMark.method } : {}),
      ...(k.classMark?.filled === true ? { classFilled: true } : {}),
    } : {}),
  };
}
