/**
 * measurementReport.ts
 *
 * Turns the placed measurements into an integrity report manifest
 * — the "Integrity report (JSON)" product, a sibling of the GeoJSON / CSV export.
 *
 * Each measurement becomes a {@link ReportFinding} carrying its primary metric
 * in metres / m² / m³, and the whole document is stamped with dataset
 * provenance, the classification edit epoch, and a content digest (so a recipient
 * can detect a figure changed without recomputing the digest — a casual-edit
 * guard, not a cryptographic signature). Lengths are reported in metres via the
 * same `unitToMetres` factor the other exports use.
 *
 * Pure and unit-testable; the call site supplies the live measurements,
 * up-axis, unit factor, and provenance.
 */

import type { ExportDigests } from '../science/exportDigestRecord';
import { formatGroupedInt } from '../science/withheldCounts';
import type { Measurement, Vec3 } from '../render/measure/types';
import { volumeMethodHasShares, areaWithheldNote, boxVolumeWithheldNote, equalAreaBaseClause, footprintWithheldNote, formatVolumeNumber, measurementMetrics, withCheckedVolumes, refusalNote, roundMeasured, reducedSampleCaveat, sharePercent, interpolatedSharePercent, outsideSharePercent, supportVerdict, unresolvedMetricKeys, unresolvedNote, type AxisSteps } from './measurementExport';
import {
  buildReportManifest,
  canonicalize,
  type ReportFinding,
  type ReportManifest,
} from '../render/measure/reportManifest';
import type { HashFn } from '../render/measure/auditLog';
import { SigningError, signReportManifest, type SignOptions } from './reportSignature';
import { indexedDbBackend, loadSigningKey, type SigningKeyBackend } from './reportSigningKeyStore';
import { exportGate } from '../validation/evidenceRegistry';
import { methodRef } from '../science/methodRegistry';
import {
  evidenceNote,
  evidenceStatus,
  geographicRefusalCaveat,
  unverifiedUnitsCaveat,
  verticalRefusalCaveat,
  verticalScaleRefusalCaveat,
  type EvidenceStatus,
} from '../validation/exportEvidenceNote';
import type { ClaimId } from '../validation/evidenceRegistry';

/**
 * The claim the integrity report stands on (§19). REPORT-DIGEST is the content
 * digest itself (a self-consistency check, not a signature), which is E1 (unit-verified) and required E1 — so the
 * gate reports it VALIDATED. The exporter still routes through the gate rather
 * than asserting that: if the register ever lowers the digest below its bar, or
 * disables it, this exporter's verdict flips automatically.
 */
export const INTEGRITY_REPORT_CLAIM: ClaimId = 'REPORT-DIGEST';

export interface ReportProvenance {
  readonly datasetId: string;
  readonly crsName?: string;
  readonly pointCount?: number;
  /** ISO timestamp, supplied by the caller (keeps the build deterministic). */
  readonly generatedAt: string;
  readonly classificationEpoch?: number;
  /** Producing app version (e.g. "0.5.2"); lets a reader spot a stale report. */
  readonly software?: string;
  /** Statements qualifying every figure; see {@link reportNotes}. */
  readonly notes?: readonly string[];
  /** Source-file digest and CRS origin (`exportDigestRecord.ts`). */
  readonly digests?: ExportDigests;
}

/** Match the 3-dp rounding `measurementMetrics` applies to every other value. */
function roundTo3(v: number): number {
  return Number.isFinite(v) ? (roundMeasured(v) ?? v) : v;
}

/** The version of the volume grid the two statements below were measured for. */
const GRID_METHOD_ID = 'olv.volume.stockpile-area-grid';
const GRID_MEASURED = `${GRID_METHOD_ID}@6`;
/** What the volume grid does not resolve, and how its band held on held-out scenes with a known base. */
const GRID_LIMITS =
  'Known limits: a step inside one grid cell can shift the volume by up to ' +
  'one cell width times the step height along its length; clustered, sparse ' +
  'coverage reaches PREVIEW at best.';
