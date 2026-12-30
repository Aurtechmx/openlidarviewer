/**
 * exporters.ts
 *
 * Serialise a `PointCloud` back out to common point-cloud formats: XYZ, CSV,
 * PLY (ASCII) and OBJ. Pure functions — no DOM, no three.js — so they are
 * straightforward to unit-test; the UI layer handles turning the result into
 * a download.
 *
 * Coordinates are written in **global** space (the cloud's local positions
 * plus its `sourceOrigin`), so an exported file carries real-world survey
 * coordinates and round-trips back through the importers at the written
 * precision — each text importer re-reads coordinates in float64 and
 * recentres before narrowing to float32 (PLY declares `double` x/y/z so
 * third-party readers keep that precision too).
 *
 * Two honesty rules (v0.5.4) apply to every format with a comment
 * convention (XYZ `#`, PLY `comment`, OBJ `#`):
 *
 *   - **Declared provenance rides along.** When the cloud carries
 *     `CloudMetadata.sourceMetadata`, the header states the exporter +
 *     version, the source file name, the declared source (sensorModel or
 *     scan name), the declared license and limitations when present — each
 *     verbatim, single-line-sanitised, and explicitly qualified as declared
 *     by the file, not verified by OpenLiDARViewer. A cloud that declares
 *     nothing gets no section, so metadata-less exports stay byte-identical
 *     to earlier releases.
 *   - **Dropped channels are disclosed.** A channel the cloud carries but
 *     the writer does not put in the file (intensity/classification in OBJ,
 *     everything beyond xyz+rgb in PLY, normals in XYZ) is named in a
 *     comment — a silent drop looks identical to "the source never had it".
 *
 * A third rule (v0.6.0): **non-finite points are dropped, and the drop is
 * disclosed.** `toFixed` serialises NaN as a literal `NaN` token, so a point
 * with any non-finite coordinate is skipped, declared counts follow the
 * emitted rows, and the omission count is stated through the same comment
 * channel.
 *
 * A fourth rule (v0.6.0): **a sampled cloud says so.** When the viewer holds
 * fewer points than the file declared — a display-sample cap, a load stride —
 * the header states how many of how many were written and what caused it.
 * Without it the export is indistinguishable from a complete export of a
 * smaller scan, which is the dropped-channel failure one level up.
 *
 * CSV is the deliberate exception to the comment rules: it has no comment
 * convention naive parsers survive, so it stays pure data. The header row is
 * always the first line, then one row per point, and nothing else. What a
 * reader must know rides in ordinary columns (see {@link toXyz}): the origin
 * of the classes, and for a part of the source the source and kept counts and
 * the selection. A non-finite point is dropped without an in-file note.
 *
 * The quick XYZ opens with the same machine-readable CRS header the
 * converter's XYZ writes (`convert/writeAscii.ts`), so `loadXyz` restores the
 * CRS on reopen and a geographic file keeps 7 decimals on every generation.
 */

import { creditLines, sourceCreditsOf } from '../model/sourceCredit';
import { resolveExportDigests, type ExportSourceRef } from '../export/exportDigests';
import type { CrsOriginInput } from '../science/crsOrigin';
import { exportDigestLines, type ExportDigests } from '../science/exportDigestRecord';
import { CLASS_FRAME_REPLACED_TEXT, CLASS_ORIGIN_UNKNOWN_TEXT, CLEARED_CLASS_NOTE } from '../export/clearedClassNote';
import { asciiFold, singleLine } from '../export/safeText';
import type { PointCloud, SourceMetadata, DeclaredMetadataField } from '../model/PointCloud';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, countAttributeInvalid, intensityNormalisationLine, writesDisplayIntensity } from '../model/PointCloud';
import { spectralLosses } from '../convert/spectralLoss';
import { sourcePositions } from '../model/pointFrames';
import { StringLineSink, Utf8ChunkSink, type LineSink } from './textChunks';
import { truncationOf } from './truncation';
import { sourceStepLine } from './sourceCoordinateStep';
import { exportSelection, inheritedSelectionLine, inheritedSelectionOf, inheritedSelectionText, selectionCountFields, SELECTION_COLUMNS, subsetLine, xyzSelectionLine } from './olvSelection';
import { pointBasisOfCloud } from '../export/exportProvenanceLines';
import { xyzCrsHeaderLines, xyzCrsOf, type XyzCrs } from '../convert/writeAscii';
import { withoutBaseCode } from '../convert/baseCode';
import { statesHorizontal, type SourceCrs } from '../convert/crsStatement';
import { degreesByCode } from '../convert/outputCrsKind';
import { canBeDegrees, cloudFitsDegrees, mayHoldDegrees } from './possibleDegrees';
import { DEPTH_AXIS_LINE, verticalUnitComment } from './textVerticalUnit';
import { isWithheld, withheldCount, withheldNotMarkedLine } from '../science/withheldPolicy';
import type { ResolvedCrs } from '../geo/CoordinateTypes';

/** The export formats this module produces. */
export type ExportFormat = 'xyz' | 'csv' | 'ply' | 'obj';

/**
 * Which part of its source a point export holds (`render/clip/clipExportScope.ts`).
 * `basis` is the cloud the written points were taken from: its sample state,
 * not the subset's, decides the SUBSET line and the `-sample` name. `note` is
 * the clip line ("Clipped: k of n points") or the filter selection line
 * ("Filtered: k of n points: ..."), written as a header comment and named in
 * the file as `-clip` (or `suffix`); null when the whole basis is written.
 */
export interface PointExportScope {
  readonly basis: PointCloud;
  readonly note: string | null;
  /** The name suffix for a noted scope; `-clip` when absent (a filter selection names its own). */
  readonly suffix?: string;
}

/** The digests of a point export, with the resolved source CRS when the caller has one. */
type PointExportDigests = ExportDigests & { readonly sourceCrs?: ResolvedCrs };

