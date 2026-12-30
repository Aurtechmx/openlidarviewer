/**
 * withheldPolicy.ts — what a Withheld point is for, in each of the three
 * things this application does with points.
 *
 * ASPRS gives the bit one meaning: the producer marked this point as one that
 * should not be used. It does not say deleted, and it does not say wrong. The
 * point is still in the file, still has a position, and a viewer inspecting
 * the scan is entitled to see it.
 *
 * Three contexts and three answers:
 *
 *   raw inspection        show it, marked as what it is
 *   source export         write it back, bit intact
 *   scientific processing exclude it, unless the caller asked for it
 *
 * The third is the only one that removes anything, and it removes nothing from
 * the data: it decides which points a computation reads. A terrain surface
 * fitted through points the producer marked as not-to-be-used is a surface
 * nobody sanctioned, and the honest default is to leave them out and say so.
 *
 * ── WHAT THIS DOES NOT DO ───────────────────────────────────────────────────
 * It never excludes Overlap. Overlap marks a point in the seam between two
 * flight lines, which is a statement about coverage rather than about the
 * point: the ground under an overlap is measured twice, not badly. A processor
 * that dropped overlap globally would thin every seam in the survey and change
 * the density of exactly the strips where two passes agree.
 *
 * It never reinterprets a classification code. The code and the flags are
 * separate fields and stay separate: nothing here maps a class to another
 * class, and the only thing it reads is the flag byte. `lasSemantics` owns
 * what the bits mean and this imports that rather than restating it, so a
 * format whose flags move cannot leave two answers in the tree.
 *
 * ── THE STATE OF THE TREE ───────────────────────────────────────────────────
 * Callers that exclude Withheld points:
 *
 *   - the terrain gather (`sampleStridedTerrain`), and through it the DTM,
 *     floor-plan, routing and field-simulation paths. The DTM records that it
 *     excluded them, or that it could not know because the cloud carried no
 *     flags channel.
 *   - the drawn-area COPC read (`copcAreaReader.ts`), which counts the ones
 *     inside the polygon.
 *   - the lasso volume walk (`lassoVolumeCompute.ts`), which records how many
 *     it dropped.
 *   - the polygon cut/fill volume (`volume.ts`, `assembleVolumePositions`,
 *     fed by `polygonVolumeSample.ts`, `gatherVolumeBuffers`),
 *     which counts the Withheld points it leaves out, or records the count as
 *     unknown when a source has no flags channel.
 *   - the profile series (`profileSectionSeam.sampleSeries`, via
 *     `dropWithheld`) and the raw section the profile workbench draws
 *     (`extractProfileSectionChunks`). Both record points read, Withheld
 *     excluded and points analysed (`withheldCounts.ts`), with 'unknown' when a
 *     source had no flags. They read the resident cloud only; unlike terrain
 *     they do not re-decode a voxel-reduced source at full resolution, because
 *     a profile samples synchronously on every commit and resample.
 *
 *   - density: the scan report's Density and Spacing rows count only the
 *     points that are not Withheld and add a "Density basis" row with the
 *     counts; the Dataset Intelligence density tier uses the same count. A
 *     count from the file header (a strided load, a streaming source's
 *     extent rows) cannot be inspected, so it is used whole and its Withheld
 *     share is recorded as 'unknown'.
 *
 *   - change: each epoch of an elevation comparison (`excludeWithheldEpoch`),
 *     before the alignment and both ground filters. That alignment is the
 *     only registration fit a caller reaches; the solvers under
 *     `src/registration` and `geo/tiePointRegister.ts` have no caller.
 *   - measurement snapping (`render/measure/snap.ts`, `buildPointSnapIndex`):
 *     a Withheld point is not a snap target and does not count toward a
 *     vertex's support grade. When a measurement pick lands on a Withheld
 *     point and no snap target is found, the pick is repeated with
 *     `readablePickAccept` for the nearest point under the cursor that is not
 *     Withheld, and nothing is placed when there is none.
 *   - feature extraction (`buildFeatureExtractionInput`), whose footprint
 *     GeoJSON records the counts.
 *   - the health check's Duplicate Points and Stray Outliers rows
 *     (`analysis/modules/healthCheck.ts`), which state the count left out.
 *     Its Invalid Coordinates and count rows describe the decode and read
 *     every record.
 *   - the Process Studio spacing probe (`processStudioMount.ts`), whose
 *     √(P/N) correction divides by the kept count, estimated from the share
 *     kept when only a sample is loaded; the QA text states the count.
 *
 * Auto-classify and Fill unclassified keep Withheld points out of the ground
 * surface they fit and still give them a class (deriveClassification).
 *
 * Pure: no DOM, no GPU, no cloud. Flags in, decisions out.
 */
