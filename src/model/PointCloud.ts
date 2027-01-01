import { mercatorDefinitionOf, withMercatorScale } from '../geo/mercatorScale';
import type { SourceFormat } from '../io/sniffFormat';
import type { InterpretationLevel } from '../io/probe/formatProbes';
import type { CrsInfo } from '../io/crs';
import type { ClassLookupEntry } from '../io/lasClassLookup';
import type { SourceField, SourceSpectral } from '../io/sourceSpectral';
import type { CloudFrameProvenance } from '../geo/frame/frameProvenance';
import type { OrganizedRangeSet } from './OrganizedRange';
import type { AcquisitionStationSet } from './AcquisitionStations';
import type { InheritedSelection } from '../io/olvSelection';
import type { AcquisitionField } from '../convert/acquisitionFields';

/** Provenance of a cloud's live classification codes. */
export type ClassState = 'source' | 'cleared' | 'derived';
/** How a cloud's held points were reduced from its decoded records. */
export type PointReduction = 'voxel-centroids';
/**
 * Per-class counts of the decoded records, taken before the voxel pass reduced
 * them to the held points (see `model/classShareBasis.ts`).
 */
export interface ClassSample {
  /** Per-code counts over the decoded records. */
  readonly counts: ReadonlyMap<number, number>;
  /** Records counted. */
  readonly total: number;
  /** The decode stride those records were read at; 1 = every record. */
  readonly stride: number;
  /** Per-code counts of the held points when the histogram was taken. */
  readonly heldAtLoad: ReadonlyMap<number, number>;
  /**
   * {@link classDigest} of the held codes when the histogram was taken. An
   * edit that keeps every count (two classes swapped) still changes it.
   */
  readonly heldDigest?: number;
}
/** {@link ClassState}, or 'none' when the cloud carries no classification. */
export type ClassificationState = ClassState | 'none';

/**
 * Where the live codes came from, as one value an undo step can hold and put
 * back. `frame` and `method` describe derived codes only: the frame change
 * count ({@link PointCloud.markDerivedClassificationFrameInvalid}) when they
 * were derived, and the classifier's `methodRegistry` id@version.
 */
export interface ClassMark {
  readonly state: ClassState;
  readonly frame: number;
  readonly method?: string;
  /**
   * Derived codes from Fill unclassified: the producer classes were kept and
   * only the class 0 and 1 gaps were derived. Auto-classify then treats the
   * scan as producer-classified, so it does not replace those classes.
   */
  readonly filled?: boolean;
  /** The run's 0..1 support figure (a heuristic rule fit, not a probability). */
  readonly support?: number;
  /** Derived codes a session file put back: the run's caveats were not stored with them. */
  readonly restored?: boolean;
  /**
   * The codes were read from an OLV point list that says they were edited by
   * hand in the viewer (`classification_origin` `edited` or `<base>+edited`,
   * or the XYZ `# classification: EDITED` line). Edits made in this session
   * are held by {@link PointCloud.classHandEdits}, not here. A gap fill sets it
   * when the codes it kept held hand edits, and a session restore sets it on
   * derived codes that held hand edits when saved ({@link DerivedRunMark.edited}).
   */
  readonly edited?: boolean;
  /**
   * Source codes whose origin is unknown: the file says they were changed in
   * an earlier OpenLiDARViewer build without saying how (cleared, derived or
   * edited by hand). They are never read as the producer's classes, and never
   * as hand edits. Only with state `source`.
   */
  readonly originUnknown?: boolean;
}

/** The {@link ClassMark.frame} of derived codes whose file says the frame they were made in was replaced: no frame count equals it. */
export const REPLACED_FRAME = -1;

/** The cloud facts the hand-edit rules read (a {@link PointCloud} has them all). */
export interface ClassOriginFacts {
  readonly classificationProvenance?: string;
  readonly classMark?: { readonly edited?: boolean; readonly originUnknown?: boolean };
  /** Hand edits made in this session that are still applied (`PointCloud.classHandEdits`). */
  readonly classHandEdits?: boolean;
}

const hasCodes = (cloud: ClassOriginFacts): boolean =>
  cloud.classificationProvenance !== undefined && cloud.classificationProvenance !== 'none';

/**
 * Whether the live codes hold hand edits made in this session (lasso, swap or
 * any per-point reclassify) that are still applied: read from the class edit
 * history, so Auto-classify, Clear, Restore, Undo and Redo leave it true only
 * while such an edit is in the codes.
 */
export function classesHandEditedInSession(cloud: ClassOriginFacts | null | undefined): boolean {
  return !!cloud && hasCodes(cloud) && cloud.classHandEdits === true;
}

/**
 * Whether the live codes hold hand edits made in the app: in this session
 * ({@link classesHandEditedInSession}), or in an earlier one as the file or
 * the session records (`classMark.edited`, also set on a gap fill whose kept
 * codes held hand edits). Codes of unknown origin are never read as earlier
 * hand edits. The one rule every export, panel and report reads.
 */
export function classesHandEdited(cloud: ClassOriginFacts | null | undefined): boolean {
  if (!cloud || !hasCodes(cloud)) return false;
  if (cloud.classHandEdits === true) return true;
  return cloud.classMark?.edited === true && cloud.classMark.originUnknown !== true;
}

/**
 * Whether the live codes are the producer's classes with hand edits: source
 * codes (not of unknown origin) that {@link classesHandEdited} reads as
 * edited. Such codes are no longer the producer's classes as delivered.
 */
export function producerClassesEditedInViewer(cloud: ClassOriginFacts | null | undefined): boolean {
  if (!cloud || cloud.classificationProvenance !== 'source' || cloud.classMark?.originUnknown === true) return false;
  return classesHandEdited(cloud);
}

/**
 * Whether the live codes are the producer's classes as delivered: read from
 * the source file, not of unknown origin, and not edited by hand. Only these
 * may be read as the producer's ground or classes.
 */
export function producerClassesIntact(cloud: ClassOriginFacts | null | undefined): boolean {
  return !!cloud && cloud.classificationProvenance === 'source' && cloud.classMark?.originUnknown !== true && !classesHandEdited(cloud);
}

/** Where the class codes a computation read came from. */
export type ClassOrigin = 'source' | 'edited' | 'derived' | 'mixed' | 'unknown';

/** The origin of one cloud's live codes, or null when it has none. */
export function classOriginOf(cloud: ClassOriginFacts): ClassOrigin | null {
  if (!hasCodes(cloud)) return null;
  if (cloud.classMark?.originUnknown === true) return 'unknown';
  if (cloud.classificationProvenance === 'derived') return classesHandEdited(cloud) ? 'edited' : 'derived';
  return producerClassesIntact(cloud) ? 'source' : 'edited';
}

/**
 * Whether the classes differ from the file's own in a way a provenance line
 * calls "edited in app": cleared or derived codes, or source codes with hand
 * edits still applied from this session.
 */
