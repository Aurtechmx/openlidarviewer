/**
 * session.ts
 *
 * The OpenLiDARViewer inspection-session file format — a single JSON document
 * carrying saved camera views, placed measurements, and annotations, so a
 * working inspection can be exported to a file and imported again later.
 *
 * Schema v2 supersedes the original measurement-session format (v1): it
 * adds annotations and gives saved views names. `parseSession` reads BOTH
 * versions, so every legacy session still imports with no loss — a v1 file
 * simply yields zero annotations and views with generated names.
 *
 * Pure — no three.js, no DOM — unit-tested in Node. (The render-layer types it
 * imports, `Measurement` / `Annotation` and friends, are themselves pure.)
 */

import { parseMeshUpChoices, type MeshUpChoice } from '../model/meshUp';
import { mayBeOneNumber } from './delimitedText';
import { parseFileRead } from './sessionFileRead';
import { canonicalSource } from '../model/sourceCredit';
import { parseSessionCredits, type SessionSourceCredit } from './sessionCredits';
import type {
  Measurement,
  MeasurementKind,
  ProfileChartSample,
  UnitSystem,
  Vec3,
  VolumeRecord,
} from '../render/measure/types';
import {
  MIN_POINTS,
  checkedVolumeRecord,
  savedVolumeFigures,
  volumeFieldsProblem,
  volumeFiguresProblem,
  withheldVolumeRecord,
} from '../render/measure/types';
import type {
  ProfileClassificationKind,
  ProfileProvenance,
  ProfileUnitContext,
} from '../render/measure/profileProvenance';
import type { ProfileSectionScope } from '../render/measure/profileSectionSnapshot';
import type { MeasurementTrust, TrustGrade } from '../render/measure/measurementTrust';
import type { Annotation, SavedCameraState, Vec3Object } from '../render/annotate/types';
import { freshAnnotationId, isAnnotationType } from '../render/annotate/types';
import { parseIssueDetails } from '../render/annotate/issueWorkflow';
import { parseAttachmentRefs } from '../model/annotationAttachments';
import { parseTerrainFinding } from '../terrain/inspection/findingRecord';
import type { ColorMode } from '../render/colorModes';
import type { PointSizeMode } from '../render/pointStyle';
import type { CrsKind, ResolvedCrs } from '../geo/CoordinateTypes';
import { epsgCrsKind } from '../convert/epsg';
import type { CrsLinearUnit } from './crs';
import { UNIT_FACTORS } from '../units/units';
import { parseSourceRecord } from '../model/sourceRecord';
import { sessionContentFingerprint, sessionContentsDiffer } from './sourceFingerprint';
import type { BoxBounds } from '../render/measure/geometry';
import type { ClipBox, ClipMode } from '../render/clip/clipBox';
import { parseResolvedCrs } from './sessionCrs';
import {
  assertOwnershipWithinFrame,
  frameAnchorLayerId,
  frameLayer,
  parseSessionLayerSource,
  parseSessionProjectFrame,
  serializeSessionProjectFrame,
  streamedBesideLayers,
  unsavedCopyFrom,
} from './sessionFrame';
import type { SessionLayerSource, SessionProjectFrame } from './sessionFrame';
import { parseViewDisplay, type ViewDisplay } from './viewDisplay';
import { parseWorkOwnership, serializeWorkOwnership } from '../model/workOwnership';
import type { WorkOwnership } from '../model/workOwnership';
import { parseSourceReduction, parseWithheldReadCounts } from './withheldCountsJson';
import { parseWorkplaneSettings, type WorkplaneSettings } from '../model/workplaneSettings';
import { cleanJob, cleanProfileFields, isEmptyFields, type JobDetails } from '../model/deliverableFields';
import { sanitizeOverlayPrefs } from '../app/overlayRegistry';
import { isChoice, type SheetStyleChoice } from '../export/sheetKit/sessionStyle';
import { SESSION_FILE_MAX_BYTES, parseSessionClassChanges, writableClassChanges, type SessionClassChanges } from './sessionClassChanges';
import { MAX_ANNOTATION_TITLE_CHARS, MAX_SESSION_ID_CHARS, MAX_SESSION_NAME_CHARS, textWithinCap } from './sessionTextCaps';

/**
 * Current session-file schema version (v8). The history, oldest first: v3 added
 *   • the live camera state (not just saved views) so a re-import lands
 *     the viewer on the exact viewpoint the user saved;
 *   • render settings (point size, EDL, antialiasing, size mode) so the
 *     visual style is preserved across the round trip;
 *   • the active colour mode (RGB / intensity / elevation / etc.);
 *   • an optional cached scan-summary block (filename, point count, bounds,
 *     density, CRS label) that makes the file self-describing — open the
 *     .olvsession in a text editor and you can tell which scan it was
 *     captured against without loading anything.
 *
 * v7 turns each saved view from a camera bookmark into a restorable view
 * STATE: a view may carry the same display bundle the session records
 * globally (clip box, colour mode, class filter, point-filter windows,
 * render settings), so a paper can cite "Figure 3 = view state
 * 'north-scarp'" and a reviewer regenerates that exact framing AND display.
 * v7 also reserves the top-level `processingManifest` slot (opaque
 * passthrough) so the verifiable-processing workstream can populate it
 * without another version bump.
 *
 * v8 adds the PROJECT FRAME: one project origin plus a record per layer
 * (stable id, source fingerprint, display name, source origin, the Float64
 * transform into the project frame, CRS, up axis), and per-item ownership on
 * measurements and annotations. Through v7 a session described one scan with
 * one origin, so saved work had no way to say which layer it belonged to,
 * which is what blocked multi-layer mounting. v8 is the persistence half of
 * removing that block, and the mount is now on (see `LayerService.ts`).
 *
 * The per-annotation inspection workflow (`annotation.issue` — severity,
 * open/resolved status, observation date) is additive WITHIN v8 and carries no
 * bump. It adds one optional field, changes the meaning of none, and is only
 * emitted for annotations that have one, so a session with no issues keeps its
 * byte-shape exactly; a reader that predates it ignores an unknown key and
 * still gets every annotation. Bumping would instead make every file this app
 * writes unreadable to a v8 reader for a field that reader never needed.
 *
 * The Layers panel's groups (`layerGroups` — name, collapsed flag, and member
 * STABLE layer ids) are additive within v8 on the same terms, and are emitted
 * only when a group exists. Each group may also record its members' source
 * identity (`memberSources`), because a stable id is minted per page and a
 * fresh page finds the same scan only by its source facts.
 *
 * A profile measurement's provenance record (`measurement.profileProvenance` —
 * method, corridor version, sources by STABLE layer id, class policy, coverage,
 * units; see `render/measure/profileProvenance.ts`) is additive within v8 on
 * those same terms. It is one optional field on one measurement kind, emitted
 * only for a profile that carries one, so a session without one keeps its
 * byte-shape; a session that predates it parses with the field undefined and
 * loses nothing. It holds counts and identity only, never the accepted returns,
 * so it cannot grow with the size of the cloud it describes.
 *
 * The reference plane (`referencePlane`, see `model/workplaneSettings.ts`) is
 * additive within v8 on the same terms: a view setting, emitted only once the
 * plane has been used, and read field by field so a damaged block falls back to
 * the default (off) rather than failing the import.
 *
 * The sheet style (`sheetStyle`: light, dark or classic) is additive within v8
 * on the same terms: written with every session, read only when it is one of
 * the three styles, and a file without it leaves the page's style as it is.
 *
 * The job (`job`: project, client, place, date, status) and a profile's own
 * sheet words (`measurement.sheet`), see `model/deliverableFields.ts`, are
 * additive within v8 on the same terms, and are emitted only when set. The
 * company, logo and people of an export are never written to a session.
 *
 * The working classes of a loaded scan (`classChanges`, see
 * `io/sessionClassChanges.ts`) are additive within v8 on the same terms: one
 * optional field, emitted only when a loaded scan's classes differ from its
 * file, so a session without class changes keeps its byte-shape. A reader that
 * predates it (v0.7.1 and earlier) ignores the key, opens everything else, and
 * does not write the field back when it saves. A malformed field is refused
 * whole with a reason and never fails the import.
 *
 * Older v1..v7 files parse with no loss: the new optional fields just
 * read as undefined, and the Viewer falls back to its current state. A v7
 * file's work carries no owner, and `io/sessionOwnership.ts` attributes it to
 * the anchor layer with the assignment MARKED inferred rather than asserted.
 */
export const SESSION_VERSION = 8;

/** Keep only `id: boolean` entries with a short plain id; null when none survive. */
export function sanitizeOverlayVisibility(raw: unknown): Record<string, boolean> | null {
  return sanitizeOverlayPrefs(raw);
}

/** Schema versions `parseSession` can read. */
const SUPPORTED_VERSIONS: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 7, 8]);

/** the render-style snapshot the v3 schema captures. */
export interface SessionRenderSettings {
  pointSize: number;
  edlEnabled: boolean;
  edlStrength: number;
  pointSizeMode: PointSizeMode;
  antialiasing: boolean;
  /** Sun shading of the height colours. Absent: the session leaves shading as it is. */
  sunShading?: SessionSunShading;
}

/** Sun shading settings: strength 0 (off) to 1, direction clockwise from north, height above the horizon. */
export interface SessionSunShading {
  strength: number;
  azimuthDeg: number;
  altitudeDeg: number;
}

/**
 * a cached scan-summary block, optional. Lets the file be self-
 * describing (an analyst opening the .olvsession years later sees what
 * scan it captured) without requiring the source scan to be available.
 */
export interface SessionScanSummary {
  /** Source file display name. */
  fileName: string;
  /** Name of the ZIP the scan was read from; `fileName` and `sha256` are of the file inside it. */
  sourceArchive?: string;
  /** Set when the scan was an unsaved copy of a clip, held only in memory: the scan it was made from. */
  unsavedCopyOf?: string;
  /** The content fingerprint of that scan, when it has one. */
  unsavedCopyFingerprint?: string;
  /** The clip box of that copy, local to the scan it was made from: minimum X, Y, Z, then maximum. */
  unsavedCopyBox?: readonly number[];
  /** Source point count. */
  sourcePoints: number;
  /**
   * Source extents in the scan's OWN CRS linear units (width × depth × height) —
   * NOT metres. The writer stores the raw bounding-box spans (`b.max - b.min`)
   * with no unit conversion, so a foot-CRS scan records feet here. The unit is
   * disclosed by {@link crsUnit}; a metre value is never asserted. These raw
   * spans are what `matchSessionToScan` compares (`extentRelDiff`), so the
   * stored values must stay unconverted — this is a documentation correction
   * only, not a value change.
   */
  width: number;
  depth: number;
  height: number;
  /** CRS label, when known. */
  crs?: string;
  /**
   * Horizontal EPSG code, when known. Labels vary for one CRS, so the label
   * comparison is disclosure-only; CODES are canonical, so a difference here
   * is a conflict — a session made in one frame must not restore onto a scan
   * declaring another.
   */
  epsg?: number;
  /** Linear unit label, when known. */
  crsUnit?: string;
  /**
   * The scan's absolute bounds minimum (source origin plus the local minimum),
   * in source-CRS units. Two tiles with one name and one size differ here.
   */
  boundsMin?: [number, number, number];
  /**
   * The render origin of a scan streamed beside static layers. The saved views,
   * the camera and the clip box are local to it on that scan, and to the
   * session's origin on the static layers. Additive within v8.
   */
  streamOrigin?: [number, number, number];
  /** SHA-256 of the source bytes, when known at save time. */
  sha256?: string;
  /** Versioned fingerprint of sampled source bytes, distinct from a whole-file SHA-256. */
  contentFingerprint?: string;
  /** A remote stream's address without credentials, query and fragment. */
  sourceAddress?: string;
  /** The strong ETag the remote stream was served with. */
  strongEtag?: string;
}

/** Inclusive `[min, max]` point-filter windows persisted with a session. */
export interface SessionPointFilters {
  /** Elevation window in world/source units. */
  elevation?: readonly [number, number];
  /** Intensity window in raw intensity units. */
  intensity?: readonly [number, number];
}

/**
 * One layer group as a session records it.
 *
 * Membership is stored by STABLE layer id — the source-fingerprint identity
 * `model/layerIdentity.ts` mints and `owner` already uses — never by the
 * viewer's `cloud_N` handle. A viewer id is a slot number: reopening the same
 * project in another order would hand `cloud_1` to a different file, and the
 * group would silently restore around the wrong scan. A layer that carries no
 * proven identity is therefore left out of the written membership rather than
 * written under an id that means nothing next session.
 */
export interface SessionLayerGroup {
  /** The group's stable id, as minted by `LayerGroupStore`. */
  id: string;
  /** Display label. Non-blank; not required to be unique. */
  name: string;
  /** Whether the panel drew the group folded shut. Omitted when false. */
  collapsed?: boolean;
  /** Member STABLE layer ids, in join order. */
  memberIds: string[];
  /**
   * The source identity of members, keyed by `layerId` (one of `memberIds`):
   * the facts a fresh page matches an open layer on, since the stable ids
   * themselves are minted per page. Written only for a member that has one,
   * and omitted when there is none, so a group without it keeps its shape.
   */
  memberSources?: SessionLayerSource[];
}

/**
 * A flight path's geometry, the way a session keeps it: the CSV's own
 * coordinates, in the scan's CRS and units, kept in the same runs
 * `io/flightPathCsv.ts` reads (one run per unbroken part, two or more
 * positions each). A reopened session draws the same path with no CSV file
 * to re-read. Capped at {@link MAX_SESSION_FLIGHT_PATH_POINTS} positions in
 * all; the skip count and lines are kept so the status line reads the same.
 */
export interface SessionFlightPath {
  /** Source file display name. */
  name: string;
  /** One run of world XYZ triples per unbroken part of the path. */
  runs: readonly (readonly number[])[];
  /** Rows whose X, Y or Z could not be read. */
  skipped: number;
  /** The first lines (counting from 1) that were skipped, at most five. */
  skippedLines: readonly number[];
  /** How many lines may hold one number with a comma inside, and the first of them with its two values as written. */
  check?: { readonly lines: number; readonly line: number; readonly first: string; readonly next: string };
}

/**
 * v7 — everything a restorable view state carries. The session records this
 * bundle twice: once GLOBALLY (the flat optional fields on
 * {@link InspectionSession}, the live state at export time) and once PER
 * SAVED VIEW (the optional fields on {@link SavedView}), both through the
 * same sub-parsers so the two surfaces can never drift. `camera` is optional
 * here because a saved view keeps its camera in the required
 * `SavedView.camera` slot; the global path fills it in.
 *
 * Streaming honesty: restoring a bundle re-applies settings and re-renders —
 * on a streaming (COPC/EPT) cloud the resident node set varies with budget
 * and load order, so byte-identical point MEMBERSHIP is not guaranteed, only
 * the same camera/clip/colour/filter recipe over whatever is resident.
 */
export interface ViewStateBundle {
  camera?: SavedCameraState;
  render?: SessionRenderSettings;
  colorMode?: ColorMode;
  /** Hidden ASPRS class codes, same contract as `InspectionSession.classFilter`. */
  classFilter?: number[];
  pointFilters?: SessionPointFilters;
  clip?: ClipBox;
  /**
   * What was clear, and the colour mode of each layer (`io/viewDisplay.ts`).
   * Additive within v8. Absent in older files, whose missing fields leave the
   * scene as it is.
   */
  display?: ViewDisplay;
}