const GRID_BAND_EVIDENCE =
  'Measured on held-out synthetic surfaces with a known base ' +
  `(${GRID_MEASURED}): the ± band covered the true volume in ` +
  '1,203 of 1,800 trials (66.8%; nominal 68.3%). With a fitted base the band is a diagnostic.';

/**
 * The accuracy caveats of a grid volume. The limits and the band coverage
 * belong to the version they were measured for, so a record of any other
 * version, such as one saved in an earlier session, names its method and
 * carries neither.
 */
function gridEvidenceCaveats(method: string | undefined): string[] {
  if (method === GRID_MEASURED) return [GRID_LIMITS, GRID_BAND_EVIDENCE];
  if (!method) return ['The record does not name the method that computed it, so no limits or band coverage are stated for it.'];
  const [id, version = ''] = method.split('@');
  const earlier = id === GRID_METHOD_ID && /^[1-9]\d*$/.test(version) && Number(version) < methodRef(GRID_METHOD_ID).version;
  return [earlier
    ? `Method: ${method}. An earlier version of the method computed this record, so the limits and band coverage measured for ${GRID_MEASURED} are not stated for it.`
    : `Method: ${method}. The limits and band coverage measured for ${GRID_MEASURED} are not stated for it.`];
}

/** The input counts a lasso result carries, as one caveat, or null. */
function withheldCaveat(w: NonNullable<Measurement['volume']>['withheld']): string | null {
  if (!w) return null;
  if (w.excluded === 'unknown') {
    return `${formatGroupedInt(w.analysed)} of ${formatGroupedInt(w.source)} selected points analysed; Withheld flags unavailable, so any Withheld points were not excluded.`;
  }
  return `${formatGroupedInt(w.analysed)} of ${formatGroupedInt(w.source)} selected points analysed; ${formatGroupedInt(w.excluded)} Withheld excluded.`;
}

/** The headline metric + unit for each measurement kind. */
const PRIMARY: Record<string, { readonly key: string; readonly unit: string }> = {
  distance: { key: 'length_m', unit: 'm' },
  polyline: { key: 'length_m', unit: 'm' },
  height: { key: 'vertical_m', unit: 'm' },
  angle: { key: 'angle_deg', unit: '°' },
  slope: { key: 'grade_pct', unit: '%' },
  profile: { key: 'length_m', unit: 'm' },
  area: { key: 'area_m2', unit: 'm²' },
  box: { key: 'volume_m3', unit: 'm³' },
  volume: { key: 'fill_m3', unit: 'm³' },
};

/** How the frame qualifies the findings; see {@link measurementsToFindings}. */
export interface FindingsFrame {
  /**
   * True when the scan's frame is geographic (degrees). Every kind the live
   * Measure tool refuses there becomes a finding with a null value, an empty
   * unit and the reason as its caveat.
   */
  readonly geographic?: boolean;
  /**
   * True when the frame has no valid local vertical (geocentric, depth-down):
   * heights, grades, profiles and volumes become null findings with the reason.
   */
  readonly verticalRefused?: boolean;
  /**
   * True when the source declares a vertical unit that cannot be read: every
   * figure that reads Z becomes a null finding with the reason.
   */
  readonly verticalScaleInvalid?: boolean;
  /**
   * False when the linear scale is not confirmed: the unit then names source
   * units rather than metres. Defaults true.
   */
  readonly unitsVerified?: boolean;
  /**
   * The step a measurement's positions are held at on its own layer(s). A
   * figure below it is withheld with the reason; absent: none is.
   */
  readonly positionSteps?: (m: Measurement) => AxisSteps | null;
  /** Why the scans a volume or a profile was drawn on gave it no cut and fill or no chart; a caveat of its finding. */
  readonly unreadOf?: (m: Measurement) => string | undefined;
}