export function classesChangedInApp(cloud: ClassOriginFacts | null | undefined): boolean {
  if (!cloud || !hasCodes(cloud)) return false;
  return cloud.classificationProvenance !== 'source' || classesHandEditedInSession(cloud);
}

/**
 * What a derive run adds to its {@link ClassMark} beyond state, frame and
 * method. `edited`: the codes hold hand edits, either kept by a gap fill or
 * stored with derived codes in a session file.
 */
export type DerivedRunMark = Pick<ClassMark, 'filled' | 'support' | 'restored' | 'edited'>;

/**
 * One source-metadata field exactly as the file declared it. `value` is
 * verbatim; nothing here is inferred, normalised, or verified by the viewer.
 */
export interface DeclaredMetadataField {
  /** Local field name as declared, e.g. "sensorModel" or "datasetType". */
  readonly name: string;
  /** The declared value, verbatim. */
  readonly value: string;
  /** Namespace URI for extension-namespace fields (absent for standard fields). */
  readonly namespaceUri?: string;
}

/**
 * Declared-only source metadata recovered from the file (currently the E57
 * XML section). Two ordered lists: the format's standard provenance fields,
 * and extension-namespace fields the writer added (e.g. an `olv:` block).
 * Everything is DECLARED BY THE FILE, not verified by the viewer — surfaces
 * that render it must say so. No inference is ever mixed in.
 */
export interface SourceMetadata {
  readonly standard: readonly DeclaredMetadataField[];
  readonly extensions: readonly DeclaredMetadataField[];
}

/**
 * How one E57 scan's intensity reached the 0–65535 store at load:
 *  - `declared-limits`: (v − minimum) / (maximum − minimum) · 65535, from the
 *    scan's declared `intensityLimits`, or, when those are absent, from the
 *    declared minimum and maximum of an Integer or ScaledInteger intensity field;
 *  - `observed-unit-range`: v · 65535, because no usable limits were declared
 *    and every valid value lay in 0 to 1 (`maximum` is the largest);
 *  - `raw`: rounded and clamped only.
 */
export interface IntensityScanMapping {
  readonly scan: string;
  readonly rule: 'declared-limits' | 'observed-unit-range' | 'raw';
  readonly minimum?: number;
  readonly maximum?: number;
}

/**
 * E57 intensity as loaded: a per-scan display normalisation onto 0–65535, not
 * calibrated reflectance. The measured values are retained only when the
 * 16-bit store does not hold every one of them (`PointCloud.sourceIntensity`,
 * with `spectral.intensity` in the metadata).
 */
export interface IntensityNormalisation {
  /** True when at least one scan's values were rescaled (not only rounded and clamped). */
  readonly rescaled: boolean;
  readonly scans: readonly IntensityScanMapping[];
  /** Of a streamed LAS: its Extra Bytes field source_intensity holds the measured values. */
  readonly inSourceField?: true;
}

/** Scans listed by name in {@link intensityNormalisationLine} before the rest are counted. */
const NORMALISATION_SCANS_LISTED = 4;

function describeMapping(m: IntensityScanMapping): string {
  const name = `"${m.scan.replace(/\s+/g, ' ').slice(0, 60)}"`;
  if (m.rule === 'declared-limits') return `${name} declared limits ${m.minimum}..${m.maximum}`;
  if (m.rule === 'observed-unit-range') return `${name} observed unit range, ×65535`;
  return `${name} source values, rounded and clamped`;
}

/**
 * Whether `values`, the numbers kept beside the 16-bit store, are measured
 * intensity. The numbers of a source column that is itself named normalised
 * (no scans listed) are not.
 */
export function holdsMeasuredIntensity(meta: CloudMetadata | undefined, values: ArrayLike<number> | undefined): boolean {
  const n = meta?.intensityNormalisation;
  return values !== undefined && !(n?.rescaled === true && n.scans.length === 0);
}

/**
 * Whether an intensity column holds a display mapping: the 16-bit store was
 * normalised, scaled or shifted, and `values`, what the column writes in its
 * place, are not measured. A store that is only rounded or clamped is not one.
 */
export function writesDisplayIntensity(meta: CloudMetadata | undefined, values?: ArrayLike<number>): boolean {
  const f = meta?.spectral?.intensity;
  const mapped = meta?.intensityNormalisation?.rescaled === true || (f !== undefined && (f.scale !== 1 || !!f.offset));
  return mapped && !holdsMeasuredIntensity(meta, values);
}

/**
 * One line stating how the intensity channel was mapped for display, for
 * export headers and provenance. Null when the store is not a display mapping
 * (see {@link writesDisplayIntensity}), so a raw-intensity export stays as it
 * was. `kept`: the points hold their measured values too, which ASC, CSV and
 * LAS 1.4 write.
 */
export function intensityNormalisationLine(meta: CloudMetadata | undefined, kept = meta?.spectral?.intensity !== undefined): string | null {
  if (!writesDisplayIntensity(meta)) return null;
  const measured = kept ? 'measured values retained where the output format holds them'
    : meta?.intensityNormalisation?.inSourceField || meta?.spectral?.extraBytesFields?.includes('source_intensity') ? 'measured values are in the Extra Bytes field source_intensity of the source LAS'
      : 'source values not retained';
  const n = meta?.intensityNormalisation;
  if (!n?.rescaled) {
    const f = meta!.spectral!.intensity!;
    const steps = [f.offset ? `shifted by +${f.offset}` : '', f.scale !== 1 ? `scaled ×${f.scale}` : ''].filter(Boolean).join(', then ');
    return `intensity: ${steps} for display, not the measured values; ${measured}`;
  }
  const listed = n.scans.slice(0, NORMALISATION_SCANS_LISTED).map(describeMapping);
  const more = n.scans.length - listed.length;
  // No scans: a reopened file states that its intensity is a display mapping, and not which one.
  if (listed.length === 0) return `intensity: normalised, scaled or shifted for display, not calibrated reflectance; ${measured} (mapping not read from the source file)`;
  const mapping = `${listed.join('; ')}${more > 0 ? `; ${more} more scan(s)` : ''}`;
  return (
    'intensity: normalised to 0–65535 per scan for display, not calibrated reflectance; ' +
    `${measured} (${mapping})`
  );
}

/** {@link PointCloud.attributeInvalid} bit: the point's colour is flagged invalid. */
export const ATTR_COLOUR_INVALID = 1;
/** {@link PointCloud.attributeInvalid} bit: the point's intensity is flagged invalid. */
export const ATTR_INTENSITY_INVALID = 2;
/** {@link PointCloud.attributeInvalid} bit: the point's GPS time is flagged invalid. */
export const ATTR_TIME_INVALID = 4;