/**
 * A named, saved camera viewpoint. Since v7 it may carry the full display
 * bundle (clip, colour mode, class filter, point filters, render settings);
 * a bundle-free view serialises exactly as it did in v6 — `{ name, camera }`,
 * nothing else — so camera-only bookmarks keep their byte-shape.
 */
export interface SavedView extends Omit<ViewStateBundle, 'camera'> {
  name: string;
  camera: SavedCameraState;
  /**
   * The project-frame record of the scan a view was held for when the file was
   * saved, or of the static layer it shows when another scan was streamed beside
   * it. Additive within v8.
   */
  layerId?: string;
  /**
   * The project-frame record of the scan the clip box is on, when that is not
   * the camera's. The clip box is local to the origin of that record. Additive
   * within v8.
   */
  clipLayerId?: string;
  /** The session files the page read this view from, for `ViewBookmarksService.importedFrom`. Never written to a file. */
  importedFrom?: readonly ViewOrigin[];
}

/** A session file read by the page, and the place of a view in its list. */
export interface ViewOrigin {
  readonly file: File;
  readonly index: number;
}

/** A serialised OpenLiDARViewer inspection session. */
export interface InspectionSession {
  app: 'OpenLiDARViewer';
  /** Kept as `measurement-session` so the format change is purely additive. */
  kind: 'measurement-session';
  version: number;
  /** Vertical axis of the scan the session was captured in. */
  upAxis: 'y' | 'z';
  /** The cloud origin, so local coordinates can be made absolute on import. */
  origin: Vec3;
  /** Unit system that was active at export time. */
  unitSystem: UnitSystem;
  /** Saved camera viewpoints. */
  views: SavedView[];
  /** Placed measurements (vertices in local coordinates). */
  measurements: Measurement[];
  /** Placed annotations (positions in local coordinates). */
  annotations: Annotation[];
  /**
   * v3 — the live camera at export time (separate from `views`, which holds
   * the named bookmarks). On import the viewer flies to this pose, so the
   * round-trip preserves "where I was looking when I saved".
   */
  camera?: SavedCameraState;
  /**
   * The project-frame record of the scan the camera is on, when that is not the
   * scan `scanSummary` names; the camera is local to the origin of that record.
   * Absent, the camera is on the scan of the summary. Additive within v8.
   */
  cameraLayerId?: string;
  /** The same for {@link clip}. */
  clipLayerId?: string;
  /** v3 — point-style + EDL + antialiasing snapshot. */
  render?: SessionRenderSettings;
  /** v3 — the colour mode that was active at export time. */
  colorMode?: ColorMode;
  /** The sheet style (Light, Dark or Classic) shown when the session was saved. Additive within v8. */
  sheetStyle?: SheetStyleChoice;
  /**
   * v3 — cached source-scan metadata. Optional; useful for self-describing
   * `.olvsession` files (`fileName`, `sourcePoints`, extents, CRS label).
   */
  scanSummary?: SessionScanSummary;
  /**
   * v4 — the resolved CRS at export time, including its provenance
   * (source, confidence, userConfirmed flag, optional WKT). On import
   * the Viewer can re-seed its detector with this resolved value so
   * the user's earlier CRS choice round-trips without re-prompting.
   *
   * Strictly additive: a v3 file omits it; the Viewer falls back to its
   * own detection. A v4 file with a malformed `crs` field is parsed
   * tolerantly (dropped, not throwing) so a partly-broken file still
   * imports the parts that ARE valid.
   */
  crs?: ResolvedCrs;
  /**
   * v5 — the class-visibility filter at export time, as the list of ASPRS class
   * codes that were HIDDEN (0..255). On import the Viewer re-applies the filter
   * so a shared recipe reproduces "ground only" / "vegetation hidden" exactly as
   * the author left it. Strictly additive: absent ⇒ no filter (all classes
   * visible), the pre-v5 behaviour; an out-of-range or malformed entry is
   * dropped rather than throwing.
   */
  classFilter?: number[];
  /**
   * v6 — the point-filter windows active at export time: an elevation window
   * (world/source units) and an intensity window (raw units), each an inclusive
   * `[min, max]`. On import the Viewer re-applies them so a recipe reproduces
   * "only the ground band" / "hide the low-return noise" exactly. Strictly
   * additive: absent ⇒ no filter; a malformed window is dropped, not thrown.
   */
  pointFilters?: SessionPointFilters;
  /**
   * v5 — the clipping box at export time (region + mode + enabled). On import
   * the Viewer restores the clip so a shared recipe reproduces an isolation
   * slice or cut-away exactly. Strictly additive and tolerantly parsed: a
   * malformed box is dropped, not thrown.
   */
  clip?: ClipBox;
  /** What was clear, and the colour mode of each layer (`ViewStateBundle.display`). Additive within v8. */
  display?: ViewDisplay;
  /**
   * v6 — the app version that wrote the file (e.g. "0.5.2"). On import the
   * Viewer can tell whether a newer build would interpret the scan differently
   * and prompt the user to re-save. Strictly additive: a pre-v6 file omits it
   * and is treated as "an earlier version" (see `exportStaleness.ts`).
   */
  software?: string;
  /**
   * v7 — RESERVED for the verifiable processing manifest (the record of every
   * derivation applied to the scan, so a reviewer can audit how a published
   * number was produced). The slot is claimed here so the manifest workstream
   * can start writing it WITHOUT another coordinated version bump. Until that
   * lands the field is an opaque passthrough: the serializer emits whatever
   * the caller supplies verbatim, the parser copies it verbatim with no
   * validation, and no reader interprets it. Absent ⇒ omitted from the JSON
   * (byte-shape preserved).
   */
  processingManifest?: unknown;
  /**
   * The loaded layer's STABLE identity (audit item O). Generated at layer
   * creation and anchored on the source fingerprint — never derived from the
   * filename or the display label — so it survives a rename, a duplicate
   * filename, reordering, and this export/import round trip. Strictly additive
   * within v7: a session written before the field existed omits it and the
   * loader leaves it undefined, so the app assigns a fresh id on import. A
   * non-string value is dropped rather than thrown.
   */
  layerId?: string;
  /**
   * The layer's display LABEL at export time, stored separately from identity
   * (`layerId`) so a rename round-trips without ever touching the id. Additive
   * and tolerantly parsed like {@link layerId}.
   */
  layerName?: string;
  /**
   * The Layers panel's groups — the named, collapsible containers a user
   * arranged the loaded scans into, each holding stable layer ids (see
   * {@link SessionLayerGroup}).
   *
   * Additive WITHIN v8, no bump, for the same reason `annotation.issue` needed
   * none: it adds one optional field, changes the meaning of none, and is
   * emitted only when at least one group exists, so a session with no groups
   * keeps its byte-shape exactly and a reader that predates the field ignores
   * an unknown key and still gets every measurement, annotation and view.
   *
   * Tolerantly parsed like the other display fields: a malformed entry is
   * dropped, never thrown. A lost group costs an arrangement of rows; nothing
   * about where geometry is read back depends on it.
   */
  layerGroups?: SessionLayerGroup[];
  /** The reference plane's settings, a view setting; absent when it was never used. */
  referencePlane?: WorkplaneSettings;
  /** The job an exported drawing names (project, client, place, date, status). Additive within v8; emitted only when set. */
  job?: JobDetails;
  /**
   * Shown or hidden state of each generated scene overlay (contours, drainage
   * lines, access map), keyed by overlay id. Additive within v8 and read
   * version-independently: a file without it restores every overlay at its
   * default, and a non-boolean entry is dropped.
   */
  overlayVisibility?: Record<string, boolean>;
  /**
   * Where each credited layer's data came from and the credit it asks for.
   * Additive and version-independent on read; absent in files saved before it.
   */
  sourceCredits?: SessionSourceCredit[];
  /**
   * v8. The project frame: the one origin the project's layers map into, plus
   * a record per layer (see `io/sessionFrame.ts`). Present only for a session
   * that actually describes a project frame; absent means the pre-v8 reading
   * applies, where {@link origin} is the single frame everything is local to.
   *
   * Unlike every other optional field, this one is NOT tolerantly dropped when
   * malformed. A dropped display setting costs a display setting; a dropped or
   * repaired frame changes where saved geometry is read back, invisibly. An
   * inconsistent frame is therefore refused on read and on write.
   */
  projectFrame?: SessionProjectFrame;
  /**
   * The active scan's RESOLVED up axis at save and what settled it
   * (`geo/frame/layerUpFrame.ts`): a PLY under a CRS is Z-up by its CRS though
   * {@link upAxis}, the format's axis kept for matching, reads Y. Additive
   * within v8; absent in older files, whose stored heights follow `upAxis`.
   */
  upFrame?: SessionUpFrame;
  /**
   * The up axes the user chose for PLY and OBJ files with no coordinate
   * system, by content fingerprint (`model/meshUp.ts`). Additive within v8.
   */
  upChoices?: readonly MeshUpChoice[];
  /**
   * The working classes of each loaded scan whose classes differ from its
   * source file (`io/sessionClassChanges.ts`). Additive within v8; absent when
   * no loaded scan carries class changes.
   */
  classChanges?: SessionClassChanges;
  /**
   * The flight path shown over the scan at export time, if any. Additive
   * within v8; emitted only when a path is open. A session saved before it,
   * or one that was never shown a path, opens with none.
   */
  flightPath?: SessionFlightPath;
  /**
   * Set by the reader only, never written to a file: one sentence for each
   * item in the file that was not restored, for the import notice. Absent when
   * every item was read.
   */
  loadNotes?: string[];
}

/** A session's record of the active scan's resolved up axis. */
export interface SessionUpFrame {
  readonly axis: 'y' | 'z';
  readonly basis: 'specification' | 'crs' | 'chosen' | 'detected' | 'explicit' | 'unresolved';
}

const UP_BASES: ReadonlySet<string> = new Set(['specification', 'crs', 'chosen', 'detected', 'explicit', 'unresolved']);

/** A session's `upFrame`, or undefined when absent or malformed (it is a record, never a reading instruction). */
function parseUpFrame(raw: unknown): SessionUpFrame | undefined {
  if (!isRecord(raw)) return undefined;
  if ((raw.axis !== 'y' && raw.axis !== 'z') || typeof raw.basis !== 'string' || !UP_BASES.has(raw.basis)) return undefined;
  return { axis: raw.axis, basis: raw.basis as SessionUpFrame['basis'] };
}

const KINDS: ReadonlySet<MeasurementKind> = new Set([
  'distance',
  'polyline',
  'area',
  'height',
  'angle',
  'slope',
  // v0.5.6 fix: these were serialized (serializeSession emits the whole
  // Measurement) but the parser's whitelist silently dropped them on import,
  // losing profile / box / volume measurements and their specialised data.
  'profile',
  'box',
  'volume',
]);

/**
 * Serialise a session to a pretty-printed JSON string (always the current
 * `SESSION_VERSION`). Optional fields (`camera`, `render`, `colorMode`,
 * `scanSummary`, and the later additions) are included whenever the caller
 * supplied them; absent fields are omitted from the JSON to keep the
 * earlier-schema byte-shape unchanged for files that don't use the new
 * surface.
 */
// `isSessionFile` + `SESSION_EXTENSION` live in the tiny eager `./sessionFile`
// module so the file router doesn't drag this parser into the initial bundle;
// re-exported here so existing importers keep working.
export { isSessionFile, SESSION_EXTENSION } from './sessionFile';

export function serializeSession(
  session: Omit<InspectionSession, 'app' | 'kind' | 'version'>,
): string {
  const doc: InspectionSession = {
    app: 'OpenLiDARViewer',
    kind: 'measurement-session',
    version: SESSION_VERSION,
    upAxis: session.upAxis,
    origin: session.origin,
    unitSystem: session.unitSystem,
    // v7 — each view re-serialised through the same emit-only-when-set
    // discipline as the top-level fields, so a camera-only view stays
    // byte-identical to its v6 form.
    views: session.views.map(serializeSavedView),
    // v8. Ownership is validated on the way out, never rewritten. Work that
    // carries no owner is passed through as the SAME object, so a session with
    // no ownership keeps its pre-v8 byte-shape exactly.
    measurements: session.measurements.map((m) => withCheckedOwner(m, `Measurement ${m.id}`)),
    annotations: session.annotations.map((a) => withCheckedOwner(a, `Annotation ${a.id}`)),
  };
  if (session.camera) doc.camera = session.camera;
  if (session.camera && session.cameraLayerId) doc.cameraLayerId = session.cameraLayerId;
  if (session.render) doc.render = session.render;
  if (session.colorMode) doc.colorMode = session.colorMode;
  if (session.sheetStyle) doc.sheetStyle = session.sheetStyle;
  if (session.scanSummary) doc.scanSummary = session.scanSummary;
  if (session.crs) doc.crs = session.crs;
  // v5 — class-visibility filter. Only emitted when something is actually
  // hidden, so an unfiltered session keeps the pre-v5 byte-shape.
  const hidden = sanitizeClassFilter(session.classFilter);
  if (hidden.length > 0) doc.classFilter = hidden;
  // v6 — point-filter windows, only the ones actually set.
  const pf = sanitizePointFilters(session.pointFilters);
  if (pf) doc.pointFilters = pf;
  // v5 — the clipping box, only when one is present (enabled or not, so a
  // disabled-but-positioned clip round-trips its geometry).
  if (session.clip) doc.clip = session.clip;
  if (session.clip && session.clipLayerId) doc.clipLayerId = session.clipLayerId;
  const display = session.display && parseViewDisplay(session.display, doc, isColorMode);
  if (display) doc.display = display;
  // v6 — the producing app version, only when the caller supplies it.
  if (typeof session.software === 'string' && session.software !== '') {
    doc.software = session.software;
  }
  // v7 — reserved manifest slot, opaque passthrough (see the field docs).
  // `null` counts as absent so a JSON-roundtripped "no manifest" can't emit
  // a literal null and change the byte-shape.
  if (session.processingManifest != null) {
    doc.processingManifest = session.processingManifest;
  }
  // Stable layer identity (audit item O) — emitted only when set, so a session
  // that carries no id keeps the earlier byte-shape.
  if (typeof session.layerId === 'string' && session.layerId !== '') {
    doc.layerId = session.layerId;
  }
  if (typeof session.layerName === 'string' && session.layerName !== '') {
    doc.layerName = session.layerName;
  }
  // Layer groups — through the same sanitiser the reader uses, so this app can
  // never write an arrangement it would itself drop on the way back in. Only
  // emitted when a group survives, keeping the no-groups byte-shape.
  const groups = sanitizeLayerGroups(session.layerGroups);
  if (groups.length > 0) doc.layerGroups = groups;
  if (session.referencePlane) doc.referencePlane = session.referencePlane;
  // The job's own fields (project, client, place, date, status); only when any is set.
  const job = cleanJob(session.job);
  if (!isEmptyFields(job)) doc.job = job;
  const overlayVisibility = sanitizeOverlayVisibility(session.overlayVisibility);
  if (overlayVisibility) doc.overlayVisibility = overlayVisibility;
  const sourceCredits = parseSessionCredits(session.sourceCredits);
  if (sourceCredits.length > 0) doc.sourceCredits = sourceCredits;
  const flightPath = sanitizeSessionFlightPath(session.flightPath);
  if (flightPath) doc.flightPath = flightPath;
  if (session.upFrame) doc.upFrame = { axis: session.upFrame.axis, basis: session.upFrame.basis };
  if (session.upChoices?.length) doc.upChoices = session.upChoices.map(({ content, axis }) => ({ content, axis }));
  const classChanges = writableClassChanges(session.classChanges);
  if (classChanges) doc.classChanges = classChanges;
  // v8. The project frame, validated here as well as on read, so this app can
  // never write a session it would itself refuse to open.
  if (session.projectFrame) {
    const frame = serializeSessionProjectFrame(session.projectFrame);
    assertOwnershipWithinFrame(frame, doc.measurements, 'measurements');
    assertOwnershipWithinFrame(frame, doc.annotations, 'annotations');
    doc.projectFrame = frame;
  }
  return JSON.stringify(doc, null, 2);
}