/** A metre unit label, renamed to source units when the scale is unconfirmed. */
function unitLabel(unit: string, unitsVerified: boolean): string {
  if (unitsVerified) return unit;
  if (unit === 'm') return 'source units';
  if (unit === 'm²') return 'source units²';
  if (unit === 'm³') return 'source units³';
  return unit;
}

/** A saved footprint share as a percentage with its phrase, or `missing` when the record has none. */
const shareText = (x: number | undefined, phrase: string, missing: string, percent: (f: number) => string = sharePercent): string =>
  (x === undefined ? missing : `${percent(x)} ${phrase}`);

/** One report finding per measurement, using its primary metric. */
export function measurementsToFindings(
  measurements: readonly Measurement[],
  up: Vec3,
  unitToMetres: number,
  /**
   * VERTICAL render-units → metres. Defaults to `unitToMetres`, so a
   * single-unit CRS is unchanged; it differs only for a compound CRS (metre
   * eastings over foot heights), where one factor cannot describe both axes.
   */
  verticalToMetres: number = unitToMetres,
  frame: FindingsFrame = {},
): ReportFinding[] {
  const verified = frame.unitsVerified ?? true;
  const u = (unit: string): string => unitLabel(unit, verified);
  const findings: ReportFinding[] = [];
  withCheckedVolumes(measurements, up, unitToMetres, verticalToMetres).forEach((m, i) => {
    // The panel's support grade rides as the last caveat, under a figure and
    // under a withheld one alike; an ungraded measurement adds none.
    const support = supportVerdict(m);
    const push = (f: ReportFinding): void => {
      findings.push(support ? { ...f, caveats: [...(f.caveats ?? []), `Support grade: ${support}`] } : f);
    };
    const steps = frame.positionSteps?.(m) ?? null;
    const metrics = measurementMetrics(m, up, unitToMetres, verticalToMetres, 3, steps);
    // A figure the live tool refuses is recorded as an explicit null with the
    // reason, never as a number. Only complete measurements produce a finding.
    const refused = refusalNote(m, frame.geographic, frame.verticalRefused, frame.verticalScaleInvalid);
    if (refused) {
      if (Object.keys(metrics).length === 0) return;
      const label = m.name?.trim() || `${m.kind} ${i + 1}`;
      push({ label, value: null, unit: '', caveats: [refused] });
      return;
    }
    // An Area ring that establishes no area is recorded as an explicit null with
    // the reason; the perimeter is not promoted to its headline.
    const areaNote = areaWithheldNote(m, up, unitToMetres, verticalToMetres) ?? boxVolumeWithheldNote(m, up);
    if (areaNote) {
      const label = m.name?.trim() || `${m.kind} ${i + 1}`;
      push({ label, value: null, unit: '', caveats: [areaNote] });
      return;
    }
    const primary = PRIMARY[m.kind];
    // A headline below the step its positions are held at is an explicit null
    // with the reason. It is never replaced by another figure of the record.
    const unresolved = unresolvedNote(m, up, unitToMetres, verticalToMetres, steps, verified);
    const vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : unitToMetres;
    if (unresolved && primary && unresolvedMetricKeys(m, up, unitToMetres, vv, steps).includes(primary.key)) {
      const label = m.name?.trim() || `${m.kind} ${i + 1}`;
      push({ label, value: null, unit: '', caveats: [unresolved] });
      return;
    }
    let value: number | null = null;
    let unit = '';
    if (primary && Number.isFinite(metrics[primary.key])) {
      value = metrics[primary.key];
      unit = u(primary.unit);
    } else {
      // Fallback: the first metric the geometry could establish.
      const k = Object.keys(metrics).find((key) => Number.isFinite(metrics[key]));
      if (k) {
        value = metrics[k];
        if (k.endsWith('_m2')) {
          unit = u('m²');
        } else if (k.endsWith('_m3')) {
          unit = u('m³');
        } else if (k.endsWith('_deg')) {
          unit = '°';
        } else if (k.endsWith('_pct')) {
          unit = '%';
        } else {
          unit = u('m');
        }
      }
    }
    // An incomplete measurement contributes nothing. A Volume with a record
    // is reported below even with no figure: a footprint with no area still
    // states why its volume is withheld.
    if (value === null && !(m.kind === 'volume' && m.volume)) return;
    const label = m.name?.trim() || `${m.kind} ${i + 1}`;
    // Volume measurements carry the cut/fill split, a confidence tier, and the
    // streaming-resident caveat. The headline value is the NET (fill − cut); the
    // cut and fill components and any coverage caveat ride along so the report
    // shows the whole earthwork, not just the fill, and reads its own honesty.
    if (m.kind === 'volume' && m.volume) {
      const vol = m.volume;
      const L = unitToMetres;
      // Guard the vertical factor exactly as `measurementExport` does; a zero,
      // NaN or negative value would otherwise make this report and the CSV
      // disagree about the same volume — the divergence this file exists to end.
      const Vv =
        Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : L;
      // Cubic factor is linear²·vertical, matching `measurementExport`'s `Vol`.
      // Plain L³ applied the HORIZONTAL unit to the vertical axis, overstating
      // a metre/US-foot compound volume by 3.28×.
      const V = L * L * Vv; // native render units³ → m³
      // A footprint that is no simple plan ring has no area: its stored
      // footprint figure is not quoted, and the reason is stated instead.
      const footprintNote = footprintWithheldNote(m, up, unitToMetres, verticalToMetres);
      const footprint = `${(vol.footprintArea * L * L).toFixed(2)} ${u('m²')}`;
      const over = footprintNote ? '' : ` over the ${footprint} footprint`;
      const caveats: string[] = footprintNote ? [footprintNote] : [];
      // A grid-owned lasso record's estimator is the area-weighted grid;
      // an unswitched record (the polygon tool, or one saved before the grid became its figure) keeps
      // its point-sample cut/fill as the only figure and needs none of this.
      if (vol.gridAuthority !== undefined) {
        caveats.push(
          vol.gridAuthority === 'withheld'
            ? `Area-weighted grid volume withheld (${vol.gridAuthorityReason || 'insufficient observations'}).`
            : `Area-weighted grid integration${over}${vol.gridAuthority === 'preview' ? ` (PREVIEW: ${vol.gridAuthorityReason})` : ''}. Cells with too little support reduce the reported footprint rather than reading as zero.`,
        );
        if (vol.crossCheck && vol.gridAuthority !== 'withheld') {
          caveats.push(
            `Cut-fill cross-check (${vol.crossCheck.method}): cut ${formatVolumeNumber((vol.crossCheck.cut * V))} ${u('m³')} / fill ${formatVolumeNumber((vol.crossCheck.fill * V))} ${u('m³')}.`,
          );
        }
        const density = equalAreaBaseClause(vol);
        if (density) {
          caveats.push(
            `${density[0].toUpperCase()}${density.slice(1)}. That base is ${(Math.abs(vol.equalAreaBaseOffset!) * Vv).toFixed(2)} ${u('m')} ${vol.equalAreaBaseOffset! < 0 ? 'lower' : 'higher'} than the lowest-ground base the volume uses.`,
          );
        }
        caveats.push(...gridEvidenceCaveats(vol.method));
      } else {
        caveats.push(
          `Cut ${formatVolumeNumber(((vol.cut ?? 0) * V))} ${u('m³')} / fill ${formatVolumeNumber(((vol.fill ?? 0) * V))} ${u('m³')}${footprintNote ? '' : ` over ${footprint} footprint`}${vol.method ? ` (${vol.method})` : ''}.`,
          vol.coverageFraction !== undefined || vol.interpolatedFraction !== undefined || vol.excludedFraction !== undefined || volumeMethodHasShares(vol.method)
            ? `Area-weighted grid integration: ${shareText(vol.coverageFraction, 'of the footprint measured from points', 'measured share not recorded')}, ${shareText(vol.interpolatedFraction, 'interpolated from neighbouring cells', 'interpolated share not recorded', interpolatedSharePercent)}, ${shareText(vol.excludedFraction, 'outside the scanned extent and left out', 'share outside the scanned extent not recorded', outsideSharePercent)}. Above 25% interpolated the volume is low-confidence; above 50% it is withheld.`
            : 'Point-sample integration (method before olv.volume.stockpile@3) assumes uniform coverage inside the polygon.', // method-literal-ok: names the version the grid began at
        );
      }
      const wc = withheldCaveat(vol.withheld);
      if (wc) caveats.push(wc);
      const rc = reducedSampleCaveat(vol.withheld);
      if (rc) caveats.push(rc);
      if (m.volumeResidentOnly) {
        caveats.push('Sampled from streaming resident points only: may refine as more nodes load.');
      }
      // Rounded to the same 3 dp every other finding passes through in
      // `measurementMetrics`. The raw product went out as a full float, so a
      // point-sampled volume printed to ~1e-14 m³ beside a distance at 1 mm,
      // implying a resolution its own coverage caveat denies.
      //
      // A withheld grid carries no net of its own and shows no cross-check
      // net either. An unswitched record without a net (never written by
      // the app) still falls back to its cross-check under a label saying so.
      if (vol.net !== undefined) {
        push({ label, value: roundTo3(vol.net * V), unit: u('m³'), confidence: vol.confidence, caveats });
      } else if (vol.crossCheck && vol.gridAuthority !== 'withheld') {
        push({
          label: `${label} (cut-fill cross-check: grid volume withheld)`,
          value: roundTo3(vol.crossCheck.net * V),
          unit: u('m³'),
          confidence: vol.confidence,
          caveats,
        });
      } else {
        // Withheld with nothing to show: an explicit null under the reason.
        push({ label: `${label} (volume withheld)`, value: null, unit: '', confidence: vol.confidence, caveats });
      }
      return;
    }
    const caveats = [unresolved, frame.unreadOf?.(m)].filter((c): c is string => !!c);
    push(caveats.length > 0 ? { label, value, unit, caveats } : { label, value, unit });
  });
  return findings;
}