import { decodeExtendedClassificationFlags } from '../lasSemantics';

/** What the points are being used for. */
export type ProcessingContext =
  /** A person looking at the scan, or a readout under the cursor. */
  | 'raw-inspection'
  /** Writing the source back out, in LAS or LAZ. */
  | 'source-export'
  /** Computing a product: a surface, a volume, a contour, a statistic. */
  | 'scientific-processing';

/** What happens to a Withheld point. */
export type WithheldTreatment =
  /** It is kept, and where it is shown it is marked. */
  | 'preserve'
  /** It is left out of the computation. The data is untouched. */
  | 'exclude';

/**
 * How this context treats a Withheld point.
 *
 * `includeWithheld` is the caller saying it wants them anyway, which only
 * scientific processing has a use for: a person auditing what the producer
 * rejected, or a comparison that needs the full set. Inspection and export
 * preserve regardless, so the argument cannot turn either of them into an
 * exclusion. A flag that could delete points from an export would be a way to
 * lose data by mistake.
 */
export function withheldTreatment(
  context: ProcessingContext,
  includeWithheld = false,
): WithheldTreatment {
  if (context !== 'scientific-processing') return 'preserve';
  return includeWithheld ? 'preserve' : 'exclude';
}

/** Whether this context leaves Withheld points out of what it reads. */
export function excludesWithheld(context: ProcessingContext, includeWithheld = false): boolean {
  return withheldTreatment(context, includeWithheld) === 'exclude';
}

/**
 * Whether one point is marked Withheld.
 *
 * The byte is the normalised flag layout the decoder produces for every
 * format, and what its bits mean belongs to `lasSemantics`, so this decodes
 * through it rather than testing a bit of its own.
 */
export function isWithheld(flagsByte: number): boolean {
  if (!Number.isFinite(flagsByte)) return false;
  return decodeExtendedClassificationFlags(flagsByte).withheld;
}

/**
 * Whether one point may be read in this context.
 *
 * The only question this module answers about an individual point. Overlap,
 * synthetic and key-point markings are not consulted: a point carrying any of
 * them is read exactly as one carrying none.
 */
export function pointIsReadable(
  flagsByte: number,
  context: ProcessingContext,
  includeWithheld = false,
): boolean {
  if (!excludesWithheld(context, includeWithheld)) return true;
  return !isWithheld(flagsByte);
}

/**
 * A pick predicate that also refuses Withheld points.
 *
 * `accept` is the caller's own per-index test (visible class, filter windows,
 * clip), or undefined when it has none. The result accepts an index only when
 * `accept` does and the point is not Withheld. With no flags channel nothing is
 * known to be Withheld, so `accept` comes back as it was.
 */
export function readablePickAccept(
  flags: ArrayLike<number> | null | undefined,
  accept?: (index: number) => boolean,
): ((index: number) => boolean) | undefined {
  if (!flags) return accept;
  const readable = (index: number): boolean => pointIsReadable(flags[index] ?? 0, 'scientific-processing');
  return accept ? (index) => readable(index) && accept(index) : readable;
}

/** The line of a file that holds Withheld points and has no field to mark them. */
export const withheldNotMarkedLine = (n: number): string =>
  `${n.toLocaleString('en-US')} Withheld point${n === 1 ? ' is' : 's are'} written without the flag: the format has no field for it`;

/**
 * How many of a run of points a context would leave out.
 *
 * For a caller that wants to state the size of the exclusion before it makes
 * it, which a product that reports what it read should. A context that
 * excludes nothing counts nothing rather than walking the array.
 */
export function withheldCount(
  flags: ArrayLike<number> | null | undefined,
  context: ProcessingContext = 'scientific-processing',
  includeWithheld = false,
): number {
  if (!flags || !excludesWithheld(context, includeWithheld)) return 0;
  let n = 0;
  for (let i = 0; i < flags.length; i++) if (isWithheld(flags[i])) n += 1;
  return n;
}