/** The digests and, for a resolved CRS, the units the source step is stated in. */
async function pointExportDigests(geo: { readonly source?: ExportSourceRef; readonly crs?: (CrsOriginInput & Partial<ResolvedCrs>) | null }): Promise<PointExportDigests> {
  const digests = await resolveExportDigests(geo.source, geo.crs);
  return geo.crs && 'kind' in geo.crs ? { ...digests, sourceCrs: geo.crs as ResolvedCrs } : digests;
}

/** The SUBSET line for the source the written points came from. */
function scopedSubsetLine(cloud: PointCloud, scope: PointExportScope | undefined): string | null {
  return subsetLine(scope?.basis ?? cloud);
}

/** The earlier selection of a cloud reopened from an OLV CSV, as a comment line. */
function inheritedLines(cloud: PointCloud, scope: PointExportScope | undefined): string[] {
  const h = inheritedSelectionOf(scope?.basis ?? cloud);
  return h ? [inheritedSelectionLine(h)] : [];
}

/** The clip line, when the export writes a clipped part of its source. */
function scopeLines(scope: PointExportScope | undefined): string[] {
  return scope?.note ? [scope.note] : [];
}

/**
 * The point-basis line for a source file that held fewer records than it
 * declares, so a quick export never reads as the whole file. Null for a
 * complete read, where these formats keep their earlier header.
 */
function truncatedSourceLine(cloud: PointCloud, scope: PointExportScope | undefined): string | null {
  const basis = scope?.basis ?? cloud;
  return truncationOf(basis) ? pointBasisOfCloud(basis, null) : null;
}

/** Format a coordinate to millimetre precision without exponent notation. */
function coord(v: number): string {
  return v.toFixed(3);
}

/** True when point `i` has three finite coordinates — writable as text. */
function isFinitePoint(positions: Float32Array, i: number): boolean {
  return (
    Number.isFinite(positions[i * 3]) &&
    Number.isFinite(positions[i * 3 + 1]) &&
    Number.isFinite(positions[i * 3 + 2])
  );
}

/** Points whose coordinates are all finite; only these are serialised. */
function finitePointCount(positions: Float32Array, n: number): number {
  let finite = 0;
  for (let i = 0; i < n; i++) if (isFinitePoint(positions, i)) finite++;
  return finite;
}

/** Disclosure line for skipped non-finite points (comment prefix per format). */
function omittedPointsLine(omitted: number): string {
  return `${omitted} point${omitted === 1 ? '' : 's'} with non-finite coordinates - omitted`;
}

/**
 * Horizontal-coordinate formatter (v0.4.5, workplan C5 — extended to PLY/OBJ
 * in v0.5.4). Projected/local frames keep the millimetre 3 dp; a GEOGRAPHIC
 * CRS gets 7 dp, because 3 dp of a degree is ~110 m of position — the old
 * fixed precision silently destroyed lat/lon exports. 1e-7° ≈ 1.1 cm at the
 * equator, matching the survey convention for degree output. Z stays 3 dp
 * in both cases (heights are linear units even in a geographic CRS).
 */
function horizontalCoordFormatter(cloud: PointCloud, resolvedIsGeographic: boolean | undefined, crs: SourceCrs | null | undefined): (v: number) => string {
  // With no system and no unit stated, or only a code that is no projected CRS, values that fit degrees keep 7 decimals too.
  const source = crs === undefined ? cloud.metadata?.crs : crs;
  const fine = geographicOutput(cloud, resolvedIsGeographic, crs)
    || (mayHoldDegrees(cloud.sourceFormat) && (!statesHorizontal(source) || degreesByCode(source) === 'open') && canBeDegrees(cloud.pointCount, (i, out) => { cloud.worldXYZ(i, out as [number, number, number]); }));
  return fine ? (v) => v.toFixed(7) : coord;
}

/** True when x and y are written as degrees: see {@link horizontalCoordFormatter}. */
function geographicOutput(cloud: PointCloud, resolvedIsGeographic: boolean | undefined, crs: SourceCrs | null | undefined): boolean {
  // The RESOLVED active CRS decides lat/lon precision when the caller supplies it
  // (a user override to a geographic CRS must write 7 dp, not the projected 3 dp),
  // falling back to the file's declared CRS only for a pure caller that wires none.
  // `??` keeps an explicit `false` (resolved to projected/local) from resurrecting
  // a declared `isGeographic: true`.
  // Longitude and latitude columns in a source with no CRS are degrees too: the
  // unit is known while the CRS is not, and more decimals lose nothing.
  // A geographic code in the projected key over values that fit degrees also means
  // degrees, although the flag is then false. When a flag is given with no record,
  // the CRS record of the file is not read.
  const source = crs ?? (resolvedIsGeographic === undefined ? cloud.metadata?.crs : null);
  return (resolvedIsGeographic ?? cloud.metadata?.crs?.isGeographic === true)
    || cloud.metadata?.horizontalUnit?.unit === 'degree'
    || (degreesByCode(source) === 'stated' && cloudFitsDegrees(cloud));
}

// ─────────────────────────────────────────────────────────────────────────────
// Declared provenance + channel-drop disclosure (v0.5.4)
// ─────────────────────────────────────────────────────────────────────────────

/** Longest declared value quoted into a header line before truncation. */
const DECLARED_VALUE_MAX = 160;

/**
 * Collapse a declared value to one line and cap its length — a declared
 * string is verbatim FILE data, so it must never be able to inject a line
 * break (which would corrupt line-oriented formats) or swallow a header in
 * pathological lengths. Truncation is disclosed by the ellipsis.
 */
function declaredLine(v: string): string {
  const flat = v.replace(/\s+/g, ' ').trim();
  return flat.length > DECLARED_VALUE_MAX ? `${flat.slice(0, DECLARED_VALUE_MAX)}...` : flat;
}

/**
 * Find a declared field by its local name. Multi-scan files prefix per-scan
 * fields ("scan 2 sensorModel"), so the suffix match covers both shapes;
 * standard fields win over extension-namespace ones of the same name.
 */
function declaredField(
  meta: SourceMetadata,
  name: string,
): DeclaredMetadataField | undefined {
  const match = (f: DeclaredMetadataField): boolean =>
    f.name === name || f.name.endsWith(` ${name}`);
  return meta.standard.find(match) ?? meta.extensions.find(match);
}