/** The output of {@link integrityReportFile}: the artifact plus its gate verdict. */
export interface IntegrityReportFile {
  readonly filename: string;
  readonly text: string;
  /** The central gate verdict for the integrity-report product (§19). */
  readonly evidence: string;
  /** Compact claim status ('validated' when the digest meets its bar). */
  readonly evidenceStatus: EvidenceStatus;
  /** True when the product may leave only as an exploratory artifact. */
  readonly exploratory: boolean;
}

/**
 * One-call helper for the export handler: build + sign the report and return the
 * download filename and pretty-printed JSON. Positional args keep the eager call
 * site byte-cheap; the manifest assembly and serialization stay in this lazy
 * chunk. Verification re-canonicalizes, so pretty-printing the file is safe.
 *
 * §19: the export DECISION now routes through the one gate. A product the
 * register marks not-exportable is refused outright (throws); otherwise the
 * artifact is produced and its gate verdict (validated / exploratory) travels
 * back on the result so the caller can watermark / flag it. The verdict is
 * NEVER promoted here — it is whatever the registry says for `claimId`.
 */
export function integrityReportFile(
  measurements: readonly Measurement[],
  up: Vec3,
  unitToMetres: number,
  /** VERTICAL render-units → metres; pass `unitToMetres` for a single-unit CRS. */
  verticalToMetres: number,
  datasetId: string,
  crsName: string | undefined,
  generatedAt: string,
  classificationEpoch: number,
  software?: string,
  /**
   * True when the scan's linear scale is KNOWN. False for a local / unknown-unit
   * cloud, where the findings' `m` / `m²` labels are nominal — the evidence note
   * then carries the units caveat (pass-6 M1). Defaults true (unchanged callers).
   */
  unitsVerified: boolean = true,
  claimId: string = INTEGRITY_REPORT_CLAIM,
  digests?: ExportDigests,
  /**
   * True when the scan's frame is geographic (degrees): every kind but a
   * height is recorded as a null finding, and the notes say why. Defaults
   * false (unchanged callers).
   */
  geographic: boolean = false,
  /** True when the frame has no valid local vertical; see {@link FindingsFrame}. */
  verticalRefused: boolean = false,
  /** True when the vertical unit is declared and cannot be read; see {@link FindingsFrame}. */
  verticalScaleInvalid: boolean = false,
  /** The step each measurement's positions are held at; see {@link FindingsFrame}. */
  positionSteps?: (m: Measurement) => AxisSteps | null,
  /** Why a volume or a profile was not read; see {@link FindingsFrame}. */
  unreadOf?: (m: Measurement) => string | undefined,
): IntegrityReportFile {
  const gate = exportGate(claimId);
  // A product the register disables entirely never leaves — not even as an
  // exploratory artifact. (No current claim is disabled; this is the honest
  // floor so a future `exportAllowed: false` is enforced, not bypassed.)
  if (!gate.allowed && !gate.exploratoryOnly) {
    throw new Error(`Integrity report refused: ${gate.reason}`);
  }
  const manifest = measurementsToReportManifest(measurements, up, unitToMetres, {
    datasetId,
    crsName,
    generatedAt,
    classificationEpoch,
    software,
    notes: reportNotes(unitsVerified, crsName, geographic, verticalRefused, verticalScaleInvalid),
    digests,
  }, verticalToMetres, undefined, { geographic, unitsVerified, verticalRefused, verticalScaleInvalid, positionSteps, unreadOf });
  return {
    filename: `${datasetId}-report.json`,
    text: JSON.stringify(manifest, null, 2),
    evidence: evidenceNote(claimId) + unverifiedUnitsCaveat(unitsVerified) + geographicRefusalCaveat(geographic) + verticalRefusalCaveat(verticalRefused) + verticalScaleRefusalCaveat(verticalScaleInvalid),
    evidenceStatus: evidenceStatus(claimId),
    exploratory: gate.exploratoryOnly,
  };
}

