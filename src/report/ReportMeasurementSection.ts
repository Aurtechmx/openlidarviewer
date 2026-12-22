/**
 * ReportMeasurementSection.ts
 *
 * Builds the measurement row list the measurements section renders. Maps
 * a runtime `Measurement` (kind + vertex polyline) into a
 * `ReportMeasurementRow` with the numeric value pre-formatted and the
 * appropriate unit attached.
 *
 * Math is kept INLINE here (not borrowed from `render/measure/geometry`)
 * so the report module stays pure-data and the measurement-tool refactor
 * surface area doesn't bleed into the report engine. The numbers track
 * the live overlay's "headline" formula — the report exists to document
 * the inspection, not to second-guess the measurement tool.
 *
 * Pure — no DOM, no three.js. The runtime types are imported as types
 * only so this module stays tree-shakeable.
 */

import { FT_PER_M, UNIT_FACTORS } from '../units/units';
import type { Measurement, UnitSystem, Vec3 } from '../render/measure/types';
import type { ReportMeasurementRow, ReportProfileDeliverableExtras } from './types';
import {
  stationsAlongLine,
  slopeGradesPerSegment,
  summariseSlopes,
  // The length the sampler and the live station dots walk, so the report's
  // station interval comes from the same horizontal span the headline
  // (measurementMetrics) prints.
  profileHorizontalLength,
  // The sample-coverage rule the profile sheet and slope line use.
  profileSampleCovered,
  // The profile sheet's endpoint gradient, printed here as the net grade.
  computeCivilProfileStats,
} from '../render/measure/profileStations';
// Area formatting is single-sourced from the live measurement formatter so a
// polygon reads the same units in the PDF report as on the overlay — the same
// surface that produced it. Length and volume keep this module's own
// cm/ha-free report conventions; only area was drifting (acre vs sq ft).
import { formatArea, formatGrade, formatLengthInBandOf, formatLengthsInSharedUnit, formatVolumeNumber, displayDecimals, volumeCaveatClauses, volumeFiguresWithheld, volumeWithheldClause, PROFILE_PICKED_POINTS, isUsSurveyFoot, type FootKind } from '../render/measure/format';
// The headline VALUES come from the one shared metrics function every other
// surface (live panel, CSV, GeoJSON, KML, integrity) uses, so the PDF can never
// diverge again — it was its own second engine that assumed X/Y horizontal +
// Z vertical and took only a horizontal factor, so a Y-up scan or a compound
// CRS printed wrong (pass-6 M6). measurementMetrics returns metres already, in
// the scene's real up-axis and per-axis units; this module only formats them.
import {
  areaWithheldNote,
  boxVolumeWithheldNote,
  footprintWithheldNote,
  measurementMetrics,
  withCheckedVolumes,
  reducedSampleCaveat,
  supportVerdict,
  refusalNote,
  unresolvedNote,
  HEADLINE_METRIC_KEY,
  unresolvedMetricKeys,
  unresolvedReason,
  type AxisSteps,
} from '../export/measurementExport';

// ─────────────────────────────────────────────────────────────────────────────
// Inline math
// ─────────────────────────────────────────────────────────────────────────────

// No inline geometry remains. Every measurement HEADLINE and the profile
// deliverable DETAIL block now go through the shared measurementMetrics (M6),
// so the polygon / slope / angle / 3D-chord engines this module used to carry
// were deleted — the report never second-guesses the measurement tool.

// ─────────────────────────────────────────────────────────────────────────────
// Formatters
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The label an UNVERIFIED scale may carry. The measurement engine runs on an
 * inert factor of 1 when the frame states no linear unit, so the number is the
 * raw source coordinate difference — real, but not metres, and not convertible
 * to feet either. Naming the unit it actually is beats naming one it might not
 * be. Matches the wording the CSV / GeoJSON exports already ship.
 */
const SOURCE_UNIT = 'source units';