/**
 * Source SHA-256 and CRS origin lines (`exportDigestRecord.ts`). A point
 * export does not come from an analysis, so it carries no analysis-input
 * digest. CSV has no comment slot: its sidecar carries them
 * ({@link pointCsvProvenance}).
 */
function digestLines(digests: PointExportDigests | undefined): string[] {
  return digests ? exportDigestLines(digests) : [];
}

/** The unit of the heights, when the source declares one and no vertical code states it, and whether z is a depth. PLY and OBJ have no other place for it. */
function heightUnitLines(digests: PointExportDigests | undefined): string[] {
  const crs = digests?.sourceCrs ? xyzCrsOf(digests.sourceCrs) : null;
  const line = crs && crs.verticalEpsg == null ? verticalUnitComment(crs.verticalUnitToMetres) : null;
  return [...(line ? [line.slice(2)] : []), ...(crs?.verticalAxisDown ? [DEPTH_AXIS_LINE.slice(2)] : [])];
}

/**
 * The declared-provenance header lines (WITHOUT a comment prefix — each
 * format prepends its own), with the source's 32-bit coordinate step and the
 * credits. The declared fields are written only when the cloud carries source
 * metadata; everything quoted is the file's own declaration, so the block
 * closes with the standing not-verified disclosure.
 */
function provenanceLines(cloud: PointCloud, digests: PointExportDigests | undefined): string[] {
  const step = sourceStepLine(cloud.metadata?.sourceFloat32, digests?.sourceCrs !== undefined ? digests.sourceCrs : cloud.metadata?.crs);
  const always = [
    ...(step ? [step.text] : []),
    ...creditLines(sourceCreditsOf(cloud)).map((c) => `source credit: ${declaredLine(c)}`),
  ];
  const meta = cloud.metadata?.sourceMetadata;
  if (!meta || (meta.standard.length === 0 && meta.extensions.length === 0)) return always;
  const lines: string[] = [
    ...always,
    `exported by OpenLiDARViewer v${__APP_VERSION__}`,
    `source file: ${declaredLine(cloud.name)}`,
  ];
  const source = declaredField(meta, 'sensorModel') ?? declaredField(meta, 'name');
  if (source) lines.push(`declared source: ${declaredLine(source.value)}`);
  const license = declaredField(meta, 'license');
  if (license) lines.push(`declared license: ${declaredLine(license.value)}`);
  const limitations = declaredField(meta, 'limitations');
  if (limitations) lines.push(`declared limitations: ${declaredLine(limitations.value)}`);
  lines.push('declared by the file, not verified by OpenLiDARViewer');
  return lines;
}

/**
 * Disclosure lines for channels the cloud carries but `carried` says the
 * writer does not put in the file. `unrepresentable` names channels the
 * FORMAT cannot express (worded "not representable"); everything else the
 * format could express but this writer does not is worded honestly as
 * "not written by this exporter".
 */
function droppedChannelLines(
  cloud: PointCloud,
  target: 'xyz' | 'ply' | 'obj',
  carried: { intensity?: boolean; classification?: boolean; normals?: boolean },
  unrepresentable: readonly string[],
): string[] {
  const dropped: string[] = [];
  if (cloud.intensity && !carried.intensity) dropped.push('intensity');
  if (cloud.classification && !carried.classification) dropped.push('classification');
  if (cloud.normals && !carried.normals) dropped.push('normals');
  const lines = dropped.map((ch) =>
    unrepresentable.includes(ch)
      ? `${ch} channel not representable in OBJ - omitted`
      : `${ch} channel not written by this exporter - omitted`,
  );
  const withheld = target === 'xyz' ? 0 : withheldCount(cloud.classificationFlags);
  if (withheld > 0) lines.push(withheldNotMarkedLine(withheld));
  const colourMissing = cloud.colors ? countAttributeInvalid(cloud.attributeInvalid?.length === cloud.pointCount ? cloud.attributeInvalid : undefined, ATTR_COLOUR_INVALID, cloud.pointCount) : 0;
  return [...lines, ...spectralLosses(cloud.metadata?.spectral, { colourMissing }, target).map((l) => `reduced copy of the source: ${l}`)];
}

/** Flagged-invalid counts for the colour and intensity this export would write. */
function invalidCounts(cloud: PointCloud, colour: boolean, intensity: boolean): { colour: number; intensity: number } {
  const n = cloud.pointCount;
  const mask = cloud.attributeInvalid?.length === n ? cloud.attributeInvalid : undefined;
  return {
    colour: colour ? countAttributeInvalid(mask, ATTR_COLOUR_INVALID, n) : 0,
    intensity: intensity ? countAttributeInvalid(mask, ATTR_INTENSITY_INVALID, n) : 0,
  };
}

/** Names the attributes a file flags invalid, with the counts: "colour (2 points) and intensity (1 point)". */
function invalidSummary(c: { colour: number; intensity: number }): string {
  const part = (name: string, k: number): string => `${name} (${k.toLocaleString('en-US')} point${k === 1 ? '' : 's'})`;
  return [c.colour > 0 ? part('colour', c.colour) : '', c.intensity > 0 ? part('intensity', c.intensity) : '']
    .filter(Boolean)
    .join(' and ');
}

/** The line for a format with no null colour: the colour is left out of the whole file. */
function colourOmittedLine(bad: number, format: string): string {
  return `colour omitted: ${bad.toLocaleString('en-US')} point${bad === 1 ? ' is' : 's are'} flagged invalid by the source and ${format} colour has no null value`;
}