/**
 * Ledger variant of {@link integrityReportFile}: sign a report built from an
 * already-assembled {@link ReportFinding} ledger (the findings panel's curated
 * list) rather than re-deriving findings from live measurements. Same gate, same
 * manifest builder, same digest — only the finding source differs. The reviewer
 * has chosen and pruned these findings, so their bands and caveats travel as-is.
 */
export function findingsReportFile(
  findings: readonly ReportFinding[],
  datasetId: string,
  crsName: string | undefined,
  generatedAt: string,
  classificationEpoch: number,
  software?: string,
  unitsVerified: boolean = true,
  claimId: string = INTEGRITY_REPORT_CLAIM,
  digests?: ExportDigests,
  /** True when the scan's frame is geographic (degrees); adds the note saying so. */
  geographic: boolean = false,
  /** True when the frame has no valid local vertical; adds the note saying so. */
  verticalRefused: boolean = false,
  /** True when the vertical unit is declared and cannot be read; adds the note saying so. */
  verticalScaleInvalid: boolean = false,
): IntegrityReportFile {
  const gate = exportGate(claimId);
  if (!gate.allowed && !gate.exploratoryOnly) {
    throw new Error(`Findings report refused: ${gate.reason}`);
  }
  const manifest = buildReportManifest({
    dataset: { id: datasetId, crs: crsName, ...digestFields(digests) },
    generatedAt,
    software,
    classificationEpoch,
    findings: [...findings],
    notes: reportNotes(unitsVerified, crsName, geographic, verticalRefused, verticalScaleInvalid),
  });
  return {
    filename: `${datasetId}-findings.json`,
    text: JSON.stringify(manifest, null, 2),
    evidence: evidenceNote(claimId) + unverifiedUnitsCaveat(unitsVerified) + geographicRefusalCaveat(geographic) + verticalRefusalCaveat(verticalRefused) + verticalScaleRefusalCaveat(verticalScaleInvalid),
    evidenceStatus: evidenceStatus(claimId),
    exploratory: gate.exploratoryOnly,
  };
}