function formatLinear(metres: number, system: UnitSystem, verified = true, foot: FootKind = 'intl'): string {
  // A non-finite length is not a length. Without this the cm branch below
  // printed "NaN cm" and the km branch "Infinity km" into the PDF, while
  // `formatVolume` two functions down already returned an em dash for the same
  // input.
  if (!Number.isFinite(metres)) return '—';
  // No confirmed scale: report the source figure, convert nothing, claim nothing.
  if (!verified) return `${metres.toFixed(displayDecimals(metres, 2, 4))} ${SOURCE_UNIT}`;
  // Adaptive precision through the shared measure policy, so a report length
  // carries the same significant figures the panel and CSV do — a sub-centimetre
  // separation no longer rounds to `0.00`.
  if (system === 'imperial') {
    const ft = metres * (foot === 'us' ? 1 / UNIT_FACTORS.M_PER_US_FT : FT_PER_M);
    if (ft >= 5280 && foot !== 'us') {
      const mi = ft / 5280;
      return `${mi.toFixed(displayDecimals(mi, 3, 4))} mi`;
    }
    return `${ft.toFixed(displayDecimals(ft, 2, 4))} ${foot === 'us' ? 'US ft' : 'ft'}`;
  }
  if (metres >= 1000) {
    const km = metres / 1000;
    return `${km.toFixed(displayDecimals(km, 3, 4))} km`;
  }
  if (metres >= 1) return `${metres.toFixed(displayDecimals(metres, 2, 4))} m`;
  const cm = metres * 100;
  return `${cm.toFixed(displayDecimals(cm, 1, 4))} cm`;
}

/**
 * A profile's height change as its headline states it: signed, in the unit
 * and at the decimals of the 3D length beside it. A change that rounds to zero
 * carries no sign.
 */
function signedDrop(vertical: number | undefined, length: number | undefined, system: UnitSystem, verified: boolean, foot: FootKind = 'intl'): string {
  if (vertical == null || !Number.isFinite(vertical)) return '—';
  const magnitude = Math.abs(vertical);
  const text = verified && length != null && Number.isFinite(length)
    ? formatLengthsInSharedUnit([length, magnitude], system, foot)[1]!
    : formatLinear(magnitude, system, verified, foot);
  if (!/[1-9]/.test(text.split(' ')[0]!)) return text;
  return `${vertical < 0 ? '−' : '+'}${text}`;
}

/**
 * Format a volume in cubic metres against the active unit system.
 * v0.3.10 deliverable-completion patch — the prior switch fell
 * through for `box` and `volume` kinds, leaving PDF reports with
 * "—" where the headline number should have lived. See
 * `computeValue` below for the call sites.
 */
function formatVolume(cubicMetres: number, system: UnitSystem, verified = true, foot: FootKind = 'intl'): string {
  if (!Number.isFinite(cubicMetres)) return '—';
  // 5 significant figures, as on screen: two fixed decimals on a 500,000 m³
  // preview claimed a precision the sample does not have.
  if (!verified) return `${formatVolumeNumber(cubicMetres)} ${SOURCE_UNIT}³`;
  if (system === 'imperial') {
    // Exact: one yard is 0.9144 m, so a cubic metre is 1 / 0.9144³ yd³.
    const cuYd = (cubicMetres * (foot === 'us' ? 1 / UNIT_FACTORS.M_PER_US_FT : FT_PER_M) ** 3) / 27;
    return `${formatVolumeNumber(cuYd)} ${foot === 'us' ? 'US yd³' : 'yd³'}`;
  }
  return `${formatVolumeNumber(cubicMetres)} m³`;
}

/**
 * `formatArea` is shared with the live overlay, so the honesty gate wraps it
 * here rather than changing a function other surfaces depend on.
 */
function formatAreaHonest(m2: number, system: UnitSystem, verified: boolean, foot: FootKind = 'intl'): string {
  if (!verified) {
    return Number.isFinite(m2)
      ? `${m2.toFixed(displayDecimals(m2, 2, 4))} ${SOURCE_UNIT}²`
      : '—';
  }
  return formatArea(m2, system, foot);
}

// ─────────────────────────────────────────────────────────────────────────────
// Public entry
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute one measurement's headline value, formatted with the right unit.
 *
 * `f` is the render-units → metres factor (the scan CRS's
 * `linearUnitToMetres`, the SAME seam the live MeasureController applies at
 * its display boundary). Measurement points are stored in RENDER units, so a
 * foot-based scan must be scaled exactly once before formatting — lengths ×f,
 * areas ×f², volumes ×f³. Angles and slope grades are ratios and need no
 * scaling. Default 1 (metre / local scans are unaffected).
 */