/**
 * The `classification_origin` value of a CSV. The base is `source` for codes
 * read from the source, `cleared` for source codes cleared in the viewer, and
 * `derived:<method>` (or `derived`) for codes the heuristic classifier made.
 * When points were reclassified by hand, source codes are written `edited`
 * and the other bases take a `+edited` suffix: `cleared+edited`,
 * `derived:<method>+edited`. Derived codes from Fill unclassified, where the
 * producer classes were kept, take `+filled` before any `+edited`. Derived
 * codes made before the coordinate system of the scan was changed end in
 * `+frame-replaced`.
 * Source codes of unknown origin (`ClassMark.originUnknown`: an earlier
 * build changed them without saying how) are written `unknown`, and
 * `unknown+edited` when they were also edited by hand since.
 * `handEdited` is the caller's record of hand edits made in the app; codes
 * reopened from a file that said they were edited (`ClassMark.edited`) count
 * too. One value for the whole file; see {@link classificationOriginOfRow}.
 */
export function classificationOriginValue(cloud: PointCloud, handEdited = false): string {
  const prov = cloud.classificationProvenance;
  const edited = handEdited || cloud.classMark.edited === true;
  if (prov === 'source' && cloud.classMark.originUnknown === true) return edited ? 'unknown+edited' : 'unknown';
  if (prov !== 'derived' && prov !== 'cleared') return edited ? 'edited' : 'source';
  const base = prov === 'derived' ? (cloud.derivedMethod ? `derived:${cloud.derivedMethod}` : 'derived') : 'cleared';
  const filled = prov === 'derived' && cloud.classMark.filled === true ? `${base}+filled` : base;
  return `${filled}${edited ? '+edited' : ''}${prov === 'derived' && cloud.derivedClassificationFrameInvalid ? '+frame-replaced' : ''}`;
}

/**
 * The origin of each row after Fill unclassified, when the cloud still holds
 * the producer codes it replaced and nothing was edited by hand: `source` for
 * a producer class kept, the whole-file value for a filled gap. Null when the
 * whole-file value applies to every row, which includes a fill whose kept
 * codes held hand edits (`ClassMark.edited`, set by the fill itself).
 */
export function classificationOriginOfRow(cloud: PointCloud, handEdited = false): ((i: number) => string) | null {
  const n = cloud.pointCount;
  const codes = cloud.classification;
  const before = cloud.originalClassification;
  if (cloud.classificationProvenance !== 'derived' || cloud.classMark.filled !== true || handEdited || cloud.classMark.edited === true) return null;
  if (!codes || codes.length !== n || !before || before.length !== n) return null;
  const filled = classificationOriginValue(cloud, false);
  // Class 0 and 1 are the gaps Fill unclassified derives; every other code was kept.
  return (i) => (before[i] !== 0 && before[i] !== 1 && before[i] === codes[i] ? 'source' : filled);
}

/** The XYZ note for derived codes from Fill unclassified. */
const FILLED_CLASS_NOTE = '# classification: FILLED (producer classes kept; only unclassified points were derived)';

/** The XYZ note for derived codes made before the coordinate system of the scan was changed. */
const FRAME_REPLACED_CLASS_NOTE = `# classification: FRAME REPLACED (${CLASS_FRAME_REPLACED_TEXT})`;

/** The XYZ note for classes edited by hand in the viewer. */
const EDITED_CLASS_NOTE = '# classification: EDITED (points reclassified by hand in the viewer)';

/** The XYZ note for source codes of unknown origin. */
const ORIGIN_UNKNOWN_CLASS_NOTE = `# classification: ORIGIN UNKNOWN (${CLASS_ORIGIN_UNKNOWN_TEXT})`;

