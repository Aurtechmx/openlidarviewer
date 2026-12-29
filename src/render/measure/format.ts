/**
 * format.ts
 *
 * Unit-aware formatting of measurement values for on-screen labels and the
 * Measurements panel. Pure — unit-tested in Node.
 *
 * Length and area readouts carry ADAPTIVE precision (see {@link displayDecimals}):
 * the decimal count follows the value's magnitude so a sub-centimetre baseline
 * keeps real digits (0.0020 m → "0.2000 cm", not "0.00 m") while a large span
 * stays uncluttered (500.00 m, not 500.0000). The panel, the CSV and the PDF
 * all read the same helpers here, so the precision policy cannot fork across
 * surfaces. The imperial branch and the angle / grade formatters live here too.
 */

import type { SheetTrueNorth, TrueNorthGap } from '../../export/sheetKit/trueNorth';
import { DISPLAY_SIG_FIGS, formatVolumeNumber, reducedSampleClause, type UnitSystem, type VolumeRecord } from './types';
import { noiseExcludedClause } from '../../terrain/ground/classificationFilter';
import { equalAreaBaseClause, interpolatedSharePercent, outsideSharePercent } from './volumeSupportRules';
// Metres → feet, single-sourced: this module used to keep its own copy.
import { FT_PER_M as FEET_PER_METRE, UNIT_FACTORS } from '../../units/units';

/**
 * Which foot an imperial readout uses. A scan whose CRS is in US survey feet
 * reads in its own foot, labelled "US ft", so a figure matches the file's
 * native heights; every other scan reads in the international foot ("ft").
 */
export type FootKind = 'intl' | 'us';
const US_FEET_PER_METRE = 1 / UNIT_FACTORS.M_PER_US_FT;

/** True when a metres-per-unit factor is the US survey foot. */
export function isUsSurveyFoot(metresPerUnit: number | null | undefined): boolean {
  return typeof metresPerUnit === 'number' && Math.abs(metresPerUnit - UNIT_FACTORS.M_PER_US_FT) < 1e-8;
}

function footOf(foot: FootKind): { perMetre: number; label: string } {
  return foot === 'us' ? { perMetre: US_FEET_PER_METRE, label: 'US ft' } : { perMetre: FEET_PER_METRE, label: 'ft' };
}

/** Feet per metre in the given foot. */
export function feetPerMetre(foot: FootKind = 'intl'): number {
  return footOf(foot).perMetre;
}

/**
 * The measurement stack's honest limitation on a GEOGRAPHIC (degree) CRS.
 * Render X/Y are degrees while Z is a linear unit, so 3D lengths, areas,
 * grades and profile chainage mix units and NO single `unitToMetres` factor
 * can fix them (a degree of longitude alone varies with cos φ). Rather than
 * silently mislabel degrees as metres — a 0.35-"m" corridor is really
 * ≈ 39 km — the stack keeps working but states this limit everywhere
 * measurements surface: the measure-bar hint, the Measurements panel's
 * persistent caveat, and each affected measurement's trust grade. ONE
 * string, shared by all three, so the wording cannot fork.
 */
/** Hint caveat while the horizontal unit is unknown: values are not metres. */
export const UNIT_UNVERIFIED_MEASURE_NOTICE = 'unit unverified (source units, not metres)';

export const GEOGRAPHIC_CRS_MEASURE_NOTICE =
  'Geographic CRS (degrees), world or ocean-wide Mercator grid or geocentric frame: X/Y are not ground metres, so lengths, ' +
  'areas, grades and profiles are NOT reliable distances. Reproject to a ' +
  'projected CRS for measurement work.';

/**
 * The measurement stack's honest limitation when the loaded clouds hold
 * CONFLICTING render origins. Each cloud is recentred on its own origin, so a
 * scene whose origins differ has no single frame — and no single vertical
 * datum — to read absolute elevations against. Rather than hand one cloud's
 * datum to points that were never in its frame, the profile surfaces present
 * the local render height and name it that. Differences survive intact (a
 * constant offset cancels in a subtraction), which is why the caveat points at
 * what still holds instead of only what does not. ONE string, shared by the
 * panel caveat and the PDF's datum row, so the wording cannot fork.
 */
/**
 * Shown under every cut / fill / stockpile volume result. The figure is
 * estimated from the sampled point cloud, so it is not a certified quantity.
 */
export const VOLUME_ESTIMATE_NOTICE =
  'Estimate from the point cloud, not survey-grade. Validate before relying on it for quantities or payment.';