function computeValue(
  m: Measurement,
  system: UnitSystem,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number,
  /** False when the frame states no linear unit; nothing may be called metres. */
  verified: boolean,
  steps: AxisSteps | null = null,
): string {
  // One shared, up-axis- and compound-CRS-correct computation for every kind;
  // this function only formats the metre values it returns (M6). It is the
  // fallback for a caller with no live Measure tool: its own formatting can
  // differ from the panel's (decimals, dm³, the bearing), so the live export
  // passes the panel's row text instead (see `panelValues`).
  const mm = measurementMetrics(m, up, unitToMetres, verticalToMetres, 6, steps);
  // US survey feet when both axes are in them, as the panel reads.
  const foot: FootKind = isUsSurveyFoot(unitToMetres) && isUsSurveyFoot(verticalToMetres) ? 'us' : 'intl';
  switch (m.kind) {
    case 'distance':
    case 'polyline':
      return mm.length_m != null ? formatLinear(mm.length_m, system, verified, foot) : '—';
    case 'profile':
      // In the foot of the heights, as the profile's chart and station table read.
      return mm.length_m != null ? formatLinear(mm.length_m, system, verified, isUsSurveyFoot(verticalToMetres) ? 'us' : 'intl') : '—';
    case 'area':
      if (mm.area_m2 != null) return formatAreaHonest(mm.area_m2, system, verified, foot);
      return areaWithheldNote(m, up, unitToMetres, verticalToMetres) ?? '—';
    case 'height':
      return mm.vertical_m != null ? formatLinear(Math.abs(mm.vertical_m), system, verified, isUsSurveyFoot(verticalToMetres) ? 'us' : 'intl') : '—';
    case 'angle':
      return mm.angle_deg != null ? `${mm.angle_deg.toFixed(1)}°` : '—';
    case 'slope':
      // Three outcomes: a finite grade, a genuinely vertical pair (grade omitted
      // but the geometry ran, so `rise_m` is present), or a degenerate/incomplete
      // measurement (nothing computed) which must read "—", not "vertical".
      if (mm.grade_pct != null) return formatGrade(mm.grade_pct);
      return mm.rise_m != null ? 'vertical' : '—';
    case 'box':
      if (mm.volume_m3 != null) return formatVolume(mm.volume_m3, system, verified, foot);
      return boxVolumeWithheldNote(m, up) ?? '—';
    case 'volume': {
      // The caveat clauses come from the builder the panel also uses
      // (volumeCaveats); the figures are formatted here.
      // A footprint that is no simple plan ring has no area, and its cut/fill
      // figures are withheld beside the reason.
      const footprint = mm.area_m2 == null ? footprintWithheldNote(m, up, unitToMetres, verticalToMetres) : undefined;
      if (mm.area_m2 == null && !footprint) return '—';
      const area = mm.area_m2 != null ? formatAreaHonest(mm.area_m2, system, verified, foot) : footprint!;
      const v = m.volume;
      if (!v) return footprint ? `${area} · cut/fill —` : `${area} footprint · cut/fill —`;
      if (volumeFiguresWithheld(v) || mm.cut_m3 == null) {
        return `${area} · ${volumeWithheldClause(v)}`;
      }
      const fill = formatVolume(Math.max(0, mm.fill_m3 ?? 0), system, verified, foot);
      const cut = formatVolume(Math.max(0, mm.cut_m3 ?? 0), system, verified, foot);
      const net = formatVolume(Math.abs(mm.net_m3 ?? 0), system, verified, foot);
      const netSign = (mm.net_m3 ?? 0) < 0 ? 'cut' : 'fill';
      const caveats = volumeCaveatClauses(v).map((c) => ` · ${c}`).join('');
      return `${area} · +${fill} fill · −${cut} cut · net ${net} ${netSign}${caveats}`;
    }
    // Unreachable by type: the arms above cover the union. Kept as the
    // runtime fallback for a kind arriving from outside the type system, and
    // inside the switch so the compiler can still prove the arms complete.
    default:
      return '—';
  }
}

/**
 * v0.3.10 Profile-as-Deliverable — compute the deliverable extras for
 * a profile measurement. Returns `undefined` when the measurement
 * lacks the data to compute stations + slopes (e.g., a profile loaded
 * from a pre-chart session file, or a degenerate horizontal section).
 * The PDF renderer falls back to the headline-only row in that case.
 */