/** A CSV field: quoted when it holds a comma, a quote or a line break (RFC 4180). */
function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Emit the XYZ/CSV file one line at a time. The single place its rows are formatted. */
function emitXyz(sink: LineSink, cloud: PointCloud, delimiter: string, resolvedIsGeographic: boolean | undefined, digests: PointExportDigests | undefined, scope?: PointExportScope, crs?: XyzCrs, handEdited = false): void {
  // World coordinates come from the SOURCE origin, which is fixed for the
  // cloud's life. `origin` moves when a layer mounts into a project frame;
  // sourceOrigin does not, so an export stays in the file's real-world frame
  // regardless of project membership. (Today the two coincide — mounting is
  // off — so this is a no-op that stays correct once mounting rebases layers.)
  // Through the accessor, not a destructure: the position gate matches
  // `.positions` and cannot see a destructured binding, so the whole of this
  // file sat outside it. Finiteness does not depend on frame, but the read
  // being declared does.
  const positions = sourcePositions(cloud);
  const { colors } = cloud;
  const n = cloud.pointCount;
  const omitted = n - finitePointCount(positions, n);
  let written = 0;
  const lines = { push: (l: string): void => { sink.line(l); written++; } };
  const csv = delimiter === ',';
  const hcoord = horizontalCoordFormatter(cloud, resolvedIsGeographic, digests?.sourceCrs);
  // Length guards: a malformed cloud with a misaligned channel drops the
  // column rather than writing values from the wrong points.
  const intensity =
    cloud.intensity?.length === n ? cloud.intensity : undefined;
  // The measured intensity, when the 16-bit store changes a value; written
  // in place of the store.
  const measured = intensity && cloud.sourceIntensity?.length === n ? cloud.sourceIntensity : undefined;
  const intensityNote = intensity && writesDisplayIntensity(cloud.metadata, measured) ? intensityNormalisationLine(cloud.metadata, false) : null;
  const classification =
    cloud.classification?.length === n
      ? cloud.classification
      : undefined;
  const bad = invalidCounts(cloud, colors !== undefined, intensity !== undefined);
  // Written only when a point is Withheld, so other files keep their columns.
  const flags = cloud.classificationFlags?.length === n && withheldCount(cloud.classificationFlags) > 0 ? cloud.classificationFlags : undefined;
  const invalidNote = bad.colour + bad.intensity > 0
    ? `${invalidSummary(bad)} flagged invalid by the source: written as nan, meaning unavailable`
    : null;
  const truncated = truncatedSourceLine(cloud, scope);
  const subset = scopedSubsetLine(cloud, scope);
  // CSV: the facts about which part of the source this is, in ordinary columns.
  // A reopened OLV CSV's own selection comes first, then this file's.
  const inherited = inheritedSelectionOf(scope?.basis ?? cloud);
  const selectionText = [inherited ? inheritedSelectionText(inherited) : null, truncated, subset, ...scopeLines(scope)]
    .filter((l): l is string => l !== null)
    .map((l) => asciiFold(singleLine(l))).join('; ');
  // Each count has one meaning (see olvSelection.ts): the source's declared
  // count, the records read, the points held, and the rows written.
  // The same history as a structured XYZ line, so a reopened XYZ keeps it.
  const history = exportSelection(scope?.basis ?? cloud, n - omitted, selectionText);
  const csvSelection = csv && history
    ? [...selectionCountFields({ ...history, keptPoints: n - omitted }), csvField(selectionText)]
    : null;
  const csvOrigin = csv && classification ? classificationOriginValue(cloud, handEdited) : null;
  const rowOrigin = csvOrigin ? classificationOriginOfRow(cloud, handEdited) : null;
  // Same rule as the header note: a mask that does not match the points is dropped.
  const mask = cloud.attributeInvalid?.length === n ? cloud.attributeInvalid : undefined;
  const columns = [
    'x',
    'y',
    'z',
    ...(colors ? ['r', 'g', 'b'] : []),
    // An intensity rescaled at load is named as normalised: it is a display
    // mapping onto 0–65535, not the source value.
    // The measured values, when written, are not the mapping.
    ...(intensity ? [intensityNote ? 'intensity_normalised' : 'intensity'] : []),
    ...(classification ? ['classification'] : []),
    ...(flags ? ['withheld'] : []),
  ];
  // A CSV carries no CRS code, so degrees are named `lon` and `lat`: the
  // reader then records them as degrees and the next export keeps 7 decimals.
  const csvAxes = geographicOutput(cloud, resolvedIsGeographic, digests?.sourceCrs) ? ['lon', 'lat'] : ['x', 'y'];
  const csvColumns = [
    ...csvAxes,
    ...columns.slice(2),
    ...(csvOrigin ? ['classification_origin'] : []),
    ...(csvSelection ? SELECTION_COLUMNS : []),
  ];
  const csvTail = [...(csvOrigin ? [csvField(csvOrigin)] : []), ...(csvSelection ?? [])];
  const csvSelectionTail = csvSelection ?? [];
  // Honest provenance: when the classification column was DERIVED by the
  // viewer's heuristic classifier (not read from the source), stamp it so a
  // downstream reader never mistakes derived codes for a producer's
  // survey-grade classification. In XYZ a leading `#` comment; in CSV the
  // `classification_origin` column, as its first line must be the header.
  const prov = classification ? cloud.classificationProvenance : 'none';
  const derivedNote =
    prov === 'derived'
      ? '# classification: DERIVED (heuristic ground/vegetation/building' +
        `${cloud.derivedMethod ? `, ${cloud.derivedMethod}` : ''} - ` +
        'not survey-grade; validate before relying on it)'
      : prov === 'cleared' ? `# classification: CLEARED (${CLEARED_CLASS_NOTE})` : null;
  const filledNote = prov === 'derived' && cloud.classMark.filled === true ? FILLED_CLASS_NOTE : null;
  // Comment lines are folded to ASCII: readers differ on the encoding they assume.
  // Each is kept to one line here, whatever text it carries, so no field can
  // start a line of its own and be read as a point row or a `# columns:` line.
  const note = (l: string): void => lines.push(asciiFold(singleLine(l)));
  if (csv) {
    // The header row is the first line: no comment line precedes it.
    lines.push(csvColumns.join(','));
  } else {
    if (crs) for (const l of xyzCrsHeaderLines(crs)) note(l);
    for (const l of provenanceLines(cloud, digests)) note(`# ${l}`);
    for (const l of digestLines(digests)) note(`# ${l}`);
    for (const l of inheritedLines(cloud, scope)) note(`# ${l}`);
    if (truncated) note(`# ${truncated}`);
    if (subset) note(`# ${subset}`);
    for (const l of scopeLines(scope)) note(`# ${l}`);
    if (derivedNote) note(derivedNote);
    if (filledNote) note(filledNote);
    if (prov === 'derived' && cloud.derivedClassificationFrameInvalid) note(FRAME_REPLACED_CLASS_NOTE);
    if (prov === 'source' && cloud.classMark.originUnknown === true) note(ORIGIN_UNKNOWN_CLASS_NOTE);
    // Hand edits: the same fact the CSV states with `edited` or `+edited`.
    if (classification && (handEdited || cloud.classMark.edited === true)) note(EDITED_CLASS_NOTE);
    if (intensityNote) note(`# ${intensityNote}`);
    if (invalidNote) note(`# ${invalidNote}`);
    for (const l of droppedChannelLines(cloud, 'xyz', { intensity: true, classification: true }, []))
      note(`# ${l}`);
    if (omitted > 0) note(`# ${omittedPointsLine(omitted)}`);
    // The selection the lines above state, in a form the reader restores.
    if (history) note(`# ${xyzSelectionLine(history)}`);
    // Longitude and latitude with no code to say so: the names tell a reader they are degrees.
    const named = cloud.metadata?.horizontalUnit?.unit === 'degree' && crs?.epsg == null && !crs?.crsName;
    if (intensity || classification || flags || named) note(`# columns: ${(named ? ['lon', 'lat', ...columns.slice(2)] : columns).join(' ')}`);
  }

  const w: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (!isFinitePoint(positions, i)) continue;
    cloud.worldXYZ(i, w);
    const row: Array<string | number> = [hcoord(w[0]), hcoord(w[1]), coord(w[2])];
    const none = csv ? '' : 'nan';
    if (colors) {
      if (mask && (mask[i] & ATTR_COLOUR_INVALID) !== 0) row.push(none, none, none);
      else row.push(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]);
    }
    if (intensity) {
      const missing = (mask && (mask[i] & ATTR_INTENSITY_INVALID) !== 0) || (measured && !Number.isFinite(measured[i]));
      row.push(missing ? none : measured ? String(measured[i]) : intensity[i]);
    }
    if (classification) row.push(classification[i]);
    if (flags) row.push(isWithheld(flags[i]!) ? 1 : 0);
    if (csv) row.push(...(rowOrigin ? [rowOrigin(i), ...csvSelectionTail] : csvTail));
    lines.push(row.join(delimiter));
  }
  // Nothing written still ends in a newline.
  if (written === 0) sink.line('');
}