/**
 * The GPS time of point `index`, or undefined when there is none: no time
 * channel, an index outside it, a value that is not finite, or a point flagged
 * {@link ATTR_TIME_INVALID}. A stored zero that is not flagged is a time.
 */
export function measuredTimeAt(
  gpsTime: ArrayLike<number> | undefined,
  invalid: ArrayLike<number> | undefined,
  index: number,
): number | undefined {
  const t = gpsTime?.[index];
  if (t === undefined || !Number.isFinite(t)) return undefined;
  return invalid && ((invalid[index] ?? 0) & ATTR_TIME_INVALID) !== 0 ? undefined : t;
}

/** How many points of `mask` carry `bit` among the first `count`. */
export function countAttributeInvalid(mask: Uint8Array | undefined, bit: number, count: number): number {
  if (!mask) return 0;
  let n = 0;
  for (let i = 0; i < count; i++) if ((mask[i] & bit) !== 0) n++;
  return n;
}

/** A Draco position quantisation step, in the scan's units. */
export interface DracoPositionStep {
  /** The step: the quantised range over (2^bits - 1), times the node scale. */
  readonly step: number;
  /** Set when the node scale differs by axis or primitives differ: `step` is then the largest. */
  readonly largestAxis: boolean;
}

/** The step a glTF stores its positions at, in the scan's units. */
export interface StoredPositionStep {
  /** The distance between neighbouring stored values, times the node scale. */
  readonly step: number;
  /** Set when the step differs by axis, vertex or primitive: `step` is then the largest. */
  readonly largest: boolean;
}

/** The step of coordinates a file stores as 32-bit floats, in the scan's units. */
export interface SourceFloat32Step {
  /** Per axis, the step at the largest stored value; 0 for an axis stored more finely. */
  readonly step: readonly [number, number, number];
  /**
   * The source coordinate at which the stored value is zero, when every point
   * is its stored value plus this. The step at a point is then the Float32
   * step of its own distance from it. Absent when a rotation, a scale or
   * several placements leave no such point.
   */
  readonly zero?: readonly [number, number, number];
  /**
   * Set when the step is the one an OpenLiDARViewer export states about its
   * source (`io/statedSourceStep.ts`), and not read from how this file stores
   * its numbers: the axis the statement names, in this file's order.
   */
  readonly stated?: 'X' | 'Y' | 'Z';
}

/**
 * Provenance metadata recovered from a file header, when the format carries
 * it. Every field is optional — most scan files fill in only some, or none.
 */