export const DATUM_CONFLICT_MEASURE_NOTICE =
  'Local heights, not elevations: conflicting cloud origins mean no single ' +
  'vertical datum describes this scene. Height differences, grades and ' +
  'gain/loss are unaffected; absolute values are not elevations. Load the ' +
  'clouds one at a time to read true elevations.';

/** Under the chart of a profile whose scan is not open: no open scan gives its heights an origin or a unit. */
export const SCAN_NOT_OPEN_PROFILE_NOTICE =
  'Local heights, not elevations: the scan this profile was measured on is ' +
  'not open, or more than one open layer matches it, so its origin height and ' +
  'its units are not known here.';

/** On the sampling line of such a profile, which has no controls. */
export const SCAN_NOT_OPEN_SAMPLER_NOTE =
  'This profile cannot be sampled again: the scan it was measured on is not ' +
  'open, or more than one open layer matches it.';

/** Why the heights of a profile chart are local, or null when they are source elevations. */
export function localHeightsNotice(s: { readonly scanNotOpen?: boolean; readonly profileDatumKnown?: boolean }): string | null {
  if (s.scanNotOpen) return SCAN_NOT_OPEN_PROFILE_NOTICE;
  return s.profileDatumKnown === false ? DATUM_CONFLICT_MEASURE_NOTICE : null;
}

const SQFT_PER_ACRE = 43_560;
const FEET_PER_MILE = 5_280;