/** {@link toXyz} as UTF-8 byte chunks, so a large cloud never builds one huge string. */
export function toXyzBytes(cloud: PointCloud, delimiter = ' ', resolvedIsGeographic?: boolean, digests?: PointExportDigests, chunkChars?: number, scope?: PointExportScope, crs?: XyzCrs, handEdited?: boolean): Uint8Array {
  const sink = new Utf8ChunkSink(chunkChars);
  emitXyz(sink, cloud, delimiter, resolvedIsGeographic, digests, scope, crs, handEdited);
  return sink.bytes();
}

/**
 * Serialise to plain-text XYZ (or CSV when `delimiter` is `,`).
 * Columns: `x y z`, then — each only when the cloud carries the channel —
 * `r g b` (0–255), `intensity` (the measured value where it is held, else the
 * 16-bit store; `intensity_normalised` when that store is a display mapping, as
 * for a 0 to 1 range scaled ×65535) and `classification` (raw ASPRS code). An XYZ gets `#`
 * comment lines (provenance, channel notes, `# columns: …`) only when there
 * is something to say, and the CRS header when the caller passes `crs`.
 * Importers, ours included, skip `#` comment lines by long-standing XYZ
 * convention. A value the file flags invalid is written `nan` (XYZ) or as an
 * empty field (CSV).
 *
 * A CSV never gets comment lines: its first line is the header row, then one
 * row per point. Two groups of columns follow the point's own values:
 * `classification_origin` (`source`, `edited`, `cleared`, `derived:<method>`,
 * `unknown`, or a non-source base with `+edited`; see {@link classificationOriginValue})
 * when classification is written, and `source_points`, `read_points`,
 * `sample_points`, `kept_points`, `point_kind` and `selection` when the file
 * holds part of its source (a clip, a filter, a display sample, a truncated
 * file, or a reopened CSV that held part of its own source). The counts are
 * the source's declared count (empty when it declared none), the records
 * read, the points held and the rows written; `point_kind` is
 * `source-records` or `voxel-centroids` (see `olvSelection.ts`). These hold
 * one value for the whole file, repeated on every row.
 */
export function toXyz(cloud: PointCloud, delimiter = ' ', resolvedIsGeographic?: boolean, digests?: PointExportDigests): string {
  const sink = new StringLineSink();
  emitXyz(sink, cloud, delimiter, resolvedIsGeographic, digests);
  return sink.text();
}

/** Serialise to CSV — comma-delimited XYZ with a header row. */
export function toCsv(cloud: PointCloud, resolvedIsGeographic?: boolean): string {
  return toXyz(cloud, ',', resolvedIsGeographic);
}

/** Emit the ASCII PLY file one line at a time. The single place its rows are formatted. */
function emitPly(sink: LineSink, cloud: PointCloud, resolvedIsGeographic: boolean | undefined, digests: PointExportDigests | undefined, scope?: PointExportScope): void {
  // World coordinates come from the SOURCE origin, which is fixed for the
  // cloud's life. `origin` moves when a layer mounts into a project frame;
  // sourceOrigin does not, so an export stays in the file's real-world frame
  // regardless of project membership. (Today the two coincide — mounting is
  // off — so this is a no-op that stays correct once mounting rebases layers.)
  // Through the accessor, not a destructure: the position gate matches
  // `.positions` and cannot see a destructured binding, so the whole of this
  // file sat outside it. Finiteness does not depend on frame, but the read
  // being declared does.
  const positions = sourcePositions(cloud);
  const n = cloud.pointCount;
  const badColour = invalidCounts(cloud, cloud.colors !== undefined, false).colour;
  const colors = badColour > 0 ? undefined : cloud.colors;
  const finite = finitePointCount(positions, n);
  const omitted = n - finite;
  const hcoord = horizontalCoordFormatter(cloud, resolvedIsGeographic, digests?.sourceCrs);

  // `double` x/y/z: the values are global survey coordinates written at
  // millimetre precision, and a `float` declaration instructs conforming
  // readers to store them in float32 — snapping a UTM northing onto a
  // ~0.25 m grid. ASCII PLY readers accept `double` universally.
  const header = [
    'ply',
    'format ascii 1.0',
    'comment Generated by OpenLiDARViewer',
    ...provenanceLines(cloud, digests).map((l) => `comment ${l}`),
    ...digestLines(digests).map((l) => `comment ${l}`),
    ...heightUnitLines(digests).map((l) => `comment ${l}`),
    ...inheritedLines(cloud, scope).map((l) => `comment ${l}`),
    ...(truncatedSourceLine(cloud, scope) ? [`comment ${truncatedSourceLine(cloud, scope)}`] : []),
    ...(scopedSubsetLine(cloud, scope) ? [`comment ${scopedSubsetLine(cloud, scope)}`] : []),
    ...scopeLines(scope).map((l) => `comment ${l}`),
    ...droppedChannelLines(cloud, 'ply', {}, []).map((l) => `comment ${l}`),
    ...(badColour > 0 ? [`comment ${colourOmittedLine(badColour, 'PLY')}`] : []),
    ...(omitted > 0 ? [`comment ${omittedPointsLine(omitted)}`] : []),
    `element vertex ${finite}`,
    'property double x',
    'property double y',
    'property double z',
  ];
  if (colors) {
    header.push('property uchar red', 'property uchar green', 'property uchar blue');
  }
  header.push('end_header');

  // The ASCII PLY header is ASCII by spec, comments included.
  // One header line per entry: a line break inside one would end the header early.
  sink.line(header.map((l) => asciiFold(singleLine(l))).join('\n'));
  const w: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (!isFinitePoint(positions, i)) continue;
    cloud.worldXYZ(i, w);
    const x = hcoord(w[0]);
    const y = hcoord(w[1]);
    const z = coord(w[2]);
    if (colors) {
      sink.line(`${x} ${y} ${z} ${colors[i * 3]} ${colors[i * 3 + 1]} ${colors[i * 3 + 2]}`);
    } else {
      sink.line(`${x} ${y} ${z}`);
    }
  }
}