/**
 * The statements that qualify every figure in a report file.
 *
 * Both report builders computed these into the returned `evidence` string,
 * and the only caller downloads `text` and discards the rest — so an
 * unknown-unit scan's report went out labelling nominal source units as
 * metres with no caveat in the document at all, while the CSV and GeoJSON
 * for the same scan renamed their columns and carried the note. These go
 * INTO the manifest, where the digest covers them.
 */
function reportNotes(unitsVerified: boolean, crsName: string | undefined, geographic = false, verticalRefused = false, verticalScaleInvalid = false): string[] {
  const notes: string[] = [];
  const units = unverifiedUnitsCaveat(unitsVerified).trim();
  if (units) notes.push(units);
  // Empty unless the frame is geographic, so every other report's notes (and
  // digest) are unchanged.
  const geo = geographicRefusalCaveat(geographic).trim();
  if (geo) notes.push(geo);
  const vertical = verticalRefusalCaveat(verticalRefused).trim();
  if (vertical) notes.push(vertical);
  const scale = verticalScaleRefusalCaveat(verticalScaleInvalid).trim();
  if (scale) notes.push(scale);
  // An absent `crs` key is indistinguishable from an older build that did not
  // record one. Saying so is shorter than leaving the reader to guess.
  if (!crsName) {
    notes.push(
      'No coordinate reference system was resolved for this scan, so the ' +
      'coordinates are in the source file\'s own frame.',
    );
  }
  return notes;
}