/**
 * Pass a measurement or annotation through the ownership check unchanged.
 *
 * Returns the SAME object when there is no owner, which is what keeps the
 * pre-v8 byte-shape intact for work that carries none. An owner that would not
 * survive its own parser throws rather than being dropped: dropping it would
 * turn a stated attribution into an inferred one on the next import, and the
 * work would be read in whatever frame happened to be open.
 */
function withCheckedOwner<T extends { owner?: WorkOwnership }>(item: T, context: string): T {
  if (item.owner === undefined) return item;
  return { ...item, owner: serializeWorkOwnership(item.owner, context) };
}

/**
 * Emit one saved view with the v7 optional bundle applied field-by-field:
 * `name` + `camera` always (the v6 shape), then each bundle field ONLY when
 * it carries something — the same sanitisers as the top-level fields, so an
 * empty class filter or a window-less point-filter block is dropped rather
 * than serialised as noise.
 */
function serializeSavedView(view: SavedView): SavedView {
  const doc: SavedView = { name: view.name, camera: view.camera };
  if (view.render) doc.render = view.render;
  if (view.colorMode) doc.colorMode = view.colorMode;
  const hidden = sanitizeClassFilter(view.classFilter);
  if (hidden.length > 0) doc.classFilter = hidden;
  const pf = sanitizePointFilters(view.pointFilters);
  if (pf) doc.pointFilters = pf;
  if (view.clip) doc.clip = view.clip;
  if (view.layerId) doc.layerId = view.layerId;
  if (view.clip && view.clipLayerId) doc.clipLayerId = view.clipLayerId;
  const display = view.display && parseViewDisplay(view.display, doc, isColorMode);
  if (display) doc.display = display;
  return doc;
}

/**
 * Parse and validate a session JSON string. Throws an `Error` with a clear,
 * user-facing message on anything structurally wrong; individual malformed
 * measurements or annotations are dropped rather than failing the whole
 * import. Schema v1 (measurement-only) and v2 are both accepted.
 */
/**
 * Read the session's vertical axis, refusing anything else.
 *
 * This decides which component of a rebase delta is elevation (`elevDelta`
 * below), so a wrong value silently reinterprets the height of every restored
 * measurement. The previous `=== 'z' ? 'z' : 'y'` turned a missing, misspelled
 * or corrupted value into Y-up with no warning. Every session this app writes
 * carries an explicit 'y' or 'z', so anything else means the file was
 * hand-edited, truncated or written by something else — none of which is a
 * reason to guess at the vertical axis.
 */
function parseUpAxis(raw: unknown): 'y' | 'z' {
  if (raw === 'z' || raw === 'y') return raw;
  throw new Error(
    `Session up-axis is ${JSON.stringify(raw)}; expected "y" or "z". ` +
      `The file is not opened: the up-axis sets which direction every ` +
      `restored measurement treats as elevation.`,
  );
}

/**
 * The world offset every restored point is rebased by. Absent reads as zero
 * (files that predate it); present but not three finite numbers is refused,
 * because reading it as zero would move every measurement by the scan's whole
 * georeferenced offset.
 */
function parseOrigin(raw: unknown): Vec3 {
  if (raw === undefined) return [0, 0, 0];
  if (isVec3(raw)) return [raw[0], raw[1], raw[2]];
  throw new Error(
    `Session not opened: its origin is not three finite numbers (${JSON.stringify(raw)?.slice(0, 80)}). ` +
      `Restored measurements are placed from the origin, so the file cannot be read.`,
  );
}

// --- session resource ceilings ---------------------------------------------
// A shared, corrupt or hostile `.olvsession` is untrusted input. These cap the
// dimensions an over-large file can blow up on; each is far beyond any real
// session and refuses the file BEFORE the value reaches app state. (The whole-
// file byte ceiling is enforced one layer up, in `app/sessionIo.ts`, on the
// File's size before this parser ever reads it.)

/** Hard cap on parsed list lengths (views, measurements, chart samples, annotations) — a hostile/corrupt file can't hang the tab. */
export const MAX_SESSION_ITEMS = 100_000;

/**
 * Cap on the number of measurements one session may carry. A real survey holds
 * hundreds to a few thousand; 20k is well past any genuine session. It REFUSES
 * rather than truncates: silently dropping
 * the tail of a measurement list would hand back a different set of results
 * than the file recorded.
 */
export const MAX_SESSION_MEASUREMENTS = 20_000;

/**
 * Cap on a SINGLE measurement's vertex list. A real measurement holds at most a
 * few thousand hand-placed / traced vertices, so a million is orders beyond any
 * legitimate one while still bounding the per-measurement heap: one hostile
 * entry carrying tens of millions of points would otherwise OOM the tab — an
 * allocation the `importSession` try/catch can't catch, because the tab dies
 * first.
 */
export const MAX_MEASUREMENT_POINTS = 1_000_000;

/**
 * Cap on the positions one session's flight path may carry, matching the
 * per-file cap `io/flightPathCsv.ts` itself reads under (`MAX_FLIGHT_PATH_ROWS`),
 * so a session can never hold more than a single read of the CSV could ever
 * produce.
 */
export const MAX_SESSION_FLIGHT_PATH_POINTS = 1_000_000;

/**
 * Refuse a list longer than the reader holds. Cutting it would reopen a
 * different record than the one saved, and the next save would make that
 * permanent.
 */
function withinCap<T>(list: T[], cap: number, what: string): T[] {
  if (list.length > cap) {
    throw new Error(
      `Session lists ${list.length.toLocaleString('en-US')} ${what}, above the `
        + `${cap.toLocaleString('en-US')} this viewer will load. `
        + 'None of the file is loaded.',
    );
  }
  return list;
}

/**
 * Cap on the opaque `processingManifest`'s serialized size. The slot is passed
 * through verbatim (never validated), so a size bound is the only guard on it; a
 * real manifest is a few KB of provenance, so 4 MB is far above any legitimate
 * one while rejecting a slot inflated to exhaust memory.
 */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

/** True when the opaque manifest serialises within the byte cap; a non-serialisable or over-cap value is rejected (dropped, treated as absent). */
export function withinManifestByteCap(manifest: unknown): boolean {
  try {
    return JSON.stringify(manifest).length <= MAX_MANIFEST_BYTES;
  } catch {
    return false;
  }
}

/**
 * Why a session file just written would be refused when it is opened again,
 * or null. The writer runs the reader's own checks, so every size and count
 * limit the reader enforces (the whole-file size, measurements, points per
 * measurement, items, text caps) is the limit a save is held to.
 */
export function sessionReopenProblem(json: string, maxBytes: number = SESSION_FILE_MAX_BYTES): string | null {
  const bytes = json.length * 3 <= maxBytes ? json.length : new TextEncoder().encode(json).length;
  if (bytes > maxBytes) {
    return `The session file would be ${Math.ceil(bytes / (1024 * 1024))} MiB, more than the ${Math.round(maxBytes / (1024 * 1024))} MiB this viewer opens.`;
  }
  try {
    parseSession(json);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'The session file would not open again.';
  }
}

export function parseSession(text: string): InspectionSession {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!isRecord(raw)) {
    throw new Error('Session file is empty or malformed.');
  }
  if (raw.app !== 'OpenLiDARViewer' || raw.kind !== 'measurement-session') {
    throw new Error('This file is not an OpenLiDARViewer session.');
  }
  if (typeof raw.version !== 'number' || !SUPPORTED_VERSIONS.has(raw.version)) {
    throw new Error(`Unsupported session version: ${String(raw.version)}.`);
  }
  const loadNotes: string[] = [];
  const out: InspectionSession = {
    app: 'OpenLiDARViewer',
    kind: 'measurement-session',
    version: SESSION_VERSION,
    upAxis: parseUpAxis(raw.upAxis),
    origin: parseOrigin(raw.origin),
    unitSystem: raw.unitSystem === 'imperial' ? 'imperial' : 'metric',
    views: parseViews(raw.views, loadNotes),
    measurements: parseMeasurements(raw.measurements, loadNotes),
    annotations: parseAnnotations(raw.annotations),
  };
  // v3 optional fields — older files leave them as undefined, the Viewer
  // falls back to its current state. Malformed fields are dropped (not
  // throwing) so a partly-broken v3 file still imports the parts that
  // ARE valid.
  if (isRecord(raw.camera)) out.camera = parseCameraState(raw.camera);
  const render = parseRenderSettings(raw.render);
  if (render) out.render = render;
  if (typeof raw.colorMode === 'string' && isColorMode(raw.colorMode)) {
    out.colorMode = raw.colorMode;
  }
  if (isChoice(raw.sheetStyle)) out.sheetStyle = raw.sheetStyle;
  const scanSummary = parseScanSummary(raw.scanSummary);
  if (scanSummary) out.scanSummary = scanSummary;
  // v4 — the resolved CRS at export time. Tolerantly parsed; a
  // malformed object is dropped without throwing so the rest of the
  // session still imports.
  const crs = parseResolvedCrs(raw.crs);
  if (crs) out.crs = crs;
  // v5 — class-visibility filter (hidden ASPRS codes). Tolerantly sanitised:
  // non-array, or out-of-range / duplicate entries are dropped, never thrown.
  const classFilter = sanitizeClassFilter(raw.classFilter);
  if (classFilter.length > 0) out.classFilter = classFilter;
  const pointFilters = sanitizePointFilters(raw.pointFilters);
  if (pointFilters) out.pointFilters = pointFilters;
  // v5 — the clipping box. Dropped (not thrown) if the box geometry is malformed.
  const clip = parseClipBox(raw.clip);
  if (clip) out.clip = clip;
  if (raw.display != null) {
    const display = parseViewDisplay(raw.display, raw, isColorMode);
    if (display) out.display = display;
    else loadNotes.push(displayLeftOut('the session'));
  }
  // v6 — the producing app version. A non-string is ignored (treated as absent).
  if (typeof raw.software === 'string' && raw.software !== '') {
    out.software = textWithinCap(raw.software, MAX_SESSION_ID_CHARS, 'a program version');
  }
  // v7 — reserved manifest slot: copied verbatim, never validated (opaque
  // passthrough until the processing-manifest workstream defines its shape).
  // Deliberately version-independent on read so a file that carries one is
  // never stripped by a round-trip.
  // Opaque passthrough (never validated), so the one guard on this untrusted
  // slot is its serialized SIZE — an over-cap manifest is dropped (treated as
  // absent) rather than carried, verbatim, into app state.
  if (raw.processingManifest != null && withinManifestByteCap(raw.processingManifest)) {
    out.processingManifest = raw.processingManifest;
  }
  // Stable layer identity — additive within v7, version-independent on read so a
  // file that carries it is never stripped by a round trip. A non-string is
  // ignored (treated as absent) rather than throwing.
  // Over-long text refuses the file (see `sessionTextCaps.ts`).
  if (typeof raw.layerId === 'string' && raw.layerId !== '') {
    out.layerId = textWithinCap(raw.layerId, MAX_SESSION_ID_CHARS, 'a layer id');
  }
  if (typeof raw.layerName === 'string' && raw.layerName !== '') {
    out.layerName = textWithinCap(raw.layerName, MAX_SESSION_NAME_CHARS, 'a layer name');
  }
  const upFrame = parseUpFrame(raw.upFrame);
  if (upFrame) out.upFrame = upFrame;
  const upChoices = parseMeshUpChoices(raw.upChoices);
  if (upChoices) out.upChoices = upChoices;
  // Untrusted like every field here; a malformed block comes back refused, with no layers.
  const classChanges = parseSessionClassChanges(raw.classChanges);
  if (classChanges) out.classChanges = classChanges;
  // Layer groups — additive within v8, version-independent on read like the
  // other additive fields, so a file that carries an arrangement is never
  // stripped by a round trip.
  const layerGroups = sanitizeLayerGroups(raw.layerGroups);
  if (layerGroups.length > 0) out.layerGroups = layerGroups;
  const referencePlane = parseWorkplaneSettings(raw.referencePlane);
  if (referencePlane) out.referencePlane = referencePlane;
  const job = cleanJob(raw.job);
  if (!isEmptyFields(job)) out.job = job;
  const overlayVisibility = sanitizeOverlayVisibility(raw.overlayVisibility);
  if (overlayVisibility) out.overlayVisibility = overlayVisibility;
  const sourceCredits = parseSessionCredits(raw.sourceCredits);
  if (sourceCredits.length > 0) out.sourceCredits = sourceCredits;
  const flightPath = sanitizeSessionFlightPath(raw.flightPath);
  if (flightPath) out.flightPath = flightPath;
  // v8. The project frame. Version-independent on read, like the other
  // additive fields, so a file that carries one is never stripped by a round
  // trip. An inconsistent frame THROWS (see `sessionFrame.ts`): it decides
  // where every owned measurement is read back, so there is nothing safe to
  // fall back to.
  if (raw.projectFrame != null) {
    out.projectFrame = parseSessionProjectFrame(raw.projectFrame);
    assertOwnershipWithinFrame(out.projectFrame, out.measurements, 'measurements');
    assertOwnershipWithinFrame(out.projectFrame, out.annotations, 'annotations');
  }
  knownPickLayers(out.measurements, out.projectFrame);
  // A camera or a clip box on a scan the file has no record of has no known place.
  const records = new Set(out.projectFrame?.layers.map((l) => l.layerId));
  const onRecord = (item: { clip?: ClipBox; clipLayerId?: string }, id: unknown, what: string): void => {
    if (typeof id !== 'string' || id === '' || !item.clip) return;
    if (records.has(id)) item.clipLayerId = id;
    else { delete item.clip; delete item.clipLayerId; loadNotes.push(`${what} was not restored: the session does not record the scan it is on.`); }
  };
  if (typeof raw.cameraLayerId === 'string' && raw.cameraLayerId !== '' && out.camera) {
    if (records.has(raw.cameraLayerId)) out.cameraLayerId = raw.cameraLayerId;
    else { delete out.camera; loadNotes.push('The camera was not restored: the session does not record the scan it is on.'); }
  }
  onRecord(out, raw.clipLayerId, 'The clip box');
  for (const v of out.views) onRecord(v, v.clipLayerId, `The clip box of the saved view “${v.name}”`);
  // A restored volume over a footprint that is no simple plan ring has no
  // area to integrate over, and one whose saved area is not its ring's was
  // integrated over some other footprint: its cut, fill and net are withheld
  // with the reason. Judged along the axis the volume was cut along.
  for (const m of out.measurements) {
    if (m.kind !== 'volume' || !m.volume) continue;
    const axis = derivedCutAxis(out, m);
    m.volume = checkedVolumeRecord(m.volume, m.points, axis === 'z' ? [0, 0, 1] : [0, 1, 0], { checkArea: true });
  }
  if (loadNotes.length > 0) out.loadNotes = loadNotes;
  return out;
}