export interface CloudMetadata {
  /**
   * PLY and OBJ only: the up axis the points show (`terrain/meshUpReading.ts`).
   * Used while the scan has no coordinate system. Absent when there are too few
   * points to read one from.
   */
  upReading?: 'y' | 'z' | 'unclear';
  /**
   * E57 only: the decode planner's estimate for reading every record of the
   * file (`planE57Decode`'s `fullDecodeEstimateBytes`), from the file's own
   * declaration. The "Export all N points" fit check judges against it.
   */
  e57FullDecodeEstimateBytes?: number;
  /**
   * The LAS System Identifier (or the E57 sensor summary). Per the LAS spec
   * this names the hardware OR the producing process/organisation, so it is
   * shown as "System identifier", not as a capture sensor.
   */
  captureSensor?: string;
  /**
   * The LAS Point Data Record Format the source declared, when the format is a
   * LAS family one. Class names depend on it: code 12 is Overlap Points under
   * formats 0 to 5 and reserved from format 6. Absent for formats that carry
   * no PDRF, where ASPRS class semantics do not apply.
   */
  pointFormat?: number;
  /** The acquisition fields (scan angle, user data and so on) an EPT schema declares. Absent for other sources. */
  acquisitionFields?: readonly AcquisitionField[];
  /** True for the display sample of a streamed COPC scan. */
  streamedCopc?: true;
  /**
   * How the source declared its GPS time: Adjusted Standard GPS Time or GPS
   * Week Time, from Global Encoding bit 0. Absent where the source cannot say.
   * The two are different quantities, so an export has to declare what it
   * carried rather than assume the modern convention.
   */
  gpsTimeType?: 'adjusted-standard' | 'week';
  /**
   * The source declared its return numbers generated rather than measured
   * (LAS Global Encoding bit 3). A LAS 1.4 export carries the declaration on;
   * LAS 1.2 has no field for it and says so.
   */
  syntheticReturnNumbers?: true;
  /**
   * The source's Classification Lookup (LAS `LASF_Spec` record 0): what the
   * producer's class numbers mean. A LAS export writes the entries that still
   * describe the written classes (`convert/classLookupPlan.ts`).
   */
  classLookup?: readonly ClassLookupEntry[];
  /** Source values the 8-bit display colours cannot hold (`io/sourceSpectral.ts`). */
  spectral?: SourceSpectral;
  /**
   * Every per-point field the source declares, in declared order, and whether
   * the cloud keeps its values (PLY vertex properties; `io/plyFields.ts`).
   * The fields it does not keep are named in `spectral.fieldsNotKept`.
   */
  sourceFields?: readonly SourceField[];
  /**
   * The LAS header scale and offset the coordinates were stored with. Present
   * only on a cloud whose positions are the file's own decoded values; a step
   * that moves or merges points (voxel reduction) drops it. A LAS export keeps
   * these when they can represent the data (`convert/lasQuantisation.ts`).
   */
  sourceQuantisation?: {
    readonly scale: readonly [number, number, number];
    readonly offset: readonly [number, number, number];
  };
  /** Software that produced the file, e.g. the LAS Generating Software field. */
  sourceSoftware?: string;
  /**
   * Human-readable FILE-CREATION date (LAS header File Creation Day/Year).
   * Not the acquisition date — a reprocessed flight carries the reprocessing
   * date here — so it is shown as "File created".
   */
  captureDate?: string;
  /**
   * True when the source asset carried a texture/material (glTF images or
   * materials), even though the loader keeps only vertex geometry. A decode
   * observation, not declared provenance — used by the display profile to
   * treat a textured, object-scale mesh as a handheld/object capture rather
   * than a bare mesh.
   */
  hasTexture?: boolean;
  /**
   * The scanner's registered world position, when the format records it (the
   * PTX per-scan transform). Real-world coordinates, before the load-time
   * origin shift.
   */
  scannerOrigin?: [number, number, number];
  /**
   * Coordinate Reference System recovered from the source file's headers
   * (LAS VLRs for LAS / LAZ / COPC; other formats are CRS-blind today).
   * `null` / undefined means CRS unknown — the viewer treats coordinates as
   * a generic local space and skips unit conversion. Research-grade users
   * rely on this for distance-in-true-metres and CRS provenance display.
   */
  crs?: CrsInfo | null;
  /**
   * The unit of x and y when the source states it apart from any CRS: a point
   * list whose header names a longitude and latitude pair holding values in
   * degree range. A unit only, never a CRS or a datum: {@link crs} stays as
   * read. The writers that choose decimals or a LAS scale for degrees honour
   * it, so the angles are not rounded as if they were metres.
   */
  horizontalUnit?: {
    readonly unit: 'degree';
    readonly basis: 'column-names';
    readonly columns: readonly [string, string];
  };
  /**
   * What the source declared about the frame these coordinates sit in, and
   * therefore whether a height taken from them is measured along a known up.
   *
   * Distinct from {@link crs}, which is a CRS a header named. A format can fix
   * the frame without naming a CRS — a 3D Tiles tileset whose bounding volumes
   * are geographic regions is placed in WGS84 geocentric coordinates and
   * carries no CRS string anywhere — and the reader that rotated such a cloud
   * into a local east-north-up frame records the tangent point here so the
   * rotation stays reversible.
   *
   * Absent for the formats that do not resolve a frame at all. A basis of
   * `unknown` is a stronger statement than absence: it says a reader looked and
   * the source declared nothing.
   */
  frame?: CloudFrameProvenance;
  /**
   * Non-fatal anomalies the loader worked around rather than failing on —
   * e.g. an E57 scan skipped because it carries no Cartesian X/Y/Z, or a
   * pose quaternion that had to be normalised. Recorded here (and surfaced
   * in the Scan Report) so a partially-loaded file is never presented as a
   * cleanly-loaded one.
   */
  loadWarnings?: readonly string[];
  /**
   * Draco-compressed glTF and PNTS only: the position quantisation step the
   * decoder reports, in the scan's units after the node transform. Absent when
   * the positions are not quantised. A stated decoding fact: no accuracy figure or
   * evidence level reads it.
   */
  dracoPositionStep?: DracoPositionStep;
  /**
   * glTF only: the step of positions the file stores as integers
   * (KHR_mesh_quantization) or rounded by the meshopt EXPONENTIAL filter, or
   * places its GPU instances at with that filter, in the scan's units after
   * the node and instance transforms. Absent for float positions the
   * file gives no step for. A stated decoding fact: no accuracy figure or
   * evidence level reads it.
   */
  storedPositionStep?: StoredPositionStep;
  /**
   * The step of the file's own coordinates where it stores them as 32-bit
   * floats (binary PLY and PCD, single-precision E57, PNTS, glTF). A
   * measurement is given only as finely as this step and the step of the held
   * positions both allow.
   */
  sourceFloat32?: SourceFloat32Step;
  /**
   * E57 only: the per-scan rule that mapped intensity onto the 0–65535 store.
   * Exports that write intensity name it as normalised from this.
   */
  intensityNormalisation?: IntensityNormalisation;
  /**
   * Set when the body holds fewer point records than the header declares: the
   * records read and the declared count. The cloud then covers part of the
   * source, and coverage reads partial (`io/truncation.ts`). `headerCut`
   * marks a PTX that ends inside a block header before the block's size.
   */
  truncation?: { readonly read: number; readonly declared: number; readonly headerCut?: boolean };
  /**
   * Set when the cloud was reopened from an OLV CSV that held part of its
   * source: the counts and selection text that file stated
   * (`io/olvSelection.ts`). The reopened file is the current basis; later
   * exports state this earlier selection next to it.
   */
  inheritedSelection?: InheritedSelection;
  /**
   * The interpretation level the content probe chose the format at, set only
   * when the file was opened by content rather than by `sniffFormat`
   * (`src/io/probe/formatProbes.ts`). A read-only fact shown with the source
   * format; nothing gates on it.
   */
  interpretationLevel?: InterpretationLevel;
  /**
   * Declared-only source metadata read from the file itself (standard +
   * extension-namespace fields, ordered). Declared, not verified — display
   * surfaces must carry that qualifier. Absent when the file declares
   * nothing beyond geometry.
   */
  sourceMetadata?: SourceMetadata;
  /**
   * The file's own capture statement, precomputed at load time from
   * `sourceMetadata` (see `diagnostics/declaredCapture.ts`) when the
   * declared fields state a synthetic / procedural / reconstruction /
   * reference origin — including the pre-built display strings, so the
   * startup shell carries none of the wording. The capture-type classifier
   * quotes it verbatim and demotes its heuristics; absent for files that
   * declare nothing.
   */
  declaredCapture?: {
    readonly field: string;
    readonly value: string;
    readonly label: string;
    readonly signal: string;
    readonly disclaimer: string;
  };
}

/** Options accepted by the `PointCloud` constructor. */
export interface PointCloudOptions {