/** The dataset fields a digest record adds; none when the caller resolved none. */
function digestFields(d: ExportDigests | undefined) {
  return d ? { sourceSha256: d.sourceSha256, sourceSha256Note: d.sourceSha256Note, crsOrigin: d.crsOrigin } : {};
}

/** Build (and sign) a report manifest from the placed measurements. */
export function measurementsToReportManifest(
  measurements: readonly Measurement[],
  up: Vec3,
  unitToMetres: number,
  provenance: ReportProvenance,
  verticalToMetres: number = unitToMetres,
  hashFn?: HashFn,
  frame: FindingsFrame = {},
): ReportManifest {
  return buildReportManifest(
    {
      dataset: {
        id: provenance.datasetId,
        crs: provenance.crsName,
        pointCount: provenance.pointCount,
        ...digestFields(provenance.digests),
      },
      generatedAt: provenance.generatedAt,
      software: provenance.software,
      classificationEpoch: provenance.classificationEpoch,
      notes: provenance.notes,
      findings: measurementsToFindings(measurements, up, unitToMetres, verticalToMetres, frame),
    },
    hashFn,
  );
}

/**
 * Sign an exported report's text with the stored key (used when the user turned
 * signing on). It never creates a key: key creation is an explicit step in the
 * Export panel.
 */
export async function signReportText(
  text: string,
  opts: SignOptions,
  backend: SigningKeyBackend = indexedDbBackend,
): Promise<string> {
  const key = await loadSigningKey(backend);
  if (!key) throw new SigningError('Signing is on, but no signing key exists in this browser. Create one in the Export panel or turn signing off.');
  const manifest = JSON.parse(text) as { digest: string };
  try {
    return JSON.stringify(await signReportManifest(manifest, key, opts, canonicalize), null, 2);
  } catch {
    throw new SigningError('The signature could not be made. Turn signing off to export an unsigned report.');
  }
}

/** Source-file digest and CRS origin for this export's provenance, resolved off the main thread. */
export { resolveExportDigests } from './exportDigests';