/**
 * The up axis a measurement's derived result (profile chart, volume) was cut
 * along: its own record, else its layer's record in the project frame, else
 * the session's.
 */
function derivedCutAxis(session: InspectionSession, m: Measurement): 'y' | 'z' {
  if (m.derivedUpAxis) return m.derivedUpAxis;
  const rec = session.projectFrame ? frameLayer(session.projectFrame, m.owner?.layerId) : undefined;
  return rec?.upAxis === 'y' || rec?.upAxis === 'z' ? rec.upAxis : session.upAxis;
}

/** A session's geometry rebased into a target cloud's local frame. */
export interface RebasedSessionGeometry {
  /**
   * Measurements with vertices shifted into the target frame — including the
   * elevation-only scalars a bare vertex shift misses: profile-chart heights
   * and each volume's reference plane.
   */
  measurements: Measurement[];
  /**
   * Annotations with local positions AND their jump-to-view camera shifted into
   * the target frame.
   */
  annotations: Annotation[];
  /** Saved views with their camera (and per-view clip) shifted into the frame. */
  views: SavedView[];
  /** The live camera shifted into the target frame, when the session had one. */
  camera?: SavedCameraState;
  /** The global clip box shifted into the target frame, when present. */
  clip?: ClipBox;
  /** `session.origin − cloudOrigin`, in f64. All-zero when the frames match. */
  delta: Vec3;
  /**
   * v8. Ids of the measurements and annotations left where they were because
   * their stored ownership says they are NOT in the session's global frame:
   * work already declared project-frame, or owned by a layer other than the one
   * `session.origin` describes. Shifting those by this delta would move them.
   * Empty for every pre-v8 session, where all work shares the one frame.
   */
  unrebased: readonly string[];
  /**
   * Ids of the measurements and annotations NOT returned because the file marks
   * them project-frame but records no project frame, so the origin they are
   * local to is unknown. The caller says so rather than placing them.
   */
  refused: readonly string[];
}

/**
 * Rebase a session's LOCAL measurement/annotation vertices from the frame they
 * were CAPTURED in (`session.origin`) into the frame of the cloud they are being
 * IMPORTED onto (`cloudOrigin`), so they land at the SAME world position.
 *
 * Both stores keep vertices as `local = world − origin`. A session saved over
 * tile A (origin Oa) imported onto tile B (origin Ob) must shift every vertex by
 * `delta = Oa − Ob`: then `local_b + Ob = local_a + Oa` — identical world
 * coordinates — instead of being displaced by the two origins' difference (the
 * verbatim-load bug, which the exporter would then compound by adding Ob).
 *
 * Pure: returns fresh arrays and vertex copies, never mutating the session. A
 * zero delta (matching frames, or a session/cloud both at the origin) copies
 * the geometry through unchanged.
 */
/** The reopened scene's frames, for a file that records a project frame. */
export interface RebaseTarget {
  /**
   * The origin a layer's scene coordinates are local to in the reopened scene,
   * or null when the layer is not open. A layer placed in X/Y only keeps its
   * own Z, so its frame differs from the active layer's.
   */
  layerOrigin?: (layerId: string) => readonly number[] | null;
  /** The reopened scene's project origin, or null when there is none. */
  projectOrigin?: readonly number[] | null;
  /** The move of the views, the camera and the clip box, when it is not that of the project origin. */
  sceneShift?: Vec3 | null;
}

export function rebaseSessionGeometry(
  session: InspectionSession,
  cloudOrigin: readonly number[],
  target: RebaseTarget = {},
): RebasedSessionGeometry {
  const dx = session.origin[0] - (cloudOrigin[0] ?? 0);
  const dy = session.origin[1] - (cloudOrigin[1] ?? 0);
  const dz = session.origin[2] - (cloudOrigin[2] ?? 0);
  const shiftBy = (d: Vec3) => (v: readonly [number, number, number]): Vec3 => [
    v[0] + d[0],
    v[1] + d[1],
    v[2] + d[2],
  ];
  // Elevation-only scalars (profile-chart heights, a volume reference plane)
  // move by the component of the shift along the axis they were CUT along:
  // the measurement's own record, else its layer's record in the project
  // frame, else the session's. A value is never shifted along an axis it is
  // not in. When that axis is not the layer's resolved up axis on reopen (an
  // older file recorded a PLY under a CRS as Y-up), the caller re-cuts the
  // value (`MeasureController.recutDerived`) or withholds it with the reason.
  const cutAxisOf = (m: Measurement): 'y' | 'z' => derivedCutAxis(session, m);
  // The camera, saved views and clip box are in the scene frame. With a project
  // frame on both sides that is the project frame, so they move by the change
  // of project origin, never by one layer's offset: an active layer placed in
  // X/Y only keeps its own Z, and its offset would move them vertically.
  const savedProject = session.projectFrame?.projectOrigin ?? null;
  const targetProject = target.projectOrigin ?? null;
  const projectShift: Vec3 | null = savedProject && targetProject
    ? [0, 1, 2].map((k) => savedProject[k]! - (targetProject[k] ?? 0)) as Vec3
    : null;
  const shiftVec = shiftBy(target.sceneShift ?? projectShift ?? [dx, dy, dz]);
  const shiftCamera = (c: SavedCameraState, shift = shiftVec): SavedCameraState => ({
    ...c,
    position: shift(c.position),
    target: shift(c.target),
  });
  const shiftClip = (c: ClipBox): ClipBox => ({
    ...c,
    box: { min: shiftVec(c.box.min), max: shiftVec(c.box.max) },
  });
  const copyVec = (v: readonly [number, number, number]): Vec3 => [v[0], v[1], v[2]];

  // `session.origin` is the frame of ONE layer, the anchor. Work owned by any
  // other layer is in a different frame and this delta does not describe it.
  // Pre-v8 work carries no owner and is in the session's single frame by
  // construction, so it rebases exactly as before.
  const anchorLayerId = session.projectFrame
    ? frameAnchorLayerId(session.projectFrame)
    : (session.layerId ?? null);
  const unrebased: string[] = [];
  const refused: string[] = [];
  // Project-frame work is local to the PROJECT origin the file records, which
  // need not be any single layer's origin, so it moves by its own delta into
  // the target frame. A file that marks work project-frame but records no
  // frame cannot say where that origin was, and placing the work anyway would
  // put it wherever the target happens to be anchored. That work is refused.
  const projectOrigin = session.projectFrame?.projectOrigin ?? null;
  const projectDelta: Vec3 | null = projectOrigin
    ? [
      projectOrigin[0] - (cloudOrigin[0] ?? 0),
      projectOrigin[1] - (cloudOrigin[1] ?? 0),
      projectOrigin[2] - (cloudOrigin[2] ?? 0),
    ]
    : null;
  // A project-frame point is local to the project origin in every axis the
  // owning layer was placed on, and to the layer's own origin on the rest:
  // a layer placed in X/Y only kept its own Z. Its record says which, as
  // `sourceOrigin - sourceToProject`. The same holds in the reopened scene.
  // With the owning layer not open, only a layer placed on all three axes is
  // known to be in the project frame, and it moves by the change of project
  // origin. Any other is not placed: there is no frame to put it in.
  const projectDeltaFor = (layerId: string | undefined): Vec3 | null => {
    if (!projectDelta || !session.projectFrame) return projectDelta;
    const rec = frameLayer(session.projectFrame, layerId);
    if (!rec) return null;
    const layerTarget = layerId ? target.layerOrigin?.(layerId) ?? null : null;
    if (layerTarget) {
      return [0, 1, 2].map((k) => rec.sourceOrigin[k]! - rec.sourceToProject[k]! - (layerTarget[k] ?? 0)) as Vec3;
    }
    const p = session.projectFrame.projectOrigin;
    const placedOnAllAxes = [0, 1, 2].every(
      (k) => Math.abs(rec.sourceToProject[k]! - (rec.sourceOrigin[k]! - p[k]!)) < 1e-9,
    );
    return placedOnAllAxes ? projectShift ?? projectDelta : null;
  };
  /**
   * The origin, in the reopened scene, that a rebased point owned by `owner`
   * is local to: its layer's origin when the project-frame owner is open, the
   * reopened project origin for a layer placed on all axes, else the active
   * origin the deltas are measured from.
   */
  const frameOriginFor = (owner: WorkOwnership | undefined): readonly number[] => {
    if (owner?.frame !== 'project' || !projectDelta || !session.projectFrame) return cloudOrigin;
    const layerTarget = owner.layerId ? target.layerOrigin?.(owner.layerId) ?? null : null;
    if (layerTarget) return layerTarget;
    return projectShift && targetProject ? targetProject : cloudOrigin;
  };
  /** The delta to apply, null to leave in place, or 'refuse'. */
  const deltaFor = (owner: WorkOwnership | undefined): Vec3 | null | 'refuse' => {
    if (!owner) return [dx, dy, dz];
    if (owner.frame === 'project') return projectDeltaFor(owner.layerId) ?? 'refuse';
    return anchorLayerId !== null && owner.layerId === anchorLayerId ? [dx, dy, dz] : null;
  };

  const measurements: Measurement[] = [];
  for (const m of session.measurements) {
    const d = deltaFor(m.owner);
    if (d === 'refuse') {
      refused.push(m.id);
      continue;
    }
    if (d === null) {
      unrebased.push(m.id);
      measurements.push({ ...m, points: m.points.map(copyVec), ...(m.profileChart || m.volume ? { derivedUpAxis: cutAxisOf(m) } : {}) });
      continue;
    }
    const cutAxis = cutAxisOf(m);
    const elevDelta = cutAxis === 'z' ? d[2] : d[1];
    const next: Measurement = { ...m, points: m.points.map(shiftBy(d)) };
    if (m.profileChart || m.volume) next.derivedUpAxis = cutAxis;
    if (m.profileChart) {
      next.profileChart = m.profileChart.map((s) => ({
        ...s,
        // A corridor gap serialises as NaN — leave it; only finite heights move.
        height: Number.isFinite(s.height) ? s.height + elevDelta : s.height,
      }));
    }
    if (m.volume) {
      next.volume = { ...m.volume, referenceZ: m.volume.referenceZ + elevDelta };
    }
    measurements.push(next);
  }
  const annotations: Annotation[] = [];
  for (const a of session.annotations) {
    const d = deltaFor(a.owner);
    if (d === 'refuse') {
      refused.push(a.id);
      continue;
    }
    if (d === null) {
      unrebased.push(a.id);
      annotations.push({ ...a, localPosition: { ...a.localPosition } });
      continue;
    }
    // The world (survey) position is frame-INVARIANT: a render-frame rebase
    // shifts the local anchor by `delta` and the active origin by `-delta`, so
    // `local + origin` is unchanged. Honour the "recomputed on load" contract on
    // annotate/types.ts by (re)deriving it here — keep a stored value, else
    // compute it from the OLD local plus the frame it was captured in (which
    // equals the rebased local plus the new cloud origin). This is what lets a
    // deliverable report state a real survey coordinate after a reopen.
    // The rebased local is relative to the owner's frame in the reopened
    // scene, which is not the active layer's origin when another layer owns it.
    const frame = frameOriginFor(a.owner);
    const captured = [
      (frame[0] ?? 0) + d[0],
      (frame[1] ?? 0) + d[1],
      (frame[2] ?? 0) + d[2],
    ];
    const world = a.worldPosition ?? {
      x: a.localPosition.x + captured[0]!,
      y: a.localPosition.y + captured[1]!,
      z: a.localPosition.z + captured[2]!,
    };
    const next: Annotation = {
      ...a,
      localPosition: {
        x: a.localPosition.x + d[0],
        y: a.localPosition.y + d[1],
        z: a.localPosition.z + d[2],
      },
      worldPosition: { x: world.x, y: world.y, z: world.z },
    };
    // The jump-to-view camera is in the same local frame as the vertices.
    if (a.cameraState) next.cameraState = shiftCamera(a.cameraState, shiftBy(d));
    annotations.push(next);
  }
  const views = session.views.map((v) => {
    const next: SavedView = { ...v, camera: shiftCamera(v.camera) };
    if (v.clip) next.clip = shiftClip(v.clip);
    return next;
  });
  return {
    measurements,
    annotations,
    views,
    camera: session.camera ? shiftCamera(session.camera) : undefined,
    clip: session.clip ? shiftClip(session.clip) : undefined,
    delta: [dx, dy, dz],
    unrebased,
    refused,
  };
}

// --- scan-identity guard ----------------------------------------------------

/** The scan facts a session import compares against the loaded cloud. */
export interface ScanFacts {
  /** Source file display name. */
  readonly fileName?: string;
  /** Source point count. */
  readonly sourcePoints?: number;
  /** Source extents (span per axis), in the same units the summary stores. */
  readonly width?: number;
  readonly depth?: number;
  readonly height?: number;
  /** CRS label, when known. */
  readonly crs?: string;
  /** Horizontal EPSG code, when known — canonical where the label is not. */
  readonly epsg?: number;
  /** The loaded file's absolute source origin. */
  readonly origin?: readonly [number, number, number];
  /** The loaded scan's absolute bounds minimum. */
  readonly boundsMin?: readonly [number, number, number];
  /** SHA-256 of the loaded source bytes, when known. */
  readonly sha256?: string;
  readonly contentFingerprint?: string;
}

/**
 * The origin a session stored for the scan its summary describes. A multi-scan
 * v8 file records each layer's own source origin in its project frame, and the
 * top-level origin there is the project origin, so the layer named like the
 * summary's file is used. Null when that layer cannot be told apart, and for a
 * scan streamed beside static layers whose own origin the file does not state.
 */
export function sessionScanOrigin(session: InspectionSession): readonly [number, number, number] | null {
  if (session.scanSummary?.streamOrigin) return session.scanSummary.streamOrigin;
  const frame = session.projectFrame;
  if (!frame) return streamedBesideLayers(session) ? null : session.origin;
  const name = session.scanSummary?.fileName.toLowerCase();
  const hits = name ? frame.layers.filter((l) => l.sourceName.toLowerCase() === name) : [];
  return hits.length === 1 ? hits[0]!.sourceOrigin : null;
}

/** Largest per-axis distance between two positions. */
function shiftBetween(a: readonly number[], b: readonly number[]): number {
  return Math.max(Math.abs(a[0]! - b[0]!), Math.abs(a[1]! - b[1]!), Math.abs(a[2]! - b[2]!));
}

/** A shift at or below this many source units is the same position. */
const POSITION_TOLERANCE = 1e-3;

/**
 * How confidently a session's stored scan fingerprint matches the loaded cloud.
 *   strong   — apply the rebase silently.
 *   partial  — apply, but disclose that the match couldn't be fully confirmed.
 *   conflict — refuse: the session was captured over a different scan.
 */
export type ScanMatchVerdict = 'strong' | 'partial' | 'conflict';

export interface ScanMatch {
  readonly verdict: ScanMatchVerdict;
  /** Human-readable evidence, most salient first; empty on a clean strong match. */
  readonly reasons: readonly string[];
}

/** Largest relative difference across the three extent spans, or null if either side lacks them. */
function extentRelDiff(a: ScanFacts, b: ScanFacts): number | null {
  const pairs: Array<[number | undefined, number | undefined]> = [
    [a.width, b.width],
    [a.depth, b.depth],
    [a.height, b.height],
  ];
  let worst = 0;
  for (const [x, y] of pairs) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const denom = Math.max(Math.abs(x as number), Math.abs(y as number), 1e-6);
    worst = Math.max(worst, Math.abs((x as number) - (y as number)) / denom);
  }
  return worst;
}