function buildProfileExtras(
  m: Measurement,
  system: UnitSystem,
  f: number,
  // The scene's real up-axis and vertical unit factor — the SAME pair the
  // headline (computeValue → measurementMetrics) uses. Without them this block
  // was a third geometry engine that read Δh off Z and scaled the vertical by
  // the horizontal factor, so a Y-up scan or a compound CRS produced a detail
  // line that contradicted its own headline and the live tool (M6 completion).
  up: Vec3,
  vf: number,
  /** False when the frame states no linear unit; see `computeValue`. */
  verified: boolean,
  /** The step the profile's positions are held at; figures it cannot give are withheld. */
  steps: AxisSteps | null = null,
): ReportProfileDeliverableExtras | undefined {
  if (m.kind !== 'profile' || m.points.length < 2) return undefined;
  const a = m.points[0];
  const b = m.points[1];
  // Horizontal length determines the station interval. Mirror the
  // chart's `autoStationInterval` logic — civil convention prefers
  // multiples of 1/2/5/10/20/25/50/100/200/500 metres. The ladder is in
  // METRES, so pick the interval against the metre-converted length and
  // convert it back into render units for the geometric station walk — the
  // chainages then scale ×f once at the formatting boundary like every
  // other length here. The length itself is the up-axis-correct horizontal
  // span, matching `mm.horizontal_m` below and the sampler's x-axis.
  const horizontalLen = profileHorizontalLength(a, b, up);
  if (!Number.isFinite(horizontalLen) || horizontalLen <= 0) return undefined;
  const interval = autoStationIntervalForReport(horizontalLen * f) / f;
  const stations = stationsAlongLine({ a, b, up, intervalM: interval });
  if (stations.length === 0) return undefined;
  // Slope grades: use profile samples if the measurement carries them.
  const samples = m.profileChart && m.profileChart.length >= 2 ? m.profileChart : undefined;
  // Samples and station heights are native: chainage in the horizontal unit,
  // height in the vertical one. A grade is rise over run, so on a compound CRS
  // the heights are rescaled by vf / f first; the ratio then matches the metric
  // grade the summary line prints. A single-unit CRS (vf === f) is unchanged.
  const hv = vf / f;
  const gradeSamples = hv === 1 ? samples : samples?.map((s) => ({ ...s, height: s.height * hv }));
  const grades = slopeGradesPerSegment({
    stations: hv === 1 ? stations : stations.map((s) => ({ ...s, height: (s.height ?? s.position[2]) * hv })),
    samples: gradeSamples,
  });
  const summary = summariseSlopes(grades);
  // The net grade is the profile sheet's endpoint gradient: first covered
  // sample to last, over the run between them. The per-segment sum leaves out
  // the rise and run beside a gap. With no samples it is the line's own grade.
  const ends = gradeSamples ? computeCivilProfileStats(gradeSamples) : null;
  const netPercent = ends ? (ends.meanGrade ?? Number.NaN) * 100 : summary.avgGradePercent;
  const netGaps = ends?.meanGradeGaps ?? 0;

  // The summary line's Horizontal / 3D / Δh / grade come from the ONE shared
  // engine the headline already flows through — same up-axis, same per-axis unit
  // factors — so the detail line agrees with its headline and the live tool to
  // the digit. `mm.length_m` here is exactly what `computeValue` formats as the
  // headline, and `Δh` scales by the vertical factor (compound CRS), not `f`.
  const mm = measurementMetrics(m, up, f, vf, 6, steps);
  // The sampled heights are held at the same vertical step as the endpoints, so
  // when the profile's vertical change is withheld its slopes and chart are too.
  const verticalWithheld = steps !== null && unresolvedMetricKeys(m, up, f, vf, steps).includes('vertical_m');
  const foot: FootKind = isUsSurveyFoot(vf) ? 'us' : 'intl';
  const fmtM = (v: number | undefined): string =>
    v != null ? formatLinear(v, system, verified, foot) : '—';
  // These are read between the picked points, and the line says so: the
  // slopes line below reads the sampled surface, so the two grades can differ.
  const summaryLine =
    `Horizontal ${fmtM(mm.horizontal_m)} · ` +
    `3D ${fmtM(mm.length_m)} · ` +
    `Δh ${signedDrop(mm.vertical_m, mm.length_m, system, verified, foot)} · ` +
    `${mm.grade_pct != null ? formatGrade(mm.grade_pct).replace(/^-/, '−') : '—'} grade · ` +
    PROFILE_PICKED_POINTS.toLowerCase();

  // One unit for the whole list, set by the last station, so station 0 does
  // not read in centimetres beside metres (the panel's banded formatter).
  const lastChainage = stations[stations.length - 1].chainage * f;
  const stationsLine = stations
    .map((s) => (verified ? formatLengthInBandOf(s.chainage * f, lastChainage, system, foot) : formatLinear(s.chainage * f, system, verified, foot)))
    .join(' · ');

  // The net grade covers only the part of the line between the first and last
  // covered stations, so a line whose ends have no ground states that part.
  const covered = ends?.stations.filter((s) => s.elevation !== null) ?? [];
  const lineEnd = ends?.stations.at(-1)?.chainage ?? 0;
  const chainageText = (v: number): string =>
    verified ? formatLengthInBandOf(v * f, lineEnd * f, system, foot) : formatLinear(v * f, system, verified, foot);
  const netRange = covered.length > 1 && (covered[0]!.chainage !== ends!.stations[0]!.chainage || covered.at(-1)!.chainage !== lineEnd)
    ? `, ${chainageText(covered[0]!.chainage)} to ${chainageText(covered.at(-1)!.chainage)} of ${chainageText(lineEnd)}`
    : '';

  const signPrefix = (v: number): string => (v >= 0 ? '+' : '');
  const netClause =
    `Net ${signPrefix(netPercent)}${netPercent.toFixed(2)}% (total rise ÷ total run${netRange}` +
    `${netGaps > 0 ? `, spans ${netGaps} missing of ${ends!.sampleCount} sampled stations` : ''})`;
  let slopeLine: string;
  if (verticalWithheld && steps) {
    slopeLine = `Slope summary withheld: ${unresolvedReason(steps, up, f, vf)}`;
  } else if (Number.isFinite(summary.maxGradePercent)) {
    slopeLine =
      `Max ${signPrefix(summary.maxGradePercent)}${summary.maxGradePercent.toFixed(2)}%, ` +
      `Min ${signPrefix(summary.minGradePercent)}${summary.minGradePercent.toFixed(2)}%, ` +
      netClause;
  } else if (Number.isFinite(netPercent)) {
    // Gaps spread along the line can leave no segment with a height at both
    // ends. The net grade needs only the first and last covered samples.
    slopeLine = `Max and min unavailable: no two neighbouring listed stations both have a sampled height. ${netClause}`;
  } else {
    const reason = samples
      ? 'fewer than two sampled stations have a height.'
      : 'no point-cloud samples attached to this profile.';
    slopeLine = `Slope summary unavailable: ${reason}`;
  }

  // The renderer self-normalises, so the absolute units are immaterial to the
  // drawn shape. Every sample with a finite distance is kept, in order, and an
  // uncovered one (no finite height, or a corridor count of 0) goes through as
  // a NaN height: the renderer breaks the line there, the same gap rule the
  // dedicated profile sheet applies. Dropping it instead would let the line
  // join the samples on either side straight across the gap.
  const chart = samples
    ? samples
        .filter((s) => Number.isFinite(s.distance))
        .map((s) => ({ distance: s.distance, height: profileSampleCovered(s) ? s.height : Number.NaN }))
    : undefined;

  return {
    summary: summaryLine,
    stations: stationsLine,
    stationInterval: `Station interval ${formatLinear(interval * f, system, verified, foot)} (${stations.length} stations)`,
    slopeSummary: slopeLine,
    coverageCaveat: m.profileChartResidentOnly
      ? 'Resident-node analysis only: profile may refine as streaming loads.'
      : undefined,
    chart: !verticalWithheld && chart && chart.filter((s) => Number.isFinite(s.height)).length >= 2 ? chart : undefined,
  };
}