/** {@link toPly} as UTF-8 byte chunks, so a large cloud never builds one huge string. */
export function toPlyBytes(cloud: PointCloud, resolvedIsGeographic?: boolean, digests?: PointExportDigests, chunkChars?: number, scope?: PointExportScope): Uint8Array {
  const sink = new Utf8ChunkSink(chunkChars);
  emitPly(sink, cloud, resolvedIsGeographic, digests, scope);
  return sink.bytes();
}

/** Serialise to ASCII PLY, with `uchar` RGB when the cloud carries colour. */
export function toPly(cloud: PointCloud, resolvedIsGeographic?: boolean, digests?: PointExportDigests): string {
  const sink = new StringLineSink();
  emitPly(sink, cloud, resolvedIsGeographic, digests);
  return sink.text();
}

/** Emit the OBJ file one line at a time. The single place its rows are formatted. */
function emitObj(sink: LineSink, cloud: PointCloud, resolvedIsGeographic: boolean | undefined, digests: PointExportDigests | undefined, scope?: PointExportScope): void {
  // World coordinates come from the SOURCE origin, which is fixed for the
  // cloud's life. `origin` moves when a layer mounts into a project frame;
  // sourceOrigin does not, so an export stays in the file's real-world frame
  // regardless of project membership. (Today the two coincide — mounting is
  // off — so this is a no-op that stays correct once mounting rebases layers.)
  // Through the accessor, not a destructure: the position gate matches
  // `.positions` and cannot see a destructured binding, so the whole of this
  // file sat outside it. Finiteness does not depend on frame, but the read
  // being declared does.
  const positions = sourcePositions(cloud);
  const n = cloud.pointCount;
  const badColour = invalidCounts(cloud, cloud.colors !== undefined, false).colour;
  const colors = badColour > 0 ? undefined : cloud.colors;
  const finite = finitePointCount(positions, n);
  const omitted = n - finite;
  const hcoord = horizontalCoordFormatter(cloud, resolvedIsGeographic, digests?.sourceCrs);

  const header: string[] = [
    '# OpenLiDARViewer point-cloud export',
    `# ${finite} points`,
    ...provenanceLines(cloud, digests).map((l) => `# ${l}`),
    ...digestLines(digests).map((l) => `# ${l}`),
    ...heightUnitLines(digests).map((l) => `# ${l}`),
    ...inheritedLines(cloud, scope).map((l) => `# ${l}`),
    ...(truncatedSourceLine(cloud, scope) ? [`# ${truncatedSourceLine(cloud, scope)}`] : []),
    ...(scopedSubsetLine(cloud, scope) ? [`# ${scopedSubsetLine(cloud, scope)}`] : []),
    ...scopeLines(scope).map((l) => `# ${l}`),
    ...droppedChannelLines(cloud, 'obj', {}, ['intensity', 'classification']).map((l) => `# ${l}`),
    ...(badColour > 0 ? [`# ${colourOmittedLine(badColour, 'OBJ')}`] : []),
    ...(omitted > 0 ? [`# ${omittedPointsLine(omitted)}`] : []),
  ];
  for (const l of header) sink.line(asciiFold(singleLine(l)));
  const w: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (!isFinitePoint(positions, i)) continue;
    cloud.worldXYZ(i, w);
    const x = hcoord(w[0]);
    const y = hcoord(w[1]);
    const z = coord(w[2]);
    if (colors) {
      const r = (colors[i * 3] / 255).toFixed(4);
      const g = (colors[i * 3 + 1] / 255).toFixed(4);
      const b = (colors[i * 3 + 2] / 255).toFixed(4);
      sink.line(`v ${x} ${y} ${z} ${r} ${g} ${b}`);
    } else {
      sink.line(`v ${x} ${y} ${z}`);
    }
  }
}

/** {@link toObj} as UTF-8 byte chunks, so a large cloud never builds one huge string. */
export function toObjBytes(cloud: PointCloud, resolvedIsGeographic?: boolean, digests?: PointExportDigests, chunkChars?: number, scope?: PointExportScope): Uint8Array {
  const sink = new Utf8ChunkSink(chunkChars);
  emitObj(sink, cloud, resolvedIsGeographic, digests, scope);
  return sink.bytes();
}

/**
 * Serialise to OBJ as a vertex-only cloud. Colour, when present, is written
 * with the widely-supported `v x y z r g b` extension (channels in 0–1).
 * OBJ has no standard slot for intensity or classification, so those
 * channels are disclosed as omitted rather than dropped silently.
 */
export function toObj(cloud: PointCloud, resolvedIsGeographic?: boolean, digests?: PointExportDigests): string {
  const sink = new StringLineSink();
  emitObj(sink, cloud, resolvedIsGeographic, digests);
  return sink.text();
}

/** Serialise `cloud` to `format`. */
export function exportCloud(
  cloud: PointCloud,
  format: ExportFormat,
  resolvedIsGeographic?: boolean,
  digests?: PointExportDigests,
): string {
  switch (format) {
    case 'xyz': return toXyz(cloud, ' ', resolvedIsGeographic, digests);
    case 'csv': return toCsv(cloud, resolvedIsGeographic);
    case 'ply': return toPly(cloud, resolvedIsGeographic, digests);
    case 'obj': return toObj(cloud, resolvedIsGeographic, digests);
    default: {
      const exhaustive: never = format;
      throw new Error(`Unknown export format: ${String(exhaustive)}`);
    }
  }
}

/** The suffix a sample export carries in its name (the converter's `DISPLAY_SAMPLE_SUFFIX`). */
const SAMPLE_SUFFIX = '-sample';

/** The suffix a clipped export carries in its name: CSV has no other place to say so. */
const CLIP_SUFFIX = '-clip';