/**
 * Decide whether a session's stored scan fingerprint matches the loaded cloud,
 * BEFORE its geometry is rebased onto that cloud. Without this, a session
 * captured over scan A is silently realigned onto an unrelated scan B.
 *
 * Extents (the source bounding-box spans) are the primary signal: they identify
 * a scan spatially and are stable under the voxel reduction that fits a large
 * cloud to a device, so a spans mismatch beyond a tolerance is a genuine
 * conflict. Point count corroborates but is NOT a standalone conflict — the same
 * scan reduced for a smaller device legitimately reports fewer points — so a
 * point mismatch only downgrades a would-be strong match to partial. A file
 * name that differs, a position that moved, or differing source digests also
 * downgrade to partial, which asks before applying; a position that moved by
 * more than the scan's own spans is a conflict. The CRS label is disclosure
 * only (equivalent spellings are common).
 *
 * Pure — no DOM, no cloud objects — so it is fully unit-tested in Node.
 */
export function matchSessionToScan(
  summary: SessionScanSummary | undefined,
  loaded: ScanFacts,
  storedOrigin?: readonly [number, number, number] | null,
): ScanMatch {
  if (!summary) {
    return {
      verdict: 'partial',
      reasons: ['The session carries no scan fingerprint, so its source could not be verified.'],
    };
  }

  const reasons: string[] = [];
  const rel = extentRelDiff(summary, loaded);
  if (sessionContentsDiffer(summary.contentFingerprint, loaded.contentFingerprint)) {
    return { verdict: 'conflict', reasons: ['the source content fingerprint differs'] };
  }

  // File name and CRS label give the reasons; the name also gates 'strong' below.
  if (
    summary.fileName &&
    loaded.fileName &&
    summary.fileName.toLowerCase() !== loaded.fileName.toLowerCase()
  ) {
    reasons.push(`the session's scan was “${summary.fileName}”, the loaded scan is “${loaded.fileName}”`);
  }
  // EPSG codes are canonical where labels are not: a differing code means the
  // session's geometry was authored in a different frame, and no amount of
  // matching extents makes rebasing it here honest — the shapes coincide, the
  // coordinates' MEANING does not.
  let crsCodeConflict = false;
  if (
    isFiniteNumber(summary.epsg) &&
    isFiniteNumber(loaded.epsg) &&
    summary.epsg !== loaded.epsg
  ) {
    crsCodeConflict = true;
    reasons.push(`CRS differs (session EPSG:${summary.epsg}, loaded EPSG:${loaded.epsg})`);
  } else if (summary.crs && loaded.crs && summary.crs !== loaded.crs) {
    // Textual CRS labels vary for the same system, so this is disclosure only —
    // never a verdict — but worth surfacing alongside a stronger signal.
    reasons.push(`CRS label differs (session “${summary.crs}”, loaded “${loaded.crs}”)`);
  }

  // Point count — corroborating, tolerant of device reduction.
  let pointsDiffer = false;
  if (
    Number.isFinite(summary.sourcePoints) &&
    Number.isFinite(loaded.sourcePoints) &&
    (summary.sourcePoints as number) > 0 &&
    (loaded.sourcePoints as number) > 0
  ) {
    const a = summary.sourcePoints as number;
    const b = loaded.sourcePoints as number;
    const pr = Math.abs(a - b) / Math.max(a, b);
    if (pr > 0.005) {
      pointsDiffer = true;
      reasons.push(
        `point count differs (session ${a.toLocaleString('en-US')} vs loaded ${b.toLocaleString('en-US')})`,
      );
    }
  }

  // Position. Two tiles of one survey share a name, a count and spans; where
  // they sit is what tells them apart. The stored bounds minimum is compared
  // when the file has one, else the origin it stored for this scan.
  const nameDiffers = !!summary.fileName && !!loaded.fileName && summary.fileName.toLowerCase() !== loaded.fileName.toLowerCase();
  let shift: number | null = null;
  if (summary.boundsMin && loaded.boundsMin) shift = shiftBetween(summary.boundsMin, loaded.boundsMin);
  else if (storedOrigin && loaded.origin) shift = shiftBetween(storedOrigin, loaded.origin);
  const span = Math.max(summary.width, summary.depth, summary.height);
  if (shift !== null && shift > POSITION_TOLERANCE) {
    reasons.unshift(`the session's scan sits ${shift.toFixed(3)} units from the loaded scan`);
    if (shift > span) return { verdict: 'conflict', reasons };
  }
  const moved = shift !== null && shift > POSITION_TOLERANCE;
  const digestDiffers = !!summary.sha256 && !!loaded.sha256 && summary.sha256.toLowerCase() !== loaded.sha256.toLowerCase();
  if (digestDiffers) reasons.push('the source file contents differ');

  if (crsCodeConflict) {
    return { verdict: 'conflict', reasons };
  }
  if (rel === null) {
    // No comparable extents — fall back to whatever softer evidence we have.
    return { verdict: 'partial', reasons };
  }
  if (rel > 0.05) {
    reasons.unshift(`scan extents differ by ${(rel * 100).toFixed(0)}%`);
    return { verdict: 'conflict', reasons };
  }
  if (rel <= 0.01 && !pointsDiffer && !nameDiffers && !moved && !digestDiffers) {
    return { verdict: 'strong', reasons };
  }
  // Extents agree loosely (1–5%), or agree tightly but the point count moved —
  // consistent with the same scan, not proof of it.
  if (rel > 0.01) reasons.unshift(`scan extents differ by ${(rel * 100).toFixed(1)}%`);
  return { verdict: 'partial', reasons };
}

// --- per-scan spatial-metadata guard ------------------------------------------

/**
 * The session's own spatial claims, distilled into a scan-independent bundle so
 * the conflict check reads one shape whatever the session's provenance. `upAxis`
 * is always present (top-level, parsed fail-closed by {@link parseUpAxis}); the
 * CRS code and linear unit come from the session's resolved CRS when it carried
 * one.
 */
export interface SessionSpatialClaims {
  /** Vertical axis the session was captured in. */
  readonly upAxis: 'y' | 'z';
  /** Horizontal EPSG the session declares, when it carried a resolved CRS. */
  readonly epsg?: number;
  /** Kind of the session's resolved CRS, when it carried one. */
  readonly kind?: CrsKind;
  /** Linear unit the session's CRS declares; `'unknown'`/absent ⇒ no unit claim unless {@link linearUnitByFactor}. */
  readonly linearUnit?: CrsLinearUnit;
  /** Metres per horizontal unit the session's CRS records. */
  readonly linearUnitToMetres?: number;
  /** The horizontal unit is a valid length known by its factor alone (centimetres, a yard). */
  readonly linearUnitByFactor?: boolean;
  /** Metres per vertical unit the session's CRS records; non-finite = declared but unreadable. */
  readonly verticalUnitToMetres?: number;
}

/**
 * What the freshly-loaded FILE declares about its own frame — the source of
 * truth a session may not silently redefine. Every field is optional because a
 * file may declare none of them; when it does, that field simply can't conflict
 * and the session's value is free to fill the gap.
 */
export interface DeclaredSpatialFacts {
  /** The file's detected up-axis; `'unknown'`/absent ⇒ the file makes no axis claim. */
  readonly upAxis?: 'y' | 'z' | 'unknown';
  /** The file's horizontal EPSG, when it declares one. */
  readonly epsg?: number;
  /** Kind of the file's declared CRS; absent ⇒ the file states none. */
  readonly kind?: CrsKind;
  /** The file's linear unit; `'unknown'`/absent ⇒ the file makes no unit claim unless {@link linearUnitByFactor}. */
  readonly linearUnit?: CrsLinearUnit;
  /** Metres per horizontal unit the file declares. */
  readonly linearUnitToMetres?: number;
  /** The horizontal unit is a valid length known by its factor alone. */
  readonly linearUnitByFactor?: boolean;
  /** Metres per vertical unit the file declares; non-finite = declared but unreadable. */
  readonly verticalUnitToMetres?: number;
}

/** Which spatial claim a {@link SpatialClaimConflict} concerns. */
type SpatialClaimField = 'crs' | 'kind' | 'axis' | 'unit';

/** One proven divergence between the session's spatial claim and the file's. */
export interface SpatialClaimConflict {
  readonly field: SpatialClaimField;
  /** Human-readable evidence, phrased so the file reads as the authority. */
  readonly reason: string;
}

/** The verdict of {@link detectSessionSpatialConflict}. */
export interface SessionSpatialVerdict {
  /** True when the session's spatial metadata contradicts the file's own declaration. */
  readonly hasConflict: boolean;
  /** Every proven contradiction, most-load-bearing (CRS) first; empty on a clean match. */
  readonly conflicts: readonly SpatialClaimConflict[];
}

/**
 * The georeferenced kind the file's declaration claims, or undefined: a local
 * or unknown frame claims none, and neither does a declaration whose kind the
 * EPSG table contradicts for its own code.
 */
function declaredKindClaim(declared: DeclaredSpatialFacts): 'projected' | 'geographic' | 'geocentric' | undefined {
  const kind = declared.kind;
  if (kind !== 'projected' && kind !== 'geographic' && kind !== 'geocentric') return undefined;
  if (isFiniteNumber(declared.epsg)) {
    const table = epsgCrsKind(declared.epsg).kind;
    if ((table === 'projected' || table === 'geographic' || table === 'geocentric') && table !== kind) return undefined;
  }
  return kind;
}

/** A linear unit that positively names a real metric length (not the inert placeholder). */
function isKnownLinearUnit(u: CrsLinearUnit | undefined): u is Exclude<CrsLinearUnit, 'unknown'> {
  return u != null && u !== 'unknown';
}

const NAMED_METRES_PER_UNIT: Readonly<Record<Exclude<CrsLinearUnit, 'unknown'>, number>> = {
  metre: 1,
  foot: UNIT_FACTORS.M_PER_FT,
  'us-survey-foot': UNIT_FACTORS.M_PER_US_FT,
};

/**
 * Metres per horizontal unit one side positively claims: a named unit's own
 * factor, or the declared factor of a valid unit known by factor alone (a
 * centimetre grid). Undefined is no claim: an unknown unit with only the inert
 * placeholder, or none at all.
 */
function claimedHorizontalFactor(s: { readonly linearUnit?: CrsLinearUnit; readonly linearUnitToMetres?: number; readonly linearUnitByFactor?: boolean }): number | undefined {
  if (isKnownLinearUnit(s.linearUnit)) return NAMED_METRES_PER_UNIT[s.linearUnit];
  const f = s.linearUnitToMetres;
  return s.linearUnit === 'unknown' && s.linearUnitByFactor === true && f !== undefined && Number.isFinite(f) && f > 0 ? f : undefined;
}