/**
 * Pick the largest "nice" station interval that produces no more than
 * ~10 stations across the given chainage. Same ladder as the live
 * `autoStationInterval` in `MeasurePanel.ts` — kept here to avoid a
 * back-dependency on the panel module from the pure-data report
 * pipeline. v0.3.10 Profile-as-Deliverable stream.
 */
function autoStationIntervalForReport(totalChainageM: number): number {
  if (!Number.isFinite(totalChainageM) || totalChainageM <= 0) return 1;
  const ladder = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000];
  for (const v of ladder) {
    if (totalChainageM / v <= 10) return v;
  }
  let v = 10_000;
  while (totalChainageM / v > 10) v *= 2;
  return v;
}

/**
 * Build the report-row list from a measurement collection.
 *
 * `unitToMetres` is the scan CRS's render-units → metres factor (the SAME
 * `linearUnitToMetres` seam the live MeasureController applies at its display
 * boundary). Measurement records carry RENDER-unit coordinates, so a
 * foot-based scan must be converted exactly once here — lengths ×f, areas
 * ×f², volumes ×f³ — or the PDF disagrees with every on-screen readout by
 * 3.28× (the v0.4.5 measure-unit fix). Defaults to 1, so metric / local
 * scans and legacy callers are byte-identical. Non-finite / non-positive
 * factors fall back to 1 — an honest no-op, never a fabricated scale.
 */