  /** Interleaved xyz positions in local (recentered) coordinates. */
  positions: Float32Array;
  /** Optional interleaved rgb color, one byte per channel. */
  colors?: Uint8Array;
  /** Optional per-point intensity. */
  intensity?: Uint16Array;
  /**
   * Optional per-point intensity as the source measured it, NaN where missing.
   * Present only when the 16-bit `intensity` store changes a measured value
   * (PCD: negative, above 65535 or fractional); exports that can write the
   * measurement write this instead of the store.
   */
  sourceIntensity?: Float64Array;
  /** Optional per-point ASPRS classification code. */
  classification?: Uint8Array;
  /**
   * Optional per-point classification flags in the extended layout
   * (Synthetic 1, Key-Point 2, Withheld 4, Overlap 8). A producer sets
   * Withheld on points that should not be processed, so this travels with the
   * class rather than being dropped at decode.
   */
  classificationFlags?: Uint8Array;
  /** Optional interleaved per-point normal vectors (xyz). */
  normals?: Float32Array;
  /** Optional per-point LAS return number (which return of a pulse this is). */
  returnNumber?: Uint8Array;
  /** Optional per-point LAS number of returns for the originating pulse. */
  returnCount?: Uint8Array;
  /** Optional per-point LAS scan angle, in degrees. */
  scanAngle?: Float32Array;
  /** Optional per-point LAS user data byte. */
  userData?: Uint8Array;
  /** Optional per-point LAS scanner channel (extended point formats only). */
  scannerChannel?: Uint8Array;
  /** Optional per-point LAS scan direction flag (0 or 1). */
  scanDirection?: Uint8Array;
  /** Optional per-point LAS edge-of-flight-line flag (0 or 1). */
  edgeOfFlightLine?: Uint8Array;
  /**
   * Optional per-point attribute validity mask: bit 0 = colour invalid,
   * bit 1 = intensity invalid, bit 2 = GPS time invalid (see
   * {@link ATTR_COLOUR_INVALID}). Absent means
   * every value is valid. The point keeps its geometry; the flagged value is
   * not a measurement and must not be displayed, summarised or exported as one.
   */
  attributeInvalid?: Uint8Array;
  /** Optional per-point LAS point source ID (the originating flight line). */
  pointSourceId?: Uint16Array;
  /** Optional per-point LAS GPS time, in the file's GPS-time encoding. */
  gpsTime?: Float64Array;
  /** Optional interleaved 16-bit rgb as the source stored it (full-fidelity decodes). */
  rgb16?: Uint16Array;
  /** Optional per-point near-infrared (full-fidelity decodes). */
  nir?: Uint16Array;
  /** Optional LAS Extra Bytes, the same width per point, as stored (full-fidelity decodes). */
  extraBytes?: Uint8Array;
  /** The LASF_Spec record 4 payload describing `extraBytes`, when the source had one. */
  extraBytesRecord?: Uint8Array;
  /**
   * Source acquisition topology, when the format carried one.
   *
   * A DEDICATED field rather than a member of `metadata`, deliberately.
   * `voxelDownsample` forwards `metadata` wholesale to the reduced cloud, so a
   * sidecar living there would arrive at a cloud of centroids still claiming
   * its links are exact, with nothing to notice. Standing alone, any reduction
   * has to name it to carry it.
   */
  organizedRange?: OrganizedRangeSet;
  /**
   * Scanner-setup sidecar (docs/observatory/SPEC.md §4 OB-INT-02): which
   * record range of this cloud came from which declared station.
   *
   * A DEDICATED field, sibling to {@link organizedRange} and for the same
   * reason: `voxelDownsample` and `clipCloud` both forward `metadata`
   * wholesale, so a station's record RANGE living inside `metadata` would
   * arrive at a reindexed cloud still claiming its old range. Standing alone,
   * a reindexing path has to name this field to carry it — and every one that
   * reindexes or subsets points (voxel downsample, clip) instead drops it
   * explicitly, since a station range answers "which of THESE positions", and
   * neither path preserves a station's records as one contiguous block.
   */
  acquisitionStations?: AcquisitionStationSet;
  /** The integer world-space origin that was subtracted from the positions. */
  origin: [number, number, number];
  /** Which file format this cloud was loaded from. */
  sourceFormat: SourceFormat;
  /** Display name (usually the source filename). */
  name: string;
  /**
   * The point count the source file's header declared. Kept so a later
   * integrity check can compare it against the actually-loaded count.
   */
  declaredPointCount?: number;
  sourceDeclaredPointCount?: number;
  /**
   * The point count actually decoded from the file, before any downsampling.
   * Survives voxel downsampling so the Health Check compares the file's
   * declared count against what was decoded — not against the reduced count.
   */
  decodedPointCount?: number;
  /**
   * v0.5.5 P12 — the decode stride the loader DELIBERATELY applied (the
   * budget-aware display-sample cap decodes one record per bucket of
   * `loadStride`). 1 / undefined = every record was read. Kept so the
   * Health Check can distinguish "decoded < declared because of the
   * display-sample cap" (informational) from "decode genuinely lost
   * points" (a real anomaly). Survives voxel downsampling.
   */
  loadStride?: number;
  /**
   * How the held points were reduced from the decoded records, when they
   * were. `'voxel-centroids'`: each point is the centroid of a voxel, so its
   * class is the first member's and it carries no per-record flags. Absent
   * for original records, a stride of them included.
   */
  pointReduction?: PointReduction;
  /** Class counts of the decoded records before the voxel pass; see {@link ClassSample}. */
  classSample?: ClassSample;
  /**
   * Where the codes came from, for a cloud rebuilt from another one (the parse
   * worker's reply, a voxel pass). Applied only with `classification`, and
   * current under the new cloud's frame: a caller copying stale derived codes
   * marks them stale after construction.
   */
  classMark?: ClassMark;
  /** Provenance metadata read from the file header, when available. */
  metadata?: CloudMetadata;
}

/**
 * In-memory representation of a loaded point cloud.
 *
 * Pure data: no rendering, no parsing. Positions are stored in local
 * coordinates; `origin` records the world-space shift that produced them.
 */
export class PointCloud {
  readonly positions: Float32Array;
  readonly colors?: Uint8Array;
  readonly intensity?: Uint16Array;
  /** Intensity as measured. See {@link PointCloudOptions.sourceIntensity}. */
  readonly sourceIntensity?: Float64Array;
  /**
   * Per-point ASPRS classification, backed privately so the only way to set it
   * after construction is {@link attachDerivedClassification} — which also
   * records that the codes are DERIVED (a heuristic), never confusing them with
   * a producer's classification. The public getter keeps the read API identical
   * to the former public field. Array CONTENTS stay mutable for the in-place
   * class editor (swap / polygon reclassify).
   */
  private _classification?: Uint8Array;
  private readonly _classificationFlags?: Uint8Array;
  /** Where the live codes came from; meaningful only while `_classification` exists. */
  private _classMark: ClassMark = { state: 'source', frame: 0 };
  /** Copy of the codes held before the first whole-scan replace (clear / derive). */
  private _originalClassification?: Uint8Array;
  /** Whether the codes in `_originalClassification` were marked edited. */
  private _originalEdited = false;
  /** Whether the codes in `_originalClassification` held hand edits made in this session. */
  private _originalHandEdits = false;
  /** Whether the codes in `_originalClassification` were of unknown origin. */
  private _originalOriginUnknown = false;
  /**
   * Whether the live codes hold hand edits made in this session (lasso, swap,
   * polygon or any per-point reclassify) that no load, Restore or Undo has
   * taken back. Kept by the class edit history (`classEditHistory.ts`): each
   * recorded step stores the value before and after it, so Undo and Redo put
   * it back exactly. A whole-scan clear or derive sets it false; a gap fill
   * moves it into `classMark.edited`.
   */
  classHandEdits = false;
  /** Frame changes this cloud has seen; derived codes from an earlier count are stale. */
  private _frameChanges = 0;
  readonly normals?: Float32Array;
  readonly returnNumber?: Uint8Array;
  readonly returnCount?: Uint8Array;
  readonly scanAngle?: Float32Array;
  readonly userData?: Uint8Array;
  readonly scannerChannel?: Uint8Array;
  readonly scanDirection?: Uint8Array;
  readonly edgeOfFlightLine?: Uint8Array;
  readonly attributeInvalid?: Uint8Array;
  readonly pointSourceId?: Uint16Array;
  readonly gpsTime?: Float64Array;
  readonly rgb16?: Uint16Array;
  readonly nir?: Uint16Array;
  readonly extraBytes?: Uint8Array;
  readonly extraBytesRecord?: Uint8Array;
  /** Source acquisition topology. See {@link PointCloudOptions.organizedRange}. */
  readonly organizedRange?: OrganizedRangeSet;
  /** Scanner-setup sidecar. See {@link PointCloudOptions.acquisitionStations}. */
  readonly acquisitionStations?: AcquisitionStationSet;
  /**
   * The world-space origin subtracted from the positions at load time.
   *
   * This never moves after construction. The in-place rebase that used to
   * rewrite it (and the Float32 buffer with it) is retired: mounting into a
   * shared project frame is now a Float64 placement held BESIDE the cloud
   * (`LayerSpatialTransform`, applied by the viewer per mesh and by
   * `projectXYZ` per read — see docs/architecture/float64-transform.md), so
   * `origin` and {@link sourceOrigin} stay equal for the object's life.
   * `origin` remains only because legacy call sites read it; new code names
   * the frame it means and uses `sourceOrigin` (`lint:position-access` holds
   * that surface).
   */
  readonly origin: [number, number, number];
  /**
   * The origin this cloud was LOADED with, fixed for the object's life.
   *
   * Project membership has to be reversible — a layer can have its
   * CRS overridden to something incompatible, be dropped from the frame,
   * moved to another project, exported in source coordinates, restored from a
   * session, or audited against its file — and every one of those needs the
   * frame the file actually declared, not the frame it currently sits in.
   */
  readonly sourceOrigin: readonly [number, number, number];
  readonly sourceFormat: SourceFormat;
  readonly name: string;
  readonly declaredPointCount?: number;
  readonly decodedPointCount?: number;
  readonly loadStride?: number;
  readonly pointReduction?: PointReduction;
  /**
   * Class counts of the decoded records before the voxel pass, set by the
   * loader when it reduced them. Shares use it while the classes are still the
   * source's (`model/classShareBasis.ts`).
   */
  classSample?: ClassSample;
  /**
   * For a streaming resident snapshot: the SOURCE's declared total, distinct
   * from `declaredPointCount` (which stays equal to the held count so the
   * Health Check reads the snapshot as internally consistent). The exporters'
   * scope disclosure reads this to state resident-of-source honestly.
   */
  readonly sourceDeclaredPointCount?: number;
  readonly metadata?: CloudMetadata;
  /**
   * Versioned content fingerprint of the source file (`io/sourceFingerprint`),
   * set once by the open before the cloud is attached. Null when the open had
   * no file bytes to take it from or a read failed.
   */
  sourceDigest: string | null = null;