/** Two metres-per-unit factors that describe different units (relative difference above 1e-9). */
function differentFactor(a: number, b: number): boolean {
  return Math.abs(a - b) > 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/** A unit for a conflict sentence: the token when named, else its factor. */
function unitWords(token: CrsLinearUnit | undefined, factor: number): string {
  return isKnownLinearUnit(token) ? token : `unit of ${factor} m`;
}

/**
 * Whether the recorded vertical scales disagree. Absent on either side is no
 * claim. Two unreadable scales agree; an unreadable one against a valid one,
 * or two valid factors that differ, disagree.
 */
function verticalScalesDisagree(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const va = Number.isFinite(a) && a > 0;
  const vb = Number.isFinite(b) && b > 0;
  if (!va || !vb) return va !== vb;
  return differentFactor(a, b);
}

/** A vertical scale for a conflict sentence. */
function verticalWords(f: number): string {
  return Number.isFinite(f) && f > 0 ? `${f} m per unit` : 'unreadable';
}

/**
 * Compare a session's stored spatial metadata (CRS identity, up-axis, linear
 * unit) against what the freshly-loaded FILE declares, and report every field
 * where they contradict: a fail-closed gate.
 *
 * The rule is asymmetric on purpose: the FILE's own declaration is the source of
 * truth, so a session may only SUPPLY spatial metadata the file leaves blank, it
 * may never REDEFINE metadata the file already carries. A conflict is therefore
 * raised only when BOTH sides positively declare a value AND those values differ
 * (for the axis, when the file names a real axis that differs). When the file
 * declares nothing — no EPSG, an `'unknown'` axis, an `'unknown'` unit — there is
 * no conflict and the session's value fills the gap, exactly as before.
 *
 * The caller (session restore) treats any conflict as a refusal of the session's
 * spatial claim, not a silent adoption of it: it keeps the file's declaration and
 * discloses the disagreement, mirroring how the scan-identity gate refuses a
 * differing EPSG rather than realigning onto it.
 *
 * Pure — no DOM, no cloud objects — so it is fully unit-tested in Node.
 */
export function detectSessionSpatialConflict(
  claims: SessionSpatialClaims,
  declared: DeclaredSpatialFacts,
): SessionSpatialVerdict {
  const conflicts: SpatialClaimConflict[] = [];

  // CRS — canonical EPSG codes: a difference means the coordinates' MEANING
  // differs, so no matching extents make adopting the session's frame honest.
  if (
    isFiniteNumber(claims.epsg) &&
    isFiniteNumber(declared.epsg) &&
    claims.epsg !== declared.epsg
  ) {
    conflicts.push({
      field: 'crs',
      reason: `the session's CRS (EPSG:${claims.epsg}) disagrees with the scan's declared EPSG:${declared.epsg}`,
    });
  }

  // Kind: a session naming a projected or geographic CRS over a file that
  // declares a georeferenced CRS of another kind. The code may match: a
  // session's "projected EPSG:4978" over a geocentric 4978 file reads Earth-
  // centred X/Y/Z as a ground plane. A file whose declared kind contradicts
  // the EPSG table for its own code (GeoKeys with model type 2 and the
  // projected code 32612) makes no kind claim: the table settles that code's
  // kind when the session is applied. A local session claims no kind, and the
  // restore refuses only the session's CRS on a kind conflict, not its work.
  const fileKind = declaredKindClaim(declared);
  if (
    fileKind !== undefined &&
    (claims.kind === 'projected' || claims.kind === 'geographic') &&
    claims.kind !== fileKind
  ) {
    conflicts.push({
      field: 'kind',
      reason: `the session's CRS is ${claims.kind}${isFiniteNumber(claims.epsg) ? ` EPSG:${claims.epsg}` : ''} but the scan declares ${isFiniteNumber(declared.epsg) ? `${fileKind} EPSG:${declared.epsg}` : `a ${fileKind} CRS`}`,
    });
  }

  // Axis — only when the FILE names a real axis (never on an unknown/undetected
  // one). A differing up-axis reinterprets which component of every restored
  // vertex is elevation, so it can't be adopted silently.
  if (
    (declared.upAxis === 'y' || declared.upAxis === 'z') &&
    declared.upAxis !== claims.upAxis
  ) {
    conflicts.push({
      field: 'axis',
      reason: `the session's up-axis (${claims.upAxis.toUpperCase()}) disagrees with the scan's ${declared.upAxis.toUpperCase()}-up frame`,
    });
  }

  // Unit — only when BOTH sides claim a unit: a named one, or a valid unit
  // known by its factor (a centimetre grid). A genuinely unknown unit is the
  // fail-closed "no claim", never a conflict. The claims are compared as
  // metres per unit, so a named foot and a declared 0.3048 agree while a
  // centimetre session against a metre scan does not. Metre vs foot silently
  // rescales every distance, so the file's unit wins.
  const hClaim = claimedHorizontalFactor(claims);
  const hDeclared = claimedHorizontalFactor(declared);
  if (hClaim !== undefined && hDeclared !== undefined && differentFactor(hClaim, hDeclared)) {
    conflicts.push({
      field: 'unit',
      reason: `the session's linear unit (${unitWords(claims.linearUnit, hClaim)}) disagrees with the scan's ${unitWords(declared.linearUnit, hDeclared)}`,
    });
  }
  // The vertical scale, where both sides recorded one: heights restored under
  // another scale would be converted by the wrong factor.
  if (verticalScalesDisagree(claims.verticalUnitToMetres, declared.verticalUnitToMetres)) {
    conflicts.push({
      field: 'unit',
      reason: `the session's vertical unit (${verticalWords(claims.verticalUnitToMetres!)}) disagrees with the scan's (${verticalWords(declared.verticalUnitToMetres!)})`,
    });
  }

  return { hasConflict: conflicts.length > 0, conflicts };
}

// --- validation helpers ----------------------------------------------------

const CLIP_MODES: ReadonlySet<ClipMode> = new Set(['keep-inside', 'keep-outside']);

/**
 * Parse a persisted clipping box, or `null` when malformed. Requires two finite
 * Vec3 corners; an unknown mode falls back to `keep-inside` and a non-boolean
 * `enabled` falls back to `false`, so a partly-broken clip still imports its
 * geometry rather than failing the whole session.
 */
function parseClipBox(v: unknown): ClipBox | null {
  if (!isRecord(v)) return null;
  const b = v.box;
  if (!isRecord(b) || !isVec3(b.min) || !isVec3(b.max)) return null;
  const box: BoxBounds = {
    min: [b.min[0], b.min[1], b.min[2]],
    max: [b.max[0], b.max[1], b.max[2]],
  };
  const mode: ClipMode = CLIP_MODES.has(v.mode as ClipMode)
    ? (v.mode as ClipMode)
    : 'keep-inside';
  return { box, mode, enabled: v.enabled === true };
}

/**
 * Normalise a class-filter list to sorted, de-duplicated integer ASPRS codes in
 * 0..255. Anything that isn't an array of such codes collapses to `[]`, so a
 * malformed field round-trips as "no filter" instead of throwing.
 */
function sanitizeClassFilter(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<number>();
  for (const e of v) {
    if (typeof e !== 'number' || !Number.isInteger(e) || e < 0 || e > 255) continue;
    seen.add(e);
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * Normalise the layer-group list, dropping anything malformed rather than
 * throwing. Both the reader and the writer run it, so a file this app writes is
 * one it would read back identically.
 *
 * Three rules do the work. A group needs an id and a non-blank name, because a
 * nameless row in the panel cannot be told from its neighbours and an id-less
 * one cannot be addressed at all. A group id appearing twice keeps its first
 * occurrence, since handing one id to two groups merges them on import. And
 * membership is EXCLUSIVE across the whole list, matching `LayerGroupStore`: a
 * layer already claimed by an earlier group is dropped from every later one, so
 * a hand-edited file cannot produce two groups issuing contradicting visibility
 * plans for the same layer.
 */
function sanitizeLayerGroups(v: unknown): SessionLayerGroup[] {
  if (!Array.isArray(v)) return [];
  const out: SessionLayerGroup[] = [];
  const groupIds = new Set<string>();
  const claimed = new Set<string>();
  for (const entry of withinCap(v, MAX_SESSION_ITEMS, 'layer groups')) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (id === '' || name === '' || groupIds.has(id)) continue;
    groupIds.add(id);
    const memberIds: string[] = [];
    if (Array.isArray(entry.memberIds)) {
      for (const member of withinCap(entry.memberIds, MAX_SESSION_ITEMS, 'layers in one group')) {
        if (typeof member !== 'string' || member === '' || claimed.has(member)) continue;
        claimed.add(member);
        memberIds.push(member);
      }
    }
    const group: SessionLayerGroup = { id, name, memberIds };
    // Emitted only when folded, so the common expanded case adds no key.
    if (entry.collapsed === true) group.collapsed = true;
    // One source per member of this group; a malformed one is dropped.
    const sources: SessionLayerSource[] = [];
    if (Array.isArray(entry.memberSources)) {
      const members = new Set(memberIds);
      for (const raw of withinCap(entry.memberSources, MAX_SESSION_ITEMS, 'member sources in one group')) {
        const source = parseSessionLayerSource(raw);
        if (!source || !members.has(source.layerId)) continue;
        members.delete(source.layerId);
        sources.push(source);
      }
    }
    if (sources.length > 0) group.memberSources = sources;
    out.push(group);
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3(p: unknown): p is Vec3 {
  return Array.isArray(p) && p.length === 3 && p.every(isFiniteNumber);
}

function parseVec3(v: unknown): Vec3 {
  return isVec3(v) ? [v[0], v[1], v[2]] : [0, 0, 0];
}

/** Parse a `{ x, y, z }` coordinate object, or `null` when malformed. */
function parseVec3Object(v: unknown): Vec3Object | null {
  if (!isRecord(v)) return null;
  if (isFiniteNumber(v.x) && isFiniteNumber(v.y) && isFiniteNumber(v.z)) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

/** Parse a camera state — position and target, with optional mode and FOV. */
function parseCameraState(v: unknown): SavedCameraState {
  const o = isRecord(v) ? v : {};
  const state: SavedCameraState = {
    position: parseVec3(o.position),
    target: parseVec3(o.target),
  };
  // 'pan' joined the mode union in v0.5.5 (P1 hand tool).
  if (o.mode === 'orbit' || o.mode === 'walk' || o.mode === 'fly' || o.mode === 'pan') state.mode = o.mode;
  if (isFiniteNumber(o.fov)) state.fov = o.fov;
  if (o.projection === 'orthographic' || o.projection === 'perspective') state.projection = o.projection;
  return state;
}

/**
 * Parse saved views. A v2 view is `{ name, camera }`; a v1 view is a bare
 * camera pose `{ position, target }`. Both are accepted, and a view with no
 * name is given a generated one.
 *
 * v7 — a view may additionally carry the display bundle (clip, colour mode,
 * class filter, point filters, render settings). Each field goes through the
 * SAME tolerant sub-parser as its top-level twin, and each is independently
 * dropped when malformed, so a partly-broken view still restores its name,
 * camera, and whatever else IS valid. A pre-v7 view simply has none of them.
 */
function parseViews(v: unknown, notes: string[]): SavedView[] {
  if (!Array.isArray(v)) return [];
  const out: SavedView[] = [];
  const unread: string[] = [];
  withinCap(v, MAX_SESSION_ITEMS, 'saved views').forEach((item, i) => {
    if (!isRecord(item)) return;
    const name =
      typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name
        : `View ${i + 1}`;
    // v2 form: a nested `camera`. v1 form: position/target on the item itself.
    const camera = isRecord(item.camera) ? item.camera : item;
    const view: SavedView = { name, camera: parseCameraState(camera) };
    const render = parseRenderSettings(item.render);
    if (render) view.render = render;
    if (typeof item.colorMode === 'string' && isColorMode(item.colorMode)) {
      view.colorMode = item.colorMode;
    }
    const classFilter = sanitizeClassFilter(item.classFilter);
    if (classFilter.length > 0) view.classFilter = classFilter;
    const pointFilters = sanitizePointFilters(item.pointFilters);
    if (pointFilters) view.pointFilters = pointFilters;
    const clip = parseClipBox(item.clip);
    if (clip) view.clip = clip;
    if (item.display != null) {
      const display = parseViewDisplay(item.display, item, isColorMode);
      if (display) view.display = display;
      else unread.push(name);
    }
    if (typeof item.layerId === 'string' && item.layerId.length > 0 && item.layerId.length <= 128) view.layerId = item.layerId;
    // Kept only when the project frame has its record (`parseSession`).
    if (typeof item.clipLayerId === 'string' && view.clip) view.clipLayerId = item.clipLayerId;
    out.push(view);
  });
  if (unread.length > 0) notes.push(displayLeftOut(unread.length === 1 ? `the saved view “${unread[0]}”` : `${unread.length} saved views`));
  return out;
}

/** The notice for a display record that was not read. */
const displayLeftOut = (of: string): string => `The layer colours and cleared filters of ${of} were left out: the file’s record of them cannot be read.`;

/** Most layers one measurement's points may name. */
const MAX_PICK_LAYERS = 512;

/** Distinct non-empty layer ids, bounded in count and length, or undefined. */
function parsePickLayers(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const ids = [...new Set(withinCap(v, MAX_PICK_LAYERS, 'layers on one measurement').filter(
    (id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128,
  ))];
  return ids.length > 0 ? ids : undefined;
}

/**
 * Keep pick layers only when the file's frame records every one. A file with no frame names
 * its layers only by id; the export then matches those ids against the open
 * layers and refuses any it cannot find.
 */
function knownPickLayers(measurements: Measurement[], frame: SessionProjectFrame | undefined): void {
  if (!frame) return;
  // Built once: a per-id scan of the layer list is O(measurements x ids x layers).
  const known = new Set(frame.layers.map((l) => l.layerId));
  for (const m of measurements) {
    if (!m.pickLayers) continue;
    // One unknown id makes the whole record untrustworthy; the measurement
    // then takes the stricter path for work with no pick record.
    if (!m.pickLayers.every((id) => known.has(id))) delete m.pickLayers;
  }
}

function parseMeasurements(v: unknown, notes: string[]): Measurement[] {
  if (!Array.isArray(v)) return [];
  if (v.length > MAX_SESSION_MEASUREMENTS) {
    throw new Error(
      `Session lists ${v.length.toLocaleString('en-US')} measurements, above the `
        + `${MAX_SESSION_MEASUREMENTS.toLocaleString('en-US')} this viewer will load. `
        + 'None of the file is loaded.',
    );
  }
  const out: Measurement[] = [];
  // Ids already taken in this file: a later duplicate gets a fresh id, so a
  // delete by id removes one measurement, and links keep naming the first.
  const seen = new Set<string>();
  const unknownKind: string[] = [];
  for (const item of v) {
    if (!isRecord(item)) continue;
    const kind = item.kind;
    if (typeof kind !== 'string' || !KINDS.has(kind as MeasurementKind)) {
      unknownKind.push(typeof item.name === 'string' ? item.name : '');
      continue;
    }
    const k = kind as MeasurementKind;
    // Checked BEFORE the vertex check so the cap bounds the WORK, not just the
    // output: a single measurement carrying tens of millions of points can't
    // OOM the tab.
    const rawPoints = Array.isArray(item.points)
      ? withinCap(item.points, MAX_MEASUREMENT_POINTS, 'points in one measurement')
      : [];
    if (rawPoints.length < MIN_POINTS[k]) continue;
    // Dropping one vertex would change the shape: an area loses a corner, a
    // line a bend. The measurement is not restored and the notice says so.
    if (!rawPoints.every(isVec3)) {
      const label = typeof item.name === 'string' && item.name !== '' ? item.name : k;
      notes.push(`Measurement “${label}” was not restored: one of its points is not three numbers.`);
      continue;
    }
    const points = rawPoints.map((p): Vec3 => [p[0], p[1], p[2]]);
    const id = typeof item.id === 'string' && !seen.has(item.id) ? item.id : freshMeasurementId();
    seen.add(id);
    const m: Measurement = {
      id,
      kind: k,
      name: typeof item.name === 'string' ? item.name : k,
      points,
      closed: item.closed === true ? true : undefined,
    };
    if (k === 'box' && item.clipRegion === true) m.clipRegion = true;
    // v6 — the per-measurement honesty grade travels with the measurement so a
    // shared Evidence Capsule keeps its red/yellow/green verdict + reasons, not
    // just the number. The recipient sees the AUTHOR's trust assessment (what
    // was actually found), which is the point of evidence.
    const trust = parseMeasurementTrust(item.trust);
    if (trust) m.trust = trust;
    // v8. Which layer this measurement belongs to, and which frame its stored
    // vertices are already in. A malformed claim leaves the field undefined:
    // the measurement is kept, and the ownership migration attributes it the
    // same way it attributes legacy work, marked inferred rather than asserted.
    const owner = parseWorkOwnership(item.owner);
    if (owner) m.owner = owner;
    const record = parseSourceRecord(item.sourceRecord);
    if (record) m.sourceRecord = record;
    // The layers the points were picked on, checked against the file's own
    // project frame when it has one (see `parseSession`); an old or malformed
    // field is dropped,
    // and the export then refuses the measurement where the open layers'
    // placements differ.
    const pickLayers = parsePickLayers(item.pickLayers);
    if (pickLayers) m.pickLayers = pickLayers;
    // Kind-specific specialised data. Serialised as part of the Measurement
    // object; parsed here so a round-tripped profile/volume keeps its chart,
    // corridor width, ground percentile, cut/fill record, and resident-only
    // provenance instead of degrading to bare vertices. Each field is validated
    // and gated on its kind; anything malformed is dropped, never thrown.
    if (k === 'profile') {
      const chart = parseProfileChart(item.profileChart);
      if (chart) m.profileChart = chart;
      if (item.profileChartResidentOnly === true) m.profileChartResidentOnly = true;
      if (isFiniteNum(item.profileCorridorWidth)) m.profileCorridorWidth = item.profileCorridorWidth;
      if (isFiniteNum(item.profileGroundPercentile)) {
        // Percentile is dimensionless 0..100; clamp defensively.
        m.profileGroundPercentile = Math.min(100, Math.max(0, item.profileGroundPercentile));
      }
      // Additive within v8 — the sample's provenance record (sources by stable
      // layer id, classification kind, class policy, coverage, units). Absent
      // in every session written before it existed, and read through the
      // record's own tolerant parser, so a malformed one drops the record and
      // keeps the measurement.
      const provenance = parseProfileProvenance(item.profileProvenance);
      if (provenance) m.profileProvenance = provenance;
      // Additive: the Withheld counts. Absent on a profile saved before the
      // exclusion, which read every point; a malformed record is dropped.
      const withheld = parseWithheldReadCounts(item.profileWithheld);
      if (withheld) m.profileWithheld = withheld;
      if (typeof item.profileMethod === 'string') m.profileMethod = item.profileMethod;
      if (typeof item.profileCoverageNote === 'string' && item.profileCoverageNote !== '') {
        m.profileCoverageNote = item.profileCoverageNote;
      }
      // Additive: an earlier read of this corridor from the file. The saved chart is of the loaded points.
      const fileRead = parseFileRead(item.profileFileRead);
      if (fileRead) m.profileFileRead = fileRead;
      // Additive: the user's own words for the exported sheets.
      const sheet = cleanProfileFields(item.sheet);
      if (!isEmptyFields(sheet)) m.sheet = sheet;
    } else if (k === 'volume') {
      const volume = parseVolumeRecord(item.volume);
      if (volume) m.volume = volume;
      if (item.volumeResidentOnly === true) m.volumeResidentOnly = true;
    }
    // Additive within v8: the up axis a profile chart or volume was cut along,
    // and why one was withheld. Absent in older files.
    if (k === 'profile' || k === 'volume') {
      if (item.derivedUpAxis === 'y' || item.derivedUpAxis === 'z') m.derivedUpAxis = item.derivedUpAxis;
      if (typeof item.derivedWithheld === 'string' && item.derivedWithheld !== '') m.derivedWithheld = item.derivedWithheld;
    }
    out.push(m);
  }
  if (unknownKind.length > 0) {
    notes.push(unknownKind.length === 1
      ? `${unknownKind[0] ? `Measurement “${unknownKind[0]}”` : '1 measurement'} was not restored: this version does not read its kind.`
      : `${unknownKind.length} measurements were not restored: this version does not read their kinds.`);
  }
  return out;
}

/** A finite number, else the value is treated as absent. */
function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Parse a persisted profile height-vs-distance series, or `undefined` when it
 * isn't a usable array. Each sample needs finite `distance`; `height` may be
 * NaN (a corridor gap) so it's accepted as any number, and the raw JSON encodes
 * NaN as `null`, which is read back as NaN. `count` is optional; a present
 * count that is not a non-negative integer is read as 0.
 */
function parseProfileChart(v: unknown): ProfileChartSample[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out: ProfileChartSample[] = [];
  for (const s of withinCap(v, MAX_SESSION_ITEMS, 'samples in one profile chart')) {
    if (!isRecord(s)) continue;
    if (!isFiniteNum(s.distance)) continue;
    // JSON has no NaN literal — a gap serialises as null; restore it to NaN.
    const height = isFiniteNum(s.height) ? s.height : Number.NaN;
    const sample: ProfileChartSample = { distance: s.distance, height };
    // A count is a number of returns. One that is present but not a
    // non-negative integer is read as 0 (a gap); an absent count stays absent.
    if (s.count !== undefined) {
      sample.count = typeof s.count === 'number' && Number.isInteger(s.count) && s.count >= 0 ? s.count : 0;
    }
    out.push(sample);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Record version this reader understands, mirroring
 * `PROFILE_PROVENANCE_VERSION` in `render/measure/profileProvenance.ts`.
 *
 * Mirrored rather than imported: the io layer takes no RUNTIME dependency on
 * the render layer (`lint:module-graph` holds that coupling shrink-only), and
 * the two are pinned equal by a test rather than by an import.
 */
const PROFILE_PROVENANCE_RECORD_VERSION = 1;

/** Sources one persisted provenance record may carry. Untrusted-input ceiling. */
export const MAX_PROVENANCE_SOURCES = 4096;

const PROVENANCE_CLASS_KINDS: ReadonlySet<string> = new Set(['producer', 'derived', 'edited', 'origin-unknown', 'absent']);
const PROVENANCE_SCOPES: ReadonlySet<string> = new Set([
  'full-static-source',
  'mixed-full-and-resident',
  'resident-snapshot',
  'empty',
]);
const PROVENANCE_LINEAR_UNITS: ReadonlySet<string> = new Set([
  'metre',
  'foot',
  'us-survey-foot',
  'unknown',
]);
const PROVENANCE_VERTICAL_REFERENCES: ReadonlySet<string> = new Set([
  'ellipsoidal',
  'orthometric',
  'depth',
  'local',
  'unknown',
]);

/**
 * Parse a persisted profile provenance record, or `undefined` when it is not
 * usable — additive within v8, so a session that predates it simply has none.
 *
 * Tolerant on the same terms as the chart and volume readers above: anything
 * malformed drops the RECORD and keeps the measurement, because a profile
 * without provenance is still a profile, while a half-read provenance record
 * is a claim nobody made. A record from a LATER version is dropped for the
 * same reason: a reader that does not know what changed cannot vouch for it.
 *
 * The shape is `ProfileProvenance` by declaration, so a field added or renamed
 * in that module fails to compile here rather than silently going unread.
 */
function parseProfileProvenance(v: unknown): ProfileProvenance | undefined {
  if (!isRecord(v)) return undefined;
  if (v.recordVersion !== PROFILE_PROVENANCE_RECORD_VERSION) return undefined;
  if (typeof v.capturedAt !== 'string') return undefined;
  if (typeof v.method !== 'string' || v.method === '') return undefined;
  if (!isFiniteNum(v.corridorVersion)) return undefined;
  const up = parseProvenanceUp(v.up);
  if (!up) return undefined;
  if (!Array.isArray(v.sources)) return undefined;
  const units = parseProvenanceUnits(v.units);
  if (!units) return undefined;
  const policy = isRecord(v.classPolicy) ? v.classPolicy : null;
  // The availability flag is load-bearing: absent, the record would read as
  // "classification everywhere" by omission, which is the one thing it exists
  // to stop. No default is honest, so the record is refused instead.
  if (!policy || typeof policy.availableOnEverySource !== 'boolean') return undefined;
  const sources: Array<ProfileProvenance['sources'][number]> = [];
  for (const raw of withinCap(v.sources, MAX_PROVENANCE_SOURCES, 'sources in one profile record')) {
    if (!isRecord(raw)) continue;
    // Identity is the stable layer id. A row without one names no layer, and a
    // display name would not stand in for it: it is renameable.
    if (typeof raw.layerId !== 'string' || raw.layerId === '') continue;
    if (typeof raw.classification !== 'string') continue;
    if (!PROVENANCE_CLASS_KINDS.has(raw.classification)) continue;
    if (!isFiniteNum(raw.acceptedCount) || raw.acceptedCount < 0) continue;
    sources.push({
      layerId: raw.layerId,
      displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
      classification: raw.classification as ProfileClassificationKind,
      streaming: raw.streaming === true,
      acceptedCount: raw.acceptedCount,
      contributed: raw.contributed === true,
      // Unknown residency is null, never false: see `streamingIsComplete`.
      residency: raw.residency === true ? true : raw.residency === false ? false : null,
      ...(raw.truncation && typeof raw.truncation === 'object' &&
        isFiniteNum((raw.truncation as { read?: unknown }).read) &&
        isFiniteNum((raw.truncation as { declared?: unknown }).declared) &&
        ((raw.truncation as { read: number }).read < (raw.truncation as { declared: number }).declared || (raw.truncation as { headerCut?: unknown }).headerCut === true)
        ? { truncation: { read: (raw.truncation as { read: number }).read, declared: (raw.truncation as { declared: number }).declared,
            ...((raw.truncation as { headerCut?: unknown }).headerCut === true ? { headerCut: true } : {}), ...((raw.truncation as { atLeast?: unknown }).atLeast === true ? { atLeast: true } : {}) } }
        : {}),
    });
  }
  return {
    recordVersion: PROFILE_PROVENANCE_RECORD_VERSION,
    method: v.method,
    corridorVersion: v.corridorVersion,
    capturedAt: v.capturedAt,
    up,
    upDegenerate: v.upDegenerate === true,
    sources,
    acceptedCount: isFiniteNum(v.acceptedCount) && v.acceptedCount >= 0 ? v.acceptedCount : 0,
    scope:
      typeof v.scope === 'string' && PROVENANCE_SCOPES.has(v.scope)
        ? (v.scope as ProfileSectionScope)
        : 'empty',
    residentOnly: v.residentOnly === true,
    // Same rule as residency, one level up: only an explicit boolean is a claim.
    complete: v.complete === true ? true : v.complete === false ? false : null,
    classPolicy: {
      excludedClasses: sanitizeClassFilter(policy.excludedClasses),
      availableOnEverySource: policy.availableOnEverySource,
    },
    units,
    ...((r) => (r ? { reduction: r } : {}))(parseSourceReduction(v.reduction)),
  };
}

/** Three finite components, else the record is not usable. */
function parseProvenanceUp(v: unknown): [number, number, number] | undefined {
  if (!Array.isArray(v) || v.length !== 3) return undefined;
  if (!v.every(isFiniteNum)) return undefined;
  return [v[0] as number, v[1] as number, v[2] as number];
}

/**
 * The unit context, falling back to `unknown` per field rather than to a
 * default unit. An unreadable linear unit is not metres.
 */
function parseProvenanceUnits(v: unknown): ProfileUnitContext | undefined {
  if (!isRecord(v)) return undefined;
  return {
    linearUnit:
      typeof v.linearUnit === 'string' && PROVENANCE_LINEAR_UNITS.has(v.linearUnit)
        ? (v.linearUnit as ProfileUnitContext['linearUnit'])
        : 'unknown',
    verticalReference:
      typeof v.verticalReference === 'string' &&
      PROVENANCE_VERTICAL_REFERENCES.has(v.verticalReference)
        ? (v.verticalReference as ProfileUnitContext['verticalReference'])
        : 'unknown',
    verticalMetresPerUnit: isFiniteNum(v.verticalMetresPerUnit) ? v.verticalMetresPerUnit : null,
  };
}

const VOLUME_CONFIDENCE: ReadonlySet<VolumeRecord['confidence']> = new Set(['high', 'medium', 'low']);
const GRID_AUTHORITY: ReadonlySet<unknown> = new Set(['measured', 'preview', 'withheld']);

/** Whether every named field of `o` is a finite number. */
const finiteFields = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.every((k) => isFiniteNum(o[k]));

/** Largest base-height difference a volume record restores: above any relief on Earth in metres or feet. */
const MAX_BASE_OFFSET = 1e5;

/**
 * Parse a persisted volume cut/fill record, or `undefined` when malformed. All
 * numeric fields must be finite; an unknown confidence band is dropped so the
 * record can't carry an invalid badge. Values are stored in native render
 * units³ (see the VolumeRecord unit contract) and are not converted here.
 *
 * `fill`/`cut`/`net` are required UNLESS `gridAuthority` reads `'withheld'`:
 * a lasso whose grid is withheld is saved with no volume figure at all, so a
 * session round trip must read that back as no figure, not reject the record
 * or fabricate one. The point-sample cross-check such a record keeps needs all
 * three numbers and its method tag, or it is dropped: a partial one would
 * claim a figure for a component the source record never gave it.
 *
 * A record whose figures cannot be a cut-fill result (`volumeRecordCheck.ts`)
 * is returned withheld with the reason, its saved numbers kept under
 * `withheldFigures`. `parseSession` then checks the footprint ring.
 */
function parseVolumeRecord(v: unknown): VolumeRecord | undefined {
  if (!isRecord(v)) return undefined;
  if (!finiteFields(v, ['referenceZ', 'footprintArea', 'pointsInPolygon'])) return undefined;
  const ga = v.gridAuthority as VolumeRecord['gridAuthority'];
  if (ga !== undefined && !GRID_AUTHORITY.has(ga)) return undefined;
  const withheldGrid = ga === 'withheld';
  // A withheld record never carries fill/cut/net, no matter what the raw
  // JSON supplies: a hand-edited or corrupted file must not be able to
  // smuggle a cut/fill figure back in under a verdict that refused one.
  const hasVolumeNums = !withheldGrid && finiteFields(v, ['fill', 'cut', 'net']);
  if (!hasVolumeNums && !withheldGrid) return undefined;
  // The field was renamed `density` → `densityNative` to stop calling a native
  // horizontal-unit² figure "points/m²". Older files carry `density`, which held
  // exactly the same native value, so migrating it across is lossless.
  let densityNative: number | undefined;
  if (isFiniteNum(v.densityNative)) {
    densityNative = v.densityNative;
  } else if (isFiniteNum(v.density)) {
    densityNative = v.density;
  } else {
    densityNative = undefined;
  }
  if (densityNative === undefined) return undefined;
  if (typeof v.confidence !== 'string'
    || !VOLUME_CONFIDENCE.has(v.confidence as VolumeRecord['confidence'])) {
    return undefined;
  }
  // fill/cut/net lead, so a record that has them serialises in the same key
  // order it always did.
  const record: VolumeRecord = {
    ...(hasVolumeNums ? { fill: v.fill as number, cut: v.cut as number, net: v.net as number } : {}),
    referenceZ: v.referenceZ as number,
    footprintArea: v.footprintArea as number,
    pointsInPolygon: v.pointsInPolygon as number,
    densityNative,
    confidence: v.confidence as VolumeRecord['confidence'],
  };
  if (ga) {
    record.gridAuthority = ga;
    if (typeof v.gridAuthorityReason === 'string') record.gridAuthorityReason = v.gridAuthorityReason;
    const cc = v.crossCheck;
    if (isRecord(cc) && finiteFields(cc, ['fill', 'cut', 'net']) && typeof cc.method === 'string' && cc.method) {
      record.crossCheck = { fill: cc.fill as number, cut: cc.cut as number, net: cc.net as number, method: cc.method };
    }
  }
  // Optional partial-coverage disclosure (points inside the footprint the
  // integration had to skip). Round-trips when present; older files omit it.
  if (isFiniteNum(v.skippedNonFinite) && v.skippedNonFinite > 0) {
    record.skippedNonFinite = v.skippedNonFinite;
  }
  // Covered share of the footprint (area-weighted cut-fill, v3 on). Older
  // files omit it and stay without it rather than claiming full coverage.
  if (isFiniteNum(v.coverageFraction) && v.coverageFraction >= 0 && v.coverageFraction <= 1) {
    record.coverageFraction = v.coverageFraction;
  }
  if (isFiniteNum(v.interpolatedFraction) && v.interpolatedFraction >= 0 && v.interpolatedFraction <= 1) {
    record.interpolatedFraction = v.interpolatedFraction;
  }
  if (isFiniteNum(v.excludedFraction) && v.excludedFraction >= 0 && v.excludedFraction <= 1) {
    record.excludedFraction = v.excludedFraction;
  }
  // The estimator that produced the figure. A file written before the field
  // existed carries none, and none is left as none: reading it as the current
  // method would give a historical figure a meaning it was never computed
  // under.
  if (typeof v.method === 'string' && v.method.length > 0) record.method = v.method;
  if (isFiniteNum(v.resultSchema)) record.resultSchema = v.resultSchema;
  if (isFiniteNum(v.baseUncertainty) && v.baseUncertainty >= 0) record.baseUncertainty = v.baseUncertainty;
  // Meaningful only beside the figures it qualifies.
  if (hasVolumeNums && isFiniteNum(v.equalAreaBaseOffset) && v.equalAreaBaseOffset !== 0 && Math.abs(v.equalAreaBaseOffset) <= MAX_BASE_OFFSET) record.equalAreaBaseOffset = v.equalAreaBaseOffset;
  // The layer's unit factors when the session was saved. The restore compares
  // them with the reopened layer's; a record without them is restored as saved.
  if (isFiniteNum(v.horizontalUnitToMetres) && v.horizontalUnitToMetres > 0) record.horizontalUnitToMetres = v.horizontalUnitToMetres;
  if (isFiniteNum(v.verticalUnitToMetres) && v.verticalUnitToMetres > 0) record.verticalUnitToMetres = v.verticalUnitToMetres;
  const w = v.withheld;
  if (isRecord(w) && finiteFields(w, ['source', 'analysed']) && (w.excluded === 'unknown' || isFiniteNum(w.excluded))) {
    record.withheld = { source: w.source as number, excluded: w.excluded as number | 'unknown', analysed: w.analysed as number };
    if (isFiniteNum(w.noiseExcluded) && w.noiseExcluded > 0) {
      record.withheld = { ...record.withheld, noiseExcluded: w.noiseExcluded };
    }
    // How the source was reduced, and whether its noise and Withheld labels
    // could be used. Absent on a whole-cloud record and on older files.
    const red = w.reduction;
    if (isRecord(red) && (red.mode === 'voxel-centroids' || red.mode === 'strided-records')
      && finiteFields(red, ['resident', 'declared'])
      && (red.resident as number) >= 0 && (red.declared as number) >= 0) {
      record.withheld = {
        ...record.withheld,
        reduction: { mode: red.mode, resident: red.resident as number, declared: red.declared as number },
      };
    }
    // A voxel source's exclusion was applied only when the record says its
    // centroids kept noise and Withheld points apart; any other voxel record
    // was measured without either exclusion, whatever else it saved.
    if (record.withheld.reduction?.mode === 'voxel-centroids') {
      record.withheld = w.centroidGroups === true && w.exclusionUnavailable === undefined
        ? { ...record.withheld, centroidGroups: true }
        : { ...record.withheld, exclusionUnavailable: 'reduced-sample' };
    }
  }
  // A record withheld on an earlier restore keeps the figures it was saved
  // with, for recovery only; nothing displays or exports them.
  if (withheldGrid && isRecord(v.withheldFigures)) {
    const kept = savedVolumeFigures(v.withheldFigures, true);
    if (Object.keys(kept).length > 0) record.withheldFigures = kept;
  }
  // Figures that cannot be a cut-fill result (cut or fill below zero, a net
  // that is not fill minus cut, a share outside 0..1, shares that do not
  // partition the footprint, no observed support, more interpolation than the
  // live rule allows) are withheld with the
  // reason rather than restored as measured. Judged on the raw values, so a
  // share the reader above would drop still counts against the record, and
  // kept as saved under `withheldFigures`.
  const problem = withheldGrid ? undefined : volumeFieldsProblem(v) ?? volumeFiguresProblem(v);
  return problem ? withheldVolumeRecord(record, problem, savedVolumeFigures(v)) : record;
}

const TRUST_GRADES: ReadonlySet<TrustGrade> = new Set(['green', 'yellow', 'red']);

/** Defensively parse a persisted measurement trust grade; null if malformed. */
function parseMeasurementTrust(v: unknown): MeasurementTrust | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v.grade !== 'string' || !TRUST_GRADES.has(v.grade as TrustGrade)) return undefined;
  if (typeof v.caption !== 'string') return undefined;
  if (typeof v.presentable !== 'boolean') return undefined;
  const reasons = Array.isArray(v.reasons)
    ? v.reasons.filter((r): r is string => typeof r === 'string')
    : [];
  return {
    grade: v.grade as TrustGrade,
    caption: v.caption,
    reasons,
    presentable: v.presentable,
  };
}

function parseAnnotations(v: unknown): Annotation[] {
  if (!Array.isArray(v)) return [];
  const out: Annotation[] = [];
  // Ids already taken in this file: a later duplicate gets a fresh id, so a
  // delete by id removes one annotation.
  const seen = new Set<string>();
  for (const item of withinCap(v, MAX_SESSION_ITEMS, 'annotations')) {
    if (!isRecord(item)) continue;
    // An annotation with no valid position is meaningless — drop it.
    const local = parseVec3Object(item.localPosition);
    if (!local) continue;

    const created = isFiniteNumber(item.createdAt) ? item.createdAt : Date.now();
    const updated = isFiniteNumber(item.updatedAt) ? item.updatedAt : created;
    const fileId = typeof item.id === 'string' && item.id.length > 0
      ? textWithinCap(item.id, MAX_SESSION_ID_CHARS, 'an annotation id')
      : null;
    const id = fileId !== null && !seen.has(fileId) ? fileId : freshAnnotationId();
    seen.add(id);
    const annotation: Annotation = {
      id,
      // A title is never cut: past its cap the file is refused. A note is kept
      // whole at any length; the file's byte ceiling bounds it.
      title:
        typeof item.title === 'string' && item.title.length > 0
          ? textWithinCap(item.title, MAX_ANNOTATION_TITLE_CHARS, 'an annotation title')
          : 'Annotation',
      type: isAnnotationType(item.type) ? item.type : 'note',
      createdAt: created,
      updatedAt: updated,
      localPosition: local,
    };
    if (typeof item.note === 'string' && item.note.length > 0) {
      annotation.note = item.note;
    }
    const world = parseVec3Object(item.worldPosition);
    if (world) annotation.worldPosition = world;
    // The owning layer + CRS label — the world frame's provenance, kept so a
    // report can attribute the annotation and name the survey frame on reload.
    if (typeof item.layerId === 'string' && item.layerId.length > 0) {
      annotation.layerId = textWithinCap(item.layerId, MAX_SESSION_NAME_CHARS, 'a layer name on an annotation');
    }
    if (typeof item.crs === 'string' && item.crs.length > 0) {
      annotation.crs = textWithinCap(item.crs, MAX_SESSION_NAME_CHARS, 'a coordinate system name on an annotation');
    }
    // v8. The owning layer's STABLE id plus the frame the stored position is
    // in. Distinct from `layerId` above, which holds the cloud's display name
    // for report attribution and is not an identity. Malformed ⇒ left
    // undefined, and the migration marks what it assigns as inferred.
    const owner = parseWorkOwnership(item.owner);
    if (owner) annotation.owner = owner;
    const record = parseSourceRecord(item.sourceRecord);
    if (record) annotation.sourceRecord = record;
    if (isRecord(item.cameraState)) annotation.cameraState = parseCameraState(item.cameraState);
    if (typeof item.linkedMeasurementId === 'string') {
      annotation.linkedMeasurementId = textWithinCap(item.linkedMeasurementId, MAX_SESSION_ID_CHARS, 'a measurement id on an annotation');
    }
    // The inspection workflow (severity, open/resolved status, observation
    // date). Additive and OPTIONAL, so it is read version-independently like
    // `layerId` above: a file that carries the block gets it back whatever
    // version it declares, and a file without one yields a plain annotation.
    // Malformed contents degrade inside `parseIssueDetails` rather than
    // failing the import; a block that is not an object is treated as absent.
    const issue = parseIssueDetails(item.issue);
    if (issue) annotation.issue = issue;
    // Attachment references only; the bytes are not part of a session file.
    const attachments = parseAttachmentRefs(item.attachments);
    if (attachments.length > 0) annotation.attachments = attachments;
    const terrainFinding = parseTerrainFinding(item.terrainFinding);
    if (terrainFinding) annotation.terrainFinding = terrainFinding;
    out.push(annotation);
  }
  return out;
}

/**
 * A unique measurement id — `crypto.randomUUID`, else random bytes.
 *
 * Only reached for a session whose stored measurement has no id, and for a shape
 * being drawn whose id a stored measurement has. `randomUUID` needs a secure context;
 * `getRandomValues` does not, so a viewer served over plain http still mints ids
 * that cannot collide with another tab's.
 */
export function freshMeasurementId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint32Array(2);
  c.getRandomValues(bytes);
  return `m_${bytes[0].toString(36).padStart(7, '0')}${bytes[1].toString(36).padStart(7, '0')}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// v3 helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Keep session decoding exhaustive when the renderer adds a colour mode. */
const SESSION_COLOR_MODES = {
  rgb: true, intensity: true, elevation: true, classification: true, normal: true,
  gpsTime: true, returnNumber: true, density: true, coverage: true, confidence: true,
} satisfies Record<ColorMode, true>;

function isColorMode(v: string): v is ColorMode {
  return Object.prototype.hasOwnProperty.call(SESSION_COLOR_MODES, v);
}

/** Type guard for the runtime's PointSizeMode union. */
function isPointSizeMode(v: unknown): v is PointSizeMode {
  return v === 'fixed' || v === 'adaptive' || v === 'density';
}

/**
 * Parse a v3 render-settings block. Returns `null` if the block is missing,
 * malformed, or carries no recognisable fields. Each individual field is
 * defensively parsed so a partial block still yields what's valid (e.g.
 * a missing `edlStrength` doesn't drop the rest).
 */
/** A finite, ordered inclusive `[min, max]` window, or null when malformed. */
function parseWindow(v: unknown): [number, number] | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const a = v[0];
  const b = v[1];
  if (!isFiniteNumber(a) || !isFiniteNumber(b)) return null;
  return a <= b ? [a, b] : [b, a];
}

/**
 * Validate the optional point-filter block, keeping only the windows that
 * parse. Returns null when neither is usable so the field is omitted entirely
 * (an unfiltered session keeps its pre-v6 byte-shape).
 */
function sanitizePointFilters(v: unknown): SessionPointFilters | null {
  if (!isRecord(v)) return null;
  const elevation = parseWindow(v.elevation);
  const intensity = parseWindow(v.intensity);
  if (!elevation && !intensity) return null;
  const out: SessionPointFilters = {};
  if (elevation) out.elevation = elevation;
  if (intensity) out.intensity = intensity;
  return out;
}

/**
 * The sun shading block, kept inside the control ranges, or null when it is
 * not an object with three finite numbers.
 */
function parseSunShading(v: unknown): SessionSunShading | null {
  if (!isRecord(v)) return null;
  const { strength, azimuthDeg, altitudeDeg } = v;
  if (!isFiniteNumber(strength) || !isFiniteNumber(azimuthDeg) || !isFiniteNumber(altitudeDeg)) return null;
  // The ranges of the Sun shading controls (`cleanSun` in render/sunShading/sunTable.ts).
  return {
    strength: Math.min(1, Math.max(0, strength)),
    azimuthDeg: ((azimuthDeg % 360) + 360) % 360,
    altitudeDeg: Math.min(85, Math.max(5, altitudeDeg)),
  };
}

function parseRenderSettings(v: unknown): SessionRenderSettings | null {
  if (!isRecord(v)) return null;
  const sunShading = parseSunShading(v.sunShading);
  // Demand at least one valid field — otherwise the block is meaningless.
  const hasAny =
    sunShading !== null ||
    isFiniteNumber(v.pointSize) ||
    typeof v.edlEnabled === 'boolean' ||
    isFiniteNumber(v.edlStrength) ||
    isPointSizeMode(v.pointSizeMode) ||
    typeof v.antialiasing === 'boolean';
  if (!hasAny) return null;
  return {
    // Defense in depth: clamp on parse to the same [1, 8] range the Viewer and
    // preferences enforce, so a hand-edited / corrupt session can't carry a
    // pathological size even before it reaches setPointSize.
    pointSize: isFiniteNumber(v.pointSize) ? Math.min(8, Math.max(1, v.pointSize)) : 1.5,
    edlEnabled: typeof v.edlEnabled === 'boolean' ? v.edlEnabled : false,
    edlStrength: isFiniteNumber(v.edlStrength) ? v.edlStrength : 0.4,
    pointSizeMode: isPointSizeMode(v.pointSizeMode) ? v.pointSizeMode : 'adaptive',
    antialiasing: typeof v.antialiasing === 'boolean' ? v.antialiasing : true,
    ...(sunShading ? { sunShading } : {}),
  };
}

/**
 * Validate a saved flight path: a non-blank name and at least one run of two
 * or more finite XYZ triples. Used on both write and read, so this app can
 * never save a path it would itself drop on the way back in. A malformed run
 * is dropped; a file whose positions in all exceed
 * {@link MAX_SESSION_FLIGHT_PATH_POINTS} is refused whole, like the other
 * session ceilings, since trimming it would read back a different path than
 * the one shown. Null when nothing usable survives.
 */
function sanitizeSessionFlightPath(v: unknown): SessionFlightPath | null {
  if (!isRecord(v)) return null;
  if (typeof v.name !== 'string' || v.name.trim() === '') return null;
  if (!Array.isArray(v.runs)) return null;
  const runs: number[][] = [];
  let total = 0;
  for (const r of v.runs) {
    if (!Array.isArray(r) || r.length < 6 || r.length % 3 !== 0 || !r.every(isFiniteNumber)) continue;
    total += r.length / 3;
    runs.push(r as number[]);
  }
  if (runs.length === 0) return null;
  if (total > MAX_SESSION_FLIGHT_PATH_POINTS) {
    throw new Error(
      `Session's flight path holds ${total.toLocaleString('en-US')} positions, above the `
        + `${MAX_SESSION_FLIGHT_PATH_POINTS.toLocaleString('en-US')} this viewer will load. `
        + 'None of the file is loaded.',
    );
  }
  const skipped = isFiniteNumber(v.skipped) && v.skipped >= 0 ? Math.floor(v.skipped) : 0;
  const skippedLines = Array.isArray(v.skippedLines)
    ? v.skippedLines.filter(isFiniteNumber).slice(0, 5).map((n) => Math.floor(n))
    : [];
  return {
    name: textWithinCap(v.name, MAX_SESSION_NAME_CHARS, 'a flight path file name'),
    runs,
    skipped,
    skippedLines,
    ...splitCheckFrom(v.check),
  };
}

/** The lines to check of a saved flight path, kept only when the two values can be one number, as in the file. */
function splitCheckFrom(v: unknown): Pick<SessionFlightPath, 'check'> {
  if (!isRecord(v)) return {};
  const { lines, line, first, next } = v;
  const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 1;
  if (!whole(lines) || !whole(line) || typeof first !== 'string' || typeof next !== 'string') return {};
  return first.length <= 40 && mayBeOneNumber(first, next) ? { check: { lines, line, first, next: next.slice(0, 40) } } : {};
}

/** Parse the optional self-describing scan-summary block. */
function parseScanSummary(v: unknown): SessionScanSummary | null {
  if (!isRecord(v)) return null;
  if (typeof v.fileName !== 'string') return null;
  if (!isFiniteNumber(v.sourcePoints)) return null;
  if (!isFiniteNumber(v.width) || !isFiniteNumber(v.depth) || !isFiniteNumber(v.height)) {
    return null;
  }
  const out: SessionScanSummary = {
    fileName: v.fileName,
    sourcePoints: v.sourcePoints,
    width: v.width,
    depth: v.depth,
    height: v.height,
  };
  if (typeof v.sourceArchive === 'string' && v.sourceArchive.length > 0 && v.sourceArchive.length <= 500) out.sourceArchive = v.sourceArchive;
  Object.assign(out, unsavedCopyFrom(v));
  if (typeof v.crs === 'string' && v.crs.length > 0) out.crs = v.crs;
  if (isFiniteNumber(v.epsg)) out.epsg = v.epsg;
  if (typeof v.crsUnit === 'string' && v.crsUnit.length > 0) out.crsUnit = v.crsUnit;
  if (Array.isArray(v.boundsMin) && v.boundsMin.length === 3 && v.boundsMin.every(isFiniteNumber)) {
    out.boundsMin = [v.boundsMin[0], v.boundsMin[1], v.boundsMin[2]];
  }
  if (Array.isArray(v.streamOrigin) && v.streamOrigin.length === 3 && v.streamOrigin.every(isFiniteNumber)) {
    out.streamOrigin = [v.streamOrigin[0], v.streamOrigin[1], v.streamOrigin[2]];
  }
  if (typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(v.sha256)) out.sha256 = v.sha256.toLowerCase();
  const contentFingerprint = sessionContentFingerprint(v.contentFingerprint);
  if (contentFingerprint) out.contentFingerprint = contentFingerprint;
  if (typeof v.sourceAddress === 'string' && /^https?:\/\//i.test(v.sourceAddress) && v.sourceAddress.length <= 2048) {
    out.sourceAddress = canonicalSource(v.sourceAddress);
  }
  if (typeof v.strongEtag === 'string' && v.strongEtag.length > 0 && v.strongEtag.length <= 256 && !/^W\//i.test(v.strongEtag)) {
    out.strongEtag = v.strongEtag;
  }
  return out;
}

// The resolved-CRS parser lives in `./sessionCrs` so the session document and
// the v8 project-frame records validate a persisted CRS through one definition.