/** Group digits for readability — e.g. "1,234.56". */
function grouped(value: number, decimals: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * How many significant figures a length / area readout aims to show.
 *
 * The datasets now span sub-millimetre baselines (a 2 mm span) to kilometre
 * corridors, and a fixed 2-decimal (centimetre) readout collapses the small
 * end — 0.0020 m printed "0.00 m", a 50.009999 m GCP baseline printed "50.01 m"
 * with the millimetre rounded away. Displaying a fixed number of SIGNIFICANT
 * figures instead makes the decimal count follow the magnitude: small values
 * gain decimals, large values shed them, so both ends read honestly.
 */
// Defined in ./types beside the volume figure formatter, which needs it too.
export { DISPLAY_SIG_FIGS, formatVolumeNumber };

/**
 * Decimal count for a display-unit value under the {@link DISPLAY_SIG_FIGS}
 * policy, clamped to `[minDecimals, maxDecimals]`.
 *
 * `minDecimals` keeps a clean value looking familiar within its band (metres
 * never drop below "0.00 m"); `maxDecimals` bounds the tail so a tiny value
 * cannot demand an unreadable run of digits. Trailing zeros are KEPT — they
 * are the visible signal that the reading carries that many significant
 * figures (50.009999 m → "50.010 m", the millimetre place shown even though it
 * rounds to zero). Pure and deterministic; the value passed is already in the
 * unit that will be printed (centimetres, metres, km, m², …).
 */
export function displayDecimals(
  displayValue: number,
  minDecimals: number,
  maxDecimals: number,
): number {
  const abs = Math.abs(displayValue);
  if (!(abs > 0) || !Number.isFinite(abs)) return minDecimals;
  // Band on the value as it will be PRINTED, not on the raw float. An exact
  // 10 ft span round-tripped through a foot CRS arrives as 9.999999999999998,
  // one ulp below the decade, and banding on that raw value awarded a sixth
  // significant digit ("10.0000 ft") — more precision than the policy allows.
  // Rounding to the policy's own figure count first puts a value that PRINTS
  // as 10.000 in the same band as 10, whichever side of the decade the float
  // landed on.
  const banded = Math.abs(Number(abs.toPrecision(DISPLAY_SIG_FIGS)));
  // leadingPlace: 0 for 1–9.99, 1 for 10–99.99, −1 for 0.1–0.99, …
  const leadingPlace = Math.floor(Math.log10(banded));
  const forSigFigs = DISPLAY_SIG_FIGS - 1 - leadingPlace;
  return Math.min(maxDecimals, Math.max(minDecimals, forSigFigs));
}

/** Format a length given in metres for the active unit system. */
export function formatLength(metres: number, system: DisplayUnits, foot: FootKind = 'intl'): string {
  return formatBanded(metres, metres, system, true, foot);
}

/**
 * Format `metres` in the unit band `bandMetres` would get. A breakdown line
 * passes its largest figure as the band so every figure on the line shares one
 * unit ("Rise 0.157 m · Run 10.63 m", never "Rise 15.7 cm · Run 10.63 m").
 * A shared band stops at metres (or feet): in km or mi a 3 cm rise beside a
 * 1.5 km run would print as zero.
 */
export function formatLengthInBandOf(metres: number, bandMetres: number, system: DisplayUnits, foot: FootKind = 'intl'): string {
  return formatBanded(metres, bandMetres, system, false, foot);
}

/** The banding behind both: `large` allows km and mi. */
function formatBanded(metres: number, bandMetres: number, system: DisplayUnits, large: boolean, foot: FootKind = 'intl'): string {
  if (!Number.isFinite(metres)) return '—';
  if (system === 'unverified') return formatUnitUnverified(metres);
  const band = Number.isFinite(bandMetres) ? Math.abs(bandMetres) : Math.abs(metres);
  if (system === 'metric') {
    // Band by magnitude (not sign): a signed reading — a downward delta, an
    // elevation below the render origin — stays in the unit its size warrants.
    if (band < 1) {
      const cm = metres * 100;
      return `${cm.toFixed(displayDecimals(cm, 1, 4))} cm`;
    }
    // A shared band never climbs to km: a small figure beside a long one
    // would round to zero there.
    if (band < 1000 || !large) return `${metres.toFixed(displayDecimals(metres, 2, 4))} m`;
    const km = metres / 1000;
    return `${km.toFixed(displayDecimals(km, 3, 4))} km`;
  }

  const ft = footOf(foot);
  const feet = metres * ft.perMetre;
  const bandFeet = band * ft.perMetre;
  // A US survey foot figure stays in US ft at every size, as a survey states it.
  if (foot === 'us') return `${feet.toFixed(displayDecimals(feet, 2, 4))} ${ft.label}`;
  if (bandFeet < 1) {
    const inches = feet * 12;
    return `${inches.toFixed(displayDecimals(inches, 1, 4))} in`;
  }
  if (bandFeet < FEET_PER_MILE || !large) return `${feet.toFixed(displayDecimals(feet, 2, 4))} ${ft.label}`;
  const miles = feet / FEET_PER_MILE;
  return `${miles.toFixed(displayDecimals(miles, 3, 4))} mi`;
}

/**
 * Format an elevation given in metres for the active unit system.
 *
 * An elevation is not a length, and formatting it like one misreads it twice.
 * A length is a magnitude, so it may drop to centimetres or climb to
 * kilometres as it shrinks and grows; an elevation is a signed reading against
 * a datum, and a survey states every one of them in the same working unit — a
 * ground at 1200 m is "1200.00 m", never "1.200 km", and a 0.4 m benchmark is
 * not "40.0 cm". Holding one unit is also what makes a column of elevations
 * comparable at a glance, which is the whole point of printing them.
 */
export function formatElevation(metres: number, system: DisplayUnits, foot: FootKind = 'intl'): string {
  if (!Number.isFinite(metres)) return '—';
  if (system === 'unverified') return formatUnitUnverified(metres);
  if (system === 'metric') return `${metres.toFixed(2)} m`;
  const ft = footOf(foot);
  return `${(metres * ft.perMetre).toFixed(2)} ${ft.label}`;
}

/**
 * Format an area given in square metres for the active unit system. In the US
 * survey foot an acre is 43,560 US ft² and reads "US survey acre".
 */
export function formatArea(squareMetres: number, system: UnitSystem, foot: FootKind = 'intl'): string {
  if (!Number.isFinite(squareMetres) || squareMetres < 0) return '—';
  // A wider decimal ceiling than lengths: a small feature's area is the square
  // of a small length, so a 5 mm baseline encloses ~2.5e-5 m² and needs the
  // room to read as non-zero rather than collapsing to "0.00 m²".
  if (system === 'metric') {
    if (squareMetres < 1e6) {
      return `${grouped(squareMetres, displayDecimals(squareMetres, 2, 6))} m²`;
    }
    const sqKm = squareMetres / 1e6;
    return `${grouped(sqKm, displayDecimals(sqKm, 3, 6))} km²`;
  }
  const ft = footOf(foot);
  const squareFeet = squareMetres * ft.perMetre * ft.perMetre;
  if (squareFeet < SQFT_PER_ACRE) {
    return `${grouped(squareFeet, displayDecimals(squareFeet, 1, 6))} ${ft.label}²`;
  }
  const acres = squareFeet / SQFT_PER_ACRE;
  return `${grouped(acres, displayDecimals(acres, 3, 6))} ${foot === 'us' ? 'US survey acre' : 'acre'}`;
}

/** Format an angle in degrees. Unit-system independent. */
export function formatAngle(degrees: number): string {
  return Number.isFinite(degrees) ? `${degrees.toFixed(1)}°` : '—';
}

/** The readout for an angle whose arm has zero length (see `angleAtVertex`). */
export const ANGLE_UNDEFINED_READOUT = 'undefined (zero-length arm)';

/** Format an angle at a vertex; a non-finite value means an arm has zero length. */
export function formatArmAngle(degrees: number): string {
  return Number.isFinite(degrees) ? formatAngle(degrees) : ANGLE_UNDEFINED_READOUT;
}

/**
 * Format a slope grade as a percentage with two decimals, as the profile sheet
 * and the report print it. A non-finite grade means the pair is vertical (zero
 * run), which reads as "vertical" rather than a number.
 */
export function formatGrade(percent: number): string {
  return Number.isFinite(percent) ? `${percent.toFixed(2)}%` : 'vertical';
}

/**
 * Format a compass azimuth as a zero-padded whole-degree bearing, e.g. 42° →
 * "042°". A non-finite azimuth (a purely vertical segment) has no bearing.
 */
export function formatBearing(azimuthDeg: number): string {
  if (!Number.isFinite(azimuthDeg)) return '—';
  const deg = Math.round(((azimuthDeg % 360) + 360) % 360) % 360;
  return `${String(deg).padStart(3, '0')}°`;
}

/**
 * What a measured bearing is relative to.
 *
 *  - `grid`: a projected CRS in a Z-up frame. The bearing is measured from the
 *    +Y axis, which is GRID north. True north differs by the meridian
 *    convergence (1.29 degrees for UTM 12N at -109, 40; 2.27 degrees at a zone
 *    edge at 49 N; at most 2.98 degrees at 84 N in a standard 6-degree zone,
 *    by PROJ; the widened zones 32V and 31X, 33X, 35X and 37X reach about 6
 *    degrees). The bearing stays grid; the readout gives the bearing from true
 *    north and where true north lies beside it when the CRS has a projection
 *    definition (see formatFramedBearing).
 *  - `local`: no CRS, or a frame whose horizontal axes are not easting and
 *    northing (a Y-up scan measures from +Z). The angle is between scan axes.
 *  - `none`: a geographic CRS. Longitude and latitude degrees are not equal
 *    lengths, so atan2 on them is not an azimuth, and no bearing is shown.
 */
export type BearingFrame = 'grid' | 'local' | 'none';

/** Why no angle of true north is given, e.g. "true N unknown: outside the UTM zone". */
const TRUE_NORTH_GAP: Readonly<Record<TrueNorthGap, string>> = {
  unit: 'true N unknown: unit and EPSG code disagree',
  zone: 'true N unknown: outside the UTM zone',
};

/**
 * Where true north lies from grid north, e.g. "true N 1.29° W of grid", or why
 * that is not known. `north` is the angle, clockwise positive (east of grid
 * north), or the reason, as `trueNorthAt` returns them. Null without either.
 */
export function formatTrueNorthFromGrid(north: number | TrueNorthGap | null | undefined): string | null {
  if (typeof north === 'string') return TRUE_NORTH_GAP[north];
  if (north == null || !Number.isFinite(north)) return null;
  const deg = Math.abs(north).toFixed(2);
  if (deg === '0.00') return 'true N 0.00° from grid';
  return `true N ${deg}° ${north > 0 ? 'E' : 'W'} of grid`;
}

/** The same for a map's true north, in lines to set under its north arrow: a reason has a line of its own. */
export function trueNorthLines(north: SheetTrueNorth | null | undefined): string[] {
  return formatTrueNorthFromGrid(north?.gap ?? north?.convergenceDeg)?.split(/(?<=:) /) ?? [];
}

/**
 * The bearing from true north of a direction whose grid bearing is `gridDeg`,
 * where true north lies `convergenceDeg` from grid north (clockwise positive,
 * as `trueNorthFromGridDeg` returns it). In [0, 360); NaN when either is not
 * finite.
 */
export function trueBearingFromGrid(gridDeg: number, convergenceDeg: number): number {
  if (!Number.isFinite(gridDeg) || !Number.isFinite(convergenceDeg)) return Number.NaN;
  return (((gridDeg - convergenceDeg) % 360) + 360) % 360;
}

/**
 * A bearing with the reference it is measured from, e.g. "042° grid" or
 * "042° (local axes)". A grid bearing given the convergence at the segment
 * also gives the bearing from true north and where true north lies:
 * "042° grid · 043° true · true N 1.29° W of grid". Given the reason for no
 * convergence it states that. Null when there is no honest bearing to show (a
 * vertical segment, or a geographic CRS).
 */
export function formatFramedBearing(azimuthDeg: number, frame: BearingFrame, convergence: number | TrueNorthGap | null = null): string | null {
  if (frame === 'none' || !Number.isFinite(azimuthDeg)) return null;
  const b = formatBearing(azimuthDeg);
  if (frame !== 'grid') return `${b} (local axes)`;
  const trueNorth = formatTrueNorthFromGrid(convergence);
  if (!trueNorth) return `${b} grid`;
  return `${b} grid · ${typeof convergence === 'number' ? `${formatBearing(trueBearingFromGrid(azimuthDeg, convergence))} true · ` : ''}${trueNorth}`;
}

/**
 * Format a profile measurement's headline readout — a single compact line
 * that captures the 3D length and the vertical drop with grade, matching the
 * tags an engineer reads off a paper cross-section card. The length is labelled
 * 3D (the slope length); {@link formatProfileHeadlineNote} gives the horizontal one.
 */
export function formatProfileHeadline(
  length3d: number,
  verticalDrop: number,
  gradePercent: number,
  system: UnitSystem,
  fmtLen?: (v: number) => string,
  foot: FootKind = 'intl',
): string {
  // Without an override the length and the drop share one unit and one
  // decimal count, set by the length, so the line never reads "m" beside "cm".
  const [len, drop] = fmtLen
    ? [fmtLen(length3d), fmtLen(Math.abs(verticalDrop))]
    : formatLengthsInSharedUnit([length3d, Math.abs(verticalDrop)], system, foot);
  // The grade takes the same minus sign as the height change beside it.
  const grade = formatGrade(gradePercent).replace(/^-/, '−');
  let sign: string;
  if (verticalDrop < 0) sign = '−';
  else if (verticalDrop > 0) sign = '+';
  else sign = '';
  return `3D ${len}  · Δh ${sign}${drop}  · ${grade}`;
}

/** What a profile headline is read between. */
export const PROFILE_PICKED_POINTS = 'Between the picked points';

/**
 * The line under a profile headline: the figures are read between the picked
 * points, and the grade is the drop over this horizontal distance. The
 * distance shares the unit and decimals of the scene's run label.
 */
export function formatProfileHeadlineNote(
  length3d: number,
  verticalDrop: number,
  lengthHorizontal: number,
  system: UnitSystem,
  fmtLen?: (v: number) => string,
  foot: FootKind = 'intl',
): string {
  const run = fmtLen ? fmtLen(lengthHorizontal) : formatLengthsInSharedUnit([length3d, Math.abs(verticalDrop), lengthHorizontal], system, foot)[2];
  return `${PROFILE_PICKED_POINTS} · horizontal ${run}`;
}

/**
 * Render-space variants (v0.4.5, B2). Measurement geometry lives in the
 * scan's SOURCE units — a foot-CRS LAS keeps feet in render space — so every
 * display boundary must multiply by the CRS's `linearUnitToMetres` factor
 * exactly ONCE before the metre-based formatters above run. Lengths scale
 * ×f, areas ×f², volumes ×f³; angles/grades are dimensionless and need no
 * factor. These wrappers exist (rather than inlining `v * f` at ~35 call
 * sites in the DOM-bound controller) so the foot-CRS truth tests can pin the
 * exact labels in Node. An invalid factor (NaN, 0, negative) falls back to 1
 * — mislabelling a local scan as metres is the pre-B2 status quo; multiplying
 * by garbage would be strictly worse.
 */
function safeFactor(unitToMetres: number): number {
  return Number.isFinite(unitToMetres) && unitToMetres > 0 ? unitToMetres : 1;
}

/** Format a length given in render (source) units. */
export function formatLengthRender(
  renderUnits: number,
  unitToMetres: number,
  system: UnitSystem,
  foot: FootKind = 'intl',
): string {
  return formatLength(renderUnits * safeFactor(unitToMetres), system, foot);
}

/** Format an area given in square render (source) units. */
export function formatAreaRender(
  renderUnitsSq: number,
  unitToMetres: number,
  system: UnitSystem,
  foot: FootKind = 'intl',
): string {
  const f = safeFactor(unitToMetres);
  return formatArea(renderUnitsSq * f * f, system, foot);
}

/** Format a volume given in cubic render (source) units. */
export function formatVolumeRender(
  renderUnitsCu: number,
  unitToMetres: number,
  system: UnitSystem,
  foot: FootKind = 'intl',
): string {
  const f = safeFactor(unitToMetres);
  return formatVolume(renderUnitsCu * f * f * f, system, foot);
}

/** Format a volume in cubic metres for the active unit system; in the US survey foot it reads "US ft³" and "US yd³". */
export function formatVolume(cubicMetres: number, system: UnitSystem, foot: FootKind = 'intl'): string {
  if (!Number.isFinite(cubicMetres) || cubicMetres < 0) return '—';
  // Below a cubic metre (or a cubic yard) the decimals follow the
  // significant-figure policy the lengths use, so a small real volume never
  // prints as zero. Cubic metres hold to a cubic kilometre: a switch at 1e6 m³
  // printed 2,345,678 m³ as "0.002 km³", 15 % off at the precision shown.
  if (system === 'metric') {
    if (cubicMetres < 1) {
      const dm3 = cubicMetres * 1000;
      return `${grouped(dm3, displayDecimals(dm3, 0, 4))} dm³`;
    }
    if (cubicMetres < 1e9) return `${formatVolumeNumber(cubicMetres)} m³`;
    const km3 = cubicMetres / 1e9;
    return `${grouped(km3, displayDecimals(km3, 3, 6))} km³`;
  }
  // Imperial: cubic feet, switching to cubic yards above a yard.
  const ft = footOf(foot);
  const us = foot === 'us' ? 'US ' : '';
  const cubicFeet = cubicMetres * ft.perMetre * ft.perMetre * ft.perMetre;
  if (cubicFeet < 27) return `${grouped(cubicFeet, displayDecimals(cubicFeet, 1, 4))} ${us}ft³`;
  return `${formatVolumeNumber(cubicFeet / 27)} ${us}yd³`;
}

/** What a box drawn as a clip region states in place of a height and a volume. */
export const BOX_CLIP_REGION_NOTE = 'clip region: full scan height';

/**
 * A box headline as its sides and its clip-region statement. The result card
 * shows the statement on a second line and the scene label leaves it out; the
 * list, the copied text and the exports keep the one-line headline. `note` is
 * null for every headline that is not a clip region's.
 */
export function splitBoxClipNote(value: string): { figure: string; note: string | null } {
  if (!value.endsWith(BOX_CLIP_REGION_NOTE)) return { figure: value, note: null };
  return { figure: value.slice(0, -BOX_CLIP_REGION_NOTE.length).replace(/\s*·\s*$/, ''), note: BOX_CLIP_REGION_NOTE };
}

/**
 * Format a Box measurement's headline — `W × D × H · volume`. The three
 * axis lengths read left to right, matching the per-axis order a surveyor
 * writes when sketching a slice.
 */
export function formatBoxHeadline(
  width: number,
  depth: number,
  height: number,
  volume: number,
  system: UnitSystem,
  fmtLen?: (v: number) => string,
  fmtVol: (v: number) => string = (v) => formatVolume(v, system),
  foot: FootKind = 'intl',
): string {
  // NaN height: a clip region, footprint only. NaN volume: no height, withheld.
  if (Number.isNaN(height)) {
    const sides = fmtLen ? [fmtLen(width), fmtLen(depth)] : (() => { const u = sharedLengthUnit([width, depth], system, foot); return [width, depth].map((x) => inSharedUnit(x, u)); })();
    return `${sides[0]} × ${sides[1]}  · ${BOX_CLIP_REGION_NOTE}`;
  }
  const noHeight = Number.isNaN(volume) ? 'no volume: set a height' : null;
  if (fmtLen) return `${fmtLen(width)} × ${fmtLen(depth)} × ${fmtLen(height)}  · ${noHeight ?? fmtVol(volume)}`;
  // One unit for the three sides, at one decimal count, and the volume in the
  // cube of that unit: "13.200 m × 4.800 m × 0.005 m · 0.3168 m³", never
  // "13.200 m × 4.8000 m × 0.5000 cm · 317 dm³".
  const unit = sharedLengthUnit([width, depth, height], system, foot);
  const [w, d, h] = [width, depth, height].map((x) => inSharedUnit(x, unit));
  let v = noHeight ?? '—';
  if (Number.isFinite(volume) && volume >= 0) {
    const cubic = volume * unit.perMetre ** 3;
    v = `${formatVolumeNumber(cubic)} ${unit.unit}³`;
  }
  return `${w} × ${d} × ${h}  · ${v}`;
}

/** The unit and decimal count a set of lengths on one readout line shares. */
interface SharedLengthUnit {
  readonly perMetre: number;
  readonly unit: 'cm' | 'm' | 'in' | 'ft' | 'US ft';
  readonly decimals: number;
}

function finiteAbs(v: number): number {
  return Number.isFinite(v) ? Math.abs(v) : 0;
}

/**
 * The unit the largest of `metres` would get, and the decimal count that
 * figure earns under {@link displayDecimals}, raised until the smallest
 * non-zero figure shows at least two significant figures (to
 * {@link SHARED_MAX_DECIMALS}) so a small real value never prints as zero.
 * Like {@link formatLengthInBandOf}, a shared band stops at metres or feet.
 */
const SHARED_MAX_DECIMALS = 5;
function sharedLengthUnit(metres: readonly number[], system: UnitSystem, foot: FootKind = 'intl'): SharedLengthUnit {
  const abs = metres.map(finiteAbs);
  const band = Math.max(0, ...abs);
  const smallest = Math.min(Infinity, ...abs.filter((v) => v > 0));
  const pick = (perMetre: number, unit: SharedLengthUnit['unit'], minDecimals: number): SharedLengthUnit => {
    let decimals = displayDecimals(band * perMetre, minDecimals, 4);
    if (Number.isFinite(smallest)) {
      const need = Math.ceil(-Math.log10(smallest * perMetre)) + 1;
      decimals = Math.max(decimals, Math.min(SHARED_MAX_DECIMALS, need));
    }
    return { perMetre, unit, decimals };
  };
  if (system === 'metric') return band < 1 ? pick(100, 'cm', 1) : pick(1, 'm', 2);
  const ft = footOf(foot);
  if (foot === 'us') return pick(ft.perMetre, 'US ft', 2);
  return band * ft.perMetre < 1 ? pick(ft.perMetre * 12, 'in', 1) : pick(ft.perMetre, 'ft', 2);
}

function inSharedUnit(metres: number, unit: SharedLengthUnit): string {
  return Number.isFinite(metres) ? `${(metres * unit.perMetre).toFixed(unit.decimals)} ${unit.unit}` : '—';
}

/**
 * Format several lengths that sit on one readout line in ONE unit at ONE
 * decimal count, both set by the largest. An unverified unit prints each value
 * in source units instead (see {@link formatUnitUnverified}).
 */
export function formatLengthsInSharedUnit(metres: readonly number[], system: DisplayUnits, foot: FootKind = 'intl'): string[] {
  if (system === 'unverified') return metres.map(formatUnitUnverified);
  const unit = sharedLengthUnit(metres, system, foot);
  return metres.map((m) => inSharedUnit(m, unit));
}

/** The suffix a value carries when the scan's horizontal unit is unknown. */
export const UNIT_UNVERIFIED = '(unit unverified)';

/**
 * A length, area or volume in the source's own unknown unit: the number at
 * display precision and no unit, e.g. "10.737 (unit unverified)". Never metres.
 */
export function formatUnitUnverified(sourceValue: number): string {
  if (!Number.isFinite(sourceValue)) return '—';
  return `${Number(sourceValue.toPrecision(DISPLAY_SIG_FIGS))} ${UNIT_UNVERIFIED}`;
}

/**
 * A unit system for display, or `unverified` when the horizontal unit is
 * unknown: values are then source numbers marked unverified, never metres.
 */
export type DisplayUnits = UnitSystem | 'unverified';

/** The column or label token for a display unit: m, ft, or source. */
export function unitToken(system: DisplayUnits): 'm' | 'ft' | 'source' {
  return system === 'imperial' ? 'ft' : system === 'metric' ? 'm' : 'source';
}

/** The display unit's label, "US ft" for an imperial figure in the US survey foot. */
export function unitLabel(system: DisplayUnits, foot: FootKind = 'intl'): string {
  return system === 'imperial' ? footOf(foot).label : unitToken(system);
}

/**
 * A rise or fall in the display unit at two decimals, with one more decimal
 * for each place it takes until a nonzero value does not read as zero.
 */
export function formatRise(metres: number, feetPerMetre: number, unit: string): string {
  if (!Number.isFinite(metres)) return '—';
  const v = metres * feetPerMetre;
  let dp = 2;
  while (dp < 6 && Number(v.toFixed(dp)) === 0 && v !== 0) dp++;
  return `${v.toFixed(dp)} ${unit}`;
}

/** A displayed difference taken from the displayed ends, so the three figures agree. */
export function shownSpan(low: number, high: number, scale: number): string {
  const r = (x: number) => Math.round(x * scale * 100);
  return ((r(high) - r(low)) / 100).toFixed(2);
}

// ── Volume caveats ──────────────────────────────────────────────────────────
// The clauses a volume figure must carry wherever it is printed (the live
// headline and the PDF report row), so every surface reads the same caveats.

/** Interpolated share above which a volume figure is low confidence. */
export const LOW_CONFIDENCE_INTERPOLATED_FRACTION = 0.25;
/** Left-out share below which the "outside scan" clause is not shown. */
const EXCLUDED_FRACTION_SHOWN = 0.005;

/**
 * The caveat clauses that follow a volume's fill / cut / net figures, in the
 * headline's order: interpolated share (and low confidence), the share left
 * out as outside the scan, PREVIEW (with its reason when one is stated), what
 * an equal-area base does to a lasso fill when point density is uneven,
 * noise points excluded, and the reduced-sample notice. Empty clauses are
 * dropped; join with " · ".
 */
export function volumeCaveatClauses(v: VolumeRecord): string[] {
  const out: string[] = [];
  if (v.interpolatedFraction !== undefined) {
    out.push(`${interpolatedSharePercent(v.interpolatedFraction)} interpolated` +
      (v.interpolatedFraction > LOW_CONFIDENCE_INTERPOLATED_FRACTION ? ' (low confidence)' : ''));
  }
  // Printed whatever other share the record carries: a restored record may
  // hold the excluded share alone.
  if (v.excludedFraction !== undefined && v.excludedFraction > EXCLUDED_FRACTION_SHOWN) {
    out.push(`${outsideSharePercent(v.excludedFraction)} outside scan, left out`);
  }
  if (v.gridAuthority === 'preview') {
    out.push(v.gridAuthorityReason ? `PREVIEW (${v.gridAuthorityReason})` : 'PREVIEW');
  }
  const density = equalAreaBaseClause(v);
  if (density) out.push(density);
  const noise = noiseExcludedClause(v.withheld?.noiseExcluded);
  if (noise) out.push(noise);
  const reduced = reducedSampleClause(v.withheld);
  if (reduced) out.push(reduced);
  return out;
}

/**
 * The base-level clause a volume carries under its headline, in the copied
 * text and in the PDF row, naming the rule the level came from. A polygon
 * volume uses the median of its outline's vertex heights. A lasso volume
 * (`lowestGround` given) uses the lowest ground inside its footprint, with
 * the spread the lasso result shows when the record kept it. `datumKnown`
 * false marks the level as local: the scene has no shared datum, so the
 * height is a render height, not an elevation.
 */
export function volumeBaseLevelClause(level: string, datumKnown: boolean, lowestGround?: { readonly spread: string | null }): string {
  const rule = !lowestGround ? "median of the outline's vertex heights"
    : lowestGround.spread ? `lowest ground, ±${lowestGround.spread}` : 'lowest ground';
  return `Base level ${level}${datumKnown ? '' : ', local'} (${rule})`;
}

/** The equal-area base a lasso volume carries beside its base level when uneven point density moves it materially. */
export function volumeEqualAreaBaseText(level: string, datumKnown: boolean): string {
  return `Equal-area base ${level}${datumKnown ? '' : ', local'}`;
}

/** True when the record carries no fill / cut / net (a withheld grid figure). */
export function volumeFiguresWithheld(v: VolumeRecord): boolean {
  return v.fill === undefined || v.cut === undefined || v.net === undefined;
}

/**
 * The text that stands in for fill / cut / net when they are withheld: the
 * reason only. A withheld grid shows no cross-check figure either, so a
 * record saved with one prints none.
 */
export function volumeWithheldClause(v: VolumeRecord): string {
  const reason = v.gridAuthorityReason ? ` (${v.gridAuthorityReason})` : '';
  return `volume withheld${reason}`;
}