  /**
   * Cached min/max bounds. Positions are immutable, so the O(n) scan in
   * `bounds()` runs at most once — it is otherwise repeated several times per
   * load (framing, the Scan Report, the project card).
   */
  private _bounds: {
    min: [number, number, number];
    max: [number, number, number];
  } | null = null;

  constructor(options: PointCloudOptions) {
    // Validate attribute lengths up front. A misaligned attribute array does
    // not crash — it silently maps the wrong colour / class / return / intensity
    // to each point and corrupts everything downstream (render, export, volume).
    // Reject it at the boundary instead, the same contract
    // `attachDerivedClassification` already enforces post-construction.
    const posLen = options.positions.length;
    if (posLen % 3 !== 0) {
      throw new Error(`PointCloud: positions length ${posLen} is not divisible by 3`);
    }
    const count = posLen / 3;
    const expectLength = (
      attr: string,
      value: ArrayLike<number> | undefined,
      expected: number,
    ): void => {
      if (value && value.length !== expected) {
        throw new Error(
          `PointCloud: ${attr} length ${value.length} does not match ${expected} ` +
            `(${count} points): attribute arrays would misalign to points.`,
        );
      }
    };
    expectLength('colors', options.colors, count * 3);
    expectLength('normals', options.normals, count * 3);
    expectLength('intensity', options.intensity, count);
    expectLength('classification', options.classification, count);
    expectLength('classificationFlags', options.classificationFlags, count);
    expectLength('returnNumber', options.returnNumber, count);
    expectLength('returnCount', options.returnCount, count);
    expectLength('scanAngle', options.scanAngle, count);
    expectLength('userData', options.userData, count);
    expectLength('scannerChannel', options.scannerChannel, count);
    expectLength('scanDirection', options.scanDirection, count);
    expectLength('edgeOfFlightLine', options.edgeOfFlightLine, count);
    expectLength('attributeInvalid', options.attributeInvalid, count);
    expectLength('pointSourceId', options.pointSourceId, count);
    expectLength('gpsTime', options.gpsTime, count);
    expectLength('rgb16', options.rgb16, count * 3);
    expectLength('nir', options.nir, count);
    expectLength('sourceIntensity', options.sourceIntensity, count);

    this.positions = options.positions;
    this.colors = options.colors;
    this.intensity = options.intensity;
    this.sourceIntensity = options.sourceIntensity;
    this._classification = options.classification;
    this._classificationFlags = options.classificationFlags;
    if (options.classMark && options.classification) this._classMark = { ...options.classMark, frame: options.classMark.frame === REPLACED_FRAME ? REPLACED_FRAME : 0 };
    this.normals = options.normals;
    this.returnNumber = options.returnNumber;
    this.returnCount = options.returnCount;
    this.scanAngle = options.scanAngle;
    this.userData = options.userData;
    this.scannerChannel = options.scannerChannel;
    this.scanDirection = options.scanDirection;
    this.edgeOfFlightLine = options.edgeOfFlightLine;
    this.attributeInvalid = options.attributeInvalid;
    this.pointSourceId = options.pointSourceId;
    this.gpsTime = options.gpsTime;
    this.rgb16 = options.rgb16;
    this.nir = options.nir;
    // An empty cloud (a clip that keeps nothing) carries an empty run, which is consistent.
    if (options.extraBytes && (count === 0 ? options.extraBytes.length !== 0 : options.extraBytes.length % count !== 0)) {
      throw new Error(`PointCloud: extraBytes has ${options.extraBytes.length} bytes for ${count} points`);
    }
    this.extraBytes = options.extraBytes;
    this.extraBytesRecord = options.extraBytesRecord;
    this.organizedRange = options.organizedRange;
    this.acquisitionStations = options.acquisitionStations;
    this.origin = options.origin;
    // A COPY, deliberately. Nothing in this class writes either origin any
    // more, but the caller still holds a reference to its own array — a copy
    // keeps the record that exists to outlive the caller from being writable
    // through it.
    this.sourceOrigin = [options.origin[0], options.origin[1], options.origin[2]];
    this.sourceFormat = options.sourceFormat;
    this.name = options.name;
    this.declaredPointCount = options.declaredPointCount;
    this.decodedPointCount = options.decodedPointCount;
    this.loadStride = options.loadStride;
    this.pointReduction = options.pointReduction;
    this.classSample = options.classSample;
    this.sourceDeclaredPointCount = options.sourceDeclaredPointCount;
    this.metadata = withCheckedMercator(options.metadata, this);
  }

  /** Number of points: three position components per point. */
  get pointCount(): number {
    return this.positions.length / 3;
  }

  /** Per-point classification flags, when the source carried them. */
  get classificationFlags(): Uint8Array | undefined {
    return this._classificationFlags;
  }