/**
 * The download name for a point export: `<base>.<format>`, or
 * `<base>-sample.<format>` when the cloud is a subset of its source (the same
 * test that writes the SUBSET line). CSV has no comment line a parser
 * tolerates, so for it the name is where the sample is disclosed; every point
 * format takes the suffix so the convention is one rule.
 */
export function pointExportFileName(base: string, cloud: PointCloud, format: ExportFormat, scope?: PointExportScope): string {
  const sample = scopedSubsetLine(cloud, scope) !== null ? SAMPLE_SUFFIX : '';
  return `${base}${sample}${scope?.note ? scope.suffix ?? CLIP_SUFFIX : ''}.${format}`;
}

/** {@link exportCloud} as UTF-8 bytes, built in chunks. */
export function exportCloudBytes(
  cloud: PointCloud,
  format: ExportFormat,
  resolvedIsGeographic?: boolean,
  digests?: PointExportDigests,
  chunkChars?: number,
  scope?: PointExportScope,
  crs?: XyzCrs,
  handEdited?: boolean,
): Uint8Array {
  switch (format) {
    case 'xyz': return toXyzBytes(cloud, ' ', resolvedIsGeographic, digests, chunkChars, scope, crs, handEdited);
    // A CSV has no comment lines; the source CRS alone decides its decimals.
    case 'csv': return toXyzBytes(cloud, ',', resolvedIsGeographic, digests?.sourceCrs ? { sourceCrs: digests.sourceCrs } as PointExportDigests : undefined, chunkChars, scope, undefined, handEdited);
    case 'ply': return toPlyBytes(cloud, resolvedIsGeographic, digests, chunkChars, scope);
    case 'obj': return toObjBytes(cloud, resolvedIsGeographic, digests, chunkChars, scope);
    default: {
      const exhaustive: never = format;
      throw new Error(`Unknown export format: ${String(exhaustive)}`);
    }
  }
}

/**
 * The `<name>.provenance.txt` sidecar written beside a point CSV: the CRS,
 * source digest and selection lines an XYZ export carries as `#` comments,
 * one fact per line. A CSV's first line must be its header row, so the
 * record travels beside it.
 */
export function pointCsvProvenance(
  cloud: PointCloud,
  digests: PointExportDigests | undefined,
  scope?: PointExportScope,
  crs?: XyzCrs,
  handEdited = false,
): string {
  const strip = (l: string): string => l.replace(/^#\s*/, '');
  const truncated = truncatedSourceLine(cloud, scope);
  const subset = scopedSubsetLine(cloud, scope);
  const classification = cloud.classification?.length === cloud.pointCount;
  const lines = [
    'OpenLiDARViewer point CSV provenance',
    `Software: OpenLiDARViewer ${__APP_VERSION__}`,
    `Source file: ${declaredLine(cloud.name)}`,
    ...(crs ? xyzCrsHeaderLines(crs).slice(1).map(strip) : []),
    ...digestLines(digests),
    ...provenanceLines(cloud, digests),
    ...inheritedLines(cloud, scope),
    ...(truncated ? [truncated] : []),
    ...(subset ? [subset] : []),
    ...scopeLines(scope),
    ...(classification && (handEdited || cloud.classMark.edited === true) ? [strip(EDITED_CLASS_NOTE)] : []),
  ];
  return lines.map((l) => asciiFold(singleLine(l))).join('\n') + '\n';
}

/** The CRS of the coordinates for the origin line and the XYZ header, without a code that only names the base of a projection. */
function coordinateCrs(cloud: PointCloud, given: (CrsOriginInput & Partial<ResolvedCrs>) | null | undefined) {
  // A bare CRS origin (no resolved kind) states its code and name only.
  if (!given || !('kind' in given)) return { origin: given, header: given?.epsg != null ? { epsg: given.epsg } : xyzCrsOf(null) };
  const origin = withoutBaseCode(given as ResolvedCrs, () => cloudFitsDegrees(cloud));
  return { origin, header: xyzCrsOf(origin) };
}

/**
 * The Export panel's point-cloud file, as bytes: resolves the source-file
 * digest (hashed off the main thread) and the CRS origin for the provenance
 * header, then serialises. Safe for clouds past the string limit. `geo.source` names the cloud the
 * points were taken from, so a clipped `cloud` is hashed as its source file.
 * An XYZ opens with the CRS header `loadXyz` reads back (`none recorded`
 * when `geo.crs` is null or names no CRS). `handEdited` records hand class
 * edits made in the app, for the XYZ and CSV class origin. A function is asked
 * in the task that writes the codes, since an edit can come in while the file is hashed.
 */
export async function exportCloudBytesWithDigests(
  cloud: PointCloud,
  format: ExportFormat,
  resolvedIsGeographic: boolean,
  geo: { readonly source?: ExportSourceRef; readonly crs?: (CrsOriginInput & Partial<ResolvedCrs>) | null },
  scope?: PointExportScope,
  handEdited?: boolean | (() => boolean),
): Promise<Uint8Array> {
  const { origin, header } = coordinateCrs(cloud, geo.crs);
  const digests = await pointExportDigests({ ...geo, crs: origin });
  return exportCloudBytes(cloud, format, resolvedIsGeographic, digests, undefined, scope, header, typeof handEdited === 'function' ? handEdited() : handEdited);
}

/** {@link pointCsvProvenance} with the source digest and CRS origin resolved as {@link exportCloudBytesWithDigests} does. */
export async function pointCsvProvenanceWithDigests(
  cloud: PointCloud,
  geo: { readonly source?: ExportSourceRef; readonly crs?: (CrsOriginInput & Partial<ResolvedCrs>) | null },
  scope?: PointExportScope,
  handEdited?: boolean | (() => boolean),
): Promise<string> {
  const { origin, header } = coordinateCrs(cloud, geo.crs);
  const digests = await pointExportDigests({ ...geo, crs: origin });
  return pointCsvProvenance(cloud, digests, scope, header, typeof handEdited === 'function' ? handEdited() : handEdited);
}