export function buildMeasurementRows(
  measurements: readonly Measurement[],
  unitSystem: UnitSystem,
  unitToMetres = 1,
  // The scene's real up-axis and vertical unit factor, so the PDF matches the
  // live tool on a Y-up scan and a compound CRS (M6). Default to Z-up /
  // single-unit so existing callers are unchanged.
  worldUp: Vec3 = [0, 0, 1],
  verticalToMetres = unitToMetres,
  /**
   * Whether the scan's linear scale is CONFIRMED. When the frame states no
   * unit, the engine runs on an inert factor of 1, so the values below are
   * source-coordinate figures. They were still printed as "m" / "m²" / "m³",
   * in the same PDF whose dataset summary reads "Units: Unconfirmed — extents
   * in source units". Defaults true so every georeferenced caller is unchanged.
   */
  unitsVerified = true,
  /**
   * True when the scan's frame is geographic (degrees). The live Measure tool
   * refuses every kind but a pure-vertical height there, because degree X/Y
   * mixed with a linear Z is wrong as a grade, an angle or a length. The row
   * then says so in place of the number, and a profile carries no detail
   * block. Defaults false, so every projected report is unchanged.
   */
  geographicCrs = false,
  /**
   * True when the frame has no valid local vertical (geocentric, or a
   * depth-positive-down reference): a height, grade, profile or volume then
   * reads "not available" too. `SpatialContext.verticalMetricRefused`.
   */
  verticalRefused = false,
  /**
   * True when the source declares a vertical unit that cannot be read: every
   * figure that reads Z reads "not available" with the reason.
   */
  verticalScaleInvalid = false,
  /**
   * The step each measurement's positions are held at on its own layer(s). A
   * headline below it reads as not resolved, with the reason, in place of a
   * number; absent: nothing is withheld on that basis.
   */
  positionSteps?: (m: Measurement) => AxisSteps | null,
  /**
   * The Measurements panel's own row text, by measurement id. When given, a
   * row prints exactly what the panel shows, refusals included; a measurement
   * missing from it is formatted here.
   */
  panelValues?: ReadonlyMap<string, string>,
): readonly ReportMeasurementRow[] {
  const f = Number.isFinite(unitToMetres) && unitToMetres > 0 ? unitToMetres : 1;
  const vf = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : f;
  return withCheckedVolumes(measurements, worldUp, f, vf).map((m) => {
    const steps = positionSteps?.(m) ?? null;
    const unresolved = unresolvedNote(m, worldUp, f, vf, steps, unitsVerified);
    const headlineUnresolved =
      unresolved !== undefined && unresolvedMetricKeys(m, worldUp, f, vf, steps).includes(HEADLINE_METRIC_KEY[m.kind]);
    const note = refusalNote(m, geographicCrs, verticalRefused, verticalScaleInvalid) ?? (headlineUnresolved ? unresolved! : null);
    const refused = note !== null;
    const support = supportVerdict(m);
    return {
      name: m.name,
      kind: m.kind,
      value: panelValues?.get(m.id)
        ?? (note !== null ? note : computeValue(m, unitSystem, worldUp, f, vf, unitsVerified, steps)),
      pointCount: m.points.length,
      ...(m.kind === 'volume' && !refused && reducedSampleCaveat(m.volume?.withheld)
        ? { note: reducedSampleCaveat(m.volume?.withheld) as string }
        : !refused && unresolved
          ? { note: unresolved }
          : {}),
      ...(support ? { support } : {}),
      profileExtras: m.kind === 'profile' && !refused
        ? buildProfileExtras(m, unitSystem, f, worldUp, vf, unitsVerified, steps)
        : undefined,
    };
  });
}