  /** Per-point ASPRS classification (original from the file, or derived). */
  get classification(): Uint8Array | undefined {
    return this._classification;
  }

  /**
   * Whether the classification was DERIVED by the viewer's heuristic
   * classifier rather than read from the source file. Callers surface this so
   * derived codes are never presented as a producer's authoritative
   * classification (legend badge, export provenance).
   */
  get classificationIsDerived(): boolean {
    return this.classificationProvenance === 'derived';
  }

  /**
   * Where the live classification came from: the source file, the source
   * codes cleared in the viewer (class 1, plus any later hand edits), the
   * viewer's heuristic classifier, or nothing at all.
   */
  get classificationProvenance(): ClassificationState {
    return this._classification ? this._classMark.state : 'none';
  }

  /**
   * The live provenance as a {@link ClassMark}, for an undo step to keep.
   * Undo and redo assign a recorded mark back, frame count included, so
   * derived codes from a replaced frame come back stale rather than current.
   */
  get classMark(): ClassMark {
    return this._classMark;
  }

  set classMark(mark: ClassMark) {
    this._classMark = mark;
  }

  /** `methodRegistry` id@version of the classifier behind DERIVED codes. */
  get derivedMethod(): string | undefined {
    return this._classMark.method;
  }

  /**
   * The codes held before the first whole-scan replace (clear or derive) in
   * this session, hand edits made before it included, kept so "Restore earlier
   * classes" can bring them back. Costs one byte per point once taken;
   * undefined until then.
   */
  get originalClassification(): Uint8Array | undefined {
    return this._originalClassification;
  }

  /**
   * Move the live codes to a new provenance after a whole-scan edit (clear,
   * derive, restore). The new state is current under the frame in force now,
   * and `method` names the classifier behind derived codes. `before` holds the
   * codes the edit replaced: the first move away from the source keeps a copy
   * of them as {@link originalClassification}. Undo and redo assign a
   * recorded {@link classMark} instead.
   */
  setClassificationState(state: ClassState, method?: string, before?: Uint8Array, run?: DerivedRunMark): void {
    if (before && !this._originalClassification && this._classMark.state === 'source' && state !== 'source') {
      this._originalClassification = before.slice();
      this._originalEdited = this._classMark.edited === true;
      this._originalHandEdits = this.classHandEdits;
      this._originalOriginUnknown = this._classMark.originUnknown === true;
    }
    // The edited mark stays with codes that keep the edited ones: a restore
    // of the original, and a gap fill that keeps the producer classes (or
    // kept codes edited by hand in this session, `classHandEdits`). A run
    // that says its codes hold hand edits (`run.edited`) is marked edited.
    const { edited: runEdited, ...runMark } = run ?? {};
    const edited = state === 'source'
      ? (this._originalClassification ? this._originalEdited : this._classMark.edited === true)
      : state === 'derived' && (runEdited === true || (run?.filled === true && (this._classMark.edited === true || this.classHandEdits)));
    // An unknown origin comes back only with the codes it was read with.
    const originUnknown = state === 'source' && (this._originalClassification ? this._originalOriginUnknown : this._classMark.originUnknown === true);
    this._classMark = { state, frame: this._frameChanges, method, ...(state === 'derived' ? runMark : undefined), ...(edited ? { edited: true } : {}), ...(originUnknown ? { originUnknown: true } : {}) };
    // A restore brings back the hand edits the kept codes held; a clear or derive replaces them.
    this.classHandEdits = state === 'source' && (this._originalClassification ? this._originalHandEdits : this.classHandEdits);
  }

  /** Mark the live codes as edited by hand before they were read (see {@link ClassMark.edited}). */
  markClassesEdited(): void {
    this._classMark = { ...this._classMark, edited: true };
  }

  /** Mark the live derived codes as made in a frame replaced before they were read (see {@link REPLACED_FRAME}). */
  markClassFrameReplaced(): void {
    if (this._classMark.state === 'derived') this._classMark = { ...this._classMark, frame: REPLACED_FRAME };
  }

  /** Mark the live source codes as of unknown origin (see {@link ClassMark.originUnknown}). */
  markClassOriginUnknown(): void {
    if (this._classMark.state === 'source') this._classMark = { ...this._classMark, originUnknown: true };
  }

  /** Whether the live codes are the producer's classes as delivered (see {@link producerClassesIntact}). */
  get producerClassesIntact(): boolean {
    return producerClassesIntact(this);
  }

  /** Whether the codes a restore would bring back, or the live source codes, are of unknown origin. */
  get sourceClassOriginUnknown(): boolean {
    return this._originalClassification ? this._originalOriginUnknown : this._classMark.state === 'source' && this._classMark.originUnknown === true;
  }

  /**
   * Attach a heuristic, derived classification to a cloud that had none (or
   * replace a prior derived one). Marks the cloud as carrying DERIVED codes.
   * Rejects a length mismatch rather than silently misaligning codes to points.
   */
  attachDerivedClassification(codes: Uint8Array, method?: string, run?: DerivedRunMark): void {
    if (codes.length !== this.pointCount) {
      throw new Error(
        `attachDerivedClassification: ${codes.length} codes for ` +
          `${this.pointCount} points: length mismatch.`,
      );
    }
    // Replacing the source codes keeps a copy of them, as an in-place replace
    // does, so export can still read the producer codes the derive kept.
    const before = this._classification;
    this._classification = codes;
    // A fresh derive is BY DEFINITION current: it ran under the frame in force
    // now, so whatever invalidated the previous codes no longer applies.
    this.setClassificationState('derived', method, before !== codes ? before : undefined, run);
  }

  /** Undo of a first attach: drop the codes and return them for a Redo. */
  detachClassification(): Uint8Array | undefined {
    const codes = this._classification;
    this._classification = undefined;
    return codes;
  }

  /**
   * Whether the attached DERIVED classification belongs to a frame the
   * application has since replaced.
   *
   * `classifierOptions` restates physical metre thresholds in source units, so
   * derived codes only mean what they say in the frame they were derived under.
   * When this is true the codes stay attached — they are the user's work, and
   * the legend and class colours keep reading them — but they are withheld from
   * any new analytical computation until a re-derive succeeds.
   */
  get derivedClassificationFrameInvalid(): boolean {
    return this.classificationIsDerived && this._classMark.frame !== this._frameChanges;
  }

  /**
   * Record that the frame changed. Derived codes made before this call belong
   * to the replaced frame: the live ones, and any that an undo or redo brings
   * back later, so the count advances whatever the live codes are.
   *
   * It costs a producer's classification nothing: those thresholds are the
   * producer's, not a restatement of metres in this frame's units.
   */
  markDerivedClassificationFrameInvalid(): void {
    this._frameChanges++;
  }

  /**
   * The world coordinate of point `index`, as `positions[index] + sourceOrigin`.
   *
   * Both terms are fixed at construction and nothing rewrites either
   * (float64-transform.md invariant 2), so this holds for the object's life —
   * mounted or not. Placement into a project frame is data ABOUT the layer
   * and never enters this sum; the project-frame lift is {@link projectXYZ}.
   *
   * Pass `out` to avoid allocating a tuple per point in a hot loop.
   */
  worldXYZ(
    index: number,
    out: [number, number, number] = [0, 0, 0],
  ): [number, number, number] {
    const base = index * 3;
    if (index < 0 || base + 2 >= this.positions.length) {
      throw new RangeError(`worldXYZ: index ${index} out of range for ${this.positions.length / 3} points`);
    }
    out[0] = this.positions[base] + this.sourceOrigin[0];
    out[1] = this.positions[base + 1] + this.sourceOrigin[1];
    out[2] = this.positions[base + 2] + this.sourceOrigin[2];
    return out;
  }

  /**
   * The project-local coordinate of point `index` under a layer transform:
   * source-local position plus the Float64 `sourceToProject` translation,
   * computed at read time. The buffer is never written
   * (docs/architecture/float64-transform.md), so with the identity transform
   * — the single-layer case — this is bit-identical to the raw source-local
   * position, which is what made each consumer migration onto it a provable
   * no-op, and setting then clearing a transform cannot lose anything:
   * nothing was re-quantised.
   *
   * Takes the transform as an argument rather than storing it: placement is
   * data ABOUT the layer, owned by the project frame, and a cloud must not
   * carry a second copy that can drift from it.
   *
   * Pass `out` to avoid allocating a tuple per point in a hot loop.
   */
  projectXYZ(
    index: number,
    transform: { readonly sourceToProject: readonly [number, number, number] },
    out: [number, number, number] = [0, 0, 0],
  ): [number, number, number] {
    const base = index * 3;
    if (index < 0 || base + 2 >= this.positions.length) {
      throw new RangeError(`projectXYZ: index ${index} out of range for ${this.positions.length / 3} points`);
    }
    out[0] = this.positions[base] + transform.sourceToProject[0];
    out[1] = this.positions[base + 1] + transform.sourceToProject[1];
    out[2] = this.positions[base + 2] + transform.sourceToProject[2];
    return out;
  }

  /**
   * The worst-case Float32 step size this cloud's coordinates would land on
   * if its positions were rewritten onto `target`, in source units, split by
   * axis group.
   *
   * The in-place rewrite this models is RETIRED — mounting is a Float64
   * placement that never touches the buffer (float64-transform.md) — but the
   * mount-refusal gates in LayerService still read this figure as a
   * conservative admission rule: a mount that would have cost more than a
   * millimetre under the old mechanism is still refused, until step 6
   * (browser verification of two-layer placement) revisits the gates along
   * with `MULTI_LAYER_MOUNT_ENABLED`.
   *
   * The model: positions are Float32, so an offset written into them spends
   * mantissa the residual was using. The cost is set by how far the layer
   * moves plus its own extent — NOT by the absolute coordinate — so a lone
   * georeferenced scan anchored on its own origin pays nothing, while layers
   * 100 km apart give up a millimetre.
   *
   * Horizontal (worst of X/Y) and vertical (Z) are reported SEPARATELY because
   * a compound CRS measures them in different units — feet across, metres up.
   * Collapsing them to one worst number left the caller converting a Z step
   * through the horizontal unit: on feet-over-metres a 1.95 mm height error
   * read as 0.6 mm and passed a gate named for a millimetre.
   */
  rebaseQuantum(target: readonly [number, number, number]): {
    horizontal: number;
    vertical: number;
  } {
    const b = this.bounds();
    const stepOn = (a: number): number => {
      const shift = this.origin[a] - target[a];
      const reach = Math.max(Math.abs(b.min[a] + shift), Math.abs(b.max[a] + shift));
      // Float32 carries a 24-bit significand: the step at magnitude m is
      // 2^(floor(log2 m) - 23). Zero magnitude has no step to speak of.
      return reach > 0 ? 2 ** (Math.floor(Math.log2(reach)) - 23) : 0;
    };
    return {
      horizontal: Math.max(stepOn(0), stepOn(1)),
      vertical: stepOn(2),
    };
  }

  /**
   * The local-coordinate min/max bounds over all positions.
   *
   * The scan is computed once and cached; each call returns a fresh copy, so a
   * caller can never corrupt the cached value.
   */
  bounds(): { min: [number, number, number]; max: [number, number, number] } {
    if (this._bounds === null) {
      // No points to span. A min/max reduction over zero elements would leave
      // the seeds at ±Infinity, and the half-open box that produces yields a
      // NaN centre and radius when a caller frames it. Return a finite,
      // degenerate box at the origin so every downstream consumer (camera
      // framing, bounding sphere) gets safe numbers. The parse pipeline already
      // rejects empty clouds; this is the defence in depth for any that slip
      // through (a streaming source, a programmatic construction).
      if (this.positions.length === 0) {
        this._bounds = { min: [0, 0, 0], max: [0, 0, 0] };
        return { min: [0, 0, 0], max: [0, 0, 0] };
      }
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < this.positions.length; i += 3) {
        for (let axis = 0; axis < 3; axis++) {
          const v = this.positions[i + axis];
          // Skip non-finite coordinates. A malformed binary file (PLY/PCD/E57)
          // or a bad reprojection can leave a ±Infinity: NaN is already ignored
          // by the comparisons below, but +Infinity > max sets max = Infinity and
          // blows the box out to infinity, making the camera frame to nothing.
          if (!Number.isFinite(v)) continue;
          if (v < min[axis]) min[axis] = v;
          if (v > max[axis]) max[axis] = v;
        }
      }
      // If an axis had no finite coordinate at all, its seed survives (±Infinity).
      // Collapse such an axis to a finite degenerate span so every downstream
      // consumer (framing, bounding sphere) still gets safe numbers.
      for (let axis = 0; axis < 3; axis++) {
        if (!Number.isFinite(min[axis]) || !Number.isFinite(max[axis])) {
          min[axis] = 0;
          max[axis] = 0;
        }
      }
      this._bounds = { min, max };
    }
    const { min, max } = this._bounds;
    return {
      min: [min[0], min[1], min[2]],
      max: [max[0], max[1], max[2]],
    };
  }
}

/** `metadata` with the scale of a Mercator grid checked at the cloud's northings. */
function withCheckedMercator(metadata: CloudMetadata | undefined, cloud: PointCloud): CloudMetadata | undefined {
  const crs = metadata?.crs;
  if (!crs || !mercatorDefinitionOf(crs) || cloud.pointCount === 0) return metadata;
  const { min, max } = cloud.bounds();
  return { ...metadata, crs: withMercatorScale(crs, min[1] + cloud.sourceOrigin[1], max[1] + cloud.sourceOrigin[1]) };
}
