/**
 * profileSummary.ts
 *
 * Profile Intelligence — the civil headline numbers an engineer reads off a
 * section before anything else: length, height gain/loss, average and maximum
 * grade, the steepest station range, and the highest/lowest heights.
 * Pure data over the already-sampled height-vs-distance series; no DOM, no
 * three.js, unit-tested with hand-computed fixtures.
 *
 * Honesty contract (inherited from the sampler): a NaN/null elevation is a
 * no-coverage gap. Gain/loss and grades accumulate ONLY between two adjacent
 * covered stations — a segment touching a gap contributes nothing rather than
 * inventing a slope across data that was never measured. With fewer than two
 * covered stations every derived figure is `null`, never 0 (0 would claim
 * "measured flat").
 *
 * This module also owns the profile CSV and the display-row formatting, so the panel,
 * the PDF and the CSV all read from one tested source of truth.
 */

import { describeFileRead, fileReadTime, type ProfileFileRead } from '../../science/profileFileRead';
import type { ProfileChartSample } from './types';
import { VERTICAL_NOT_AVAILABLE, VERTICAL_SCALE_NOT_AVAILABLE } from './types';
import { formatStationing, formatGradePercent, formatEndpointGradient, profileSampleCovered } from './civilProfileStats';
import { GEOGRAPHIC_CRS_MEASURE_NOTICE, formatElevation, formatRise, formatLength, formatUnitUnverified, feetPerMetre, unitLabel, unitToken, type DisplayUnits, type FootKind } from './format';
// Height headings come from one vocabulary, where "Elevation" is earned by an
// orthometric reference and by nothing else. The panel, the station table, the
// CSV and the sheet all label from here, so no two of them can name the same
// number differently.
import { heightLabel } from '../../geo/height';
import { safeEntryName } from '../../export/safeText';
import { describeSampleBasis, describeSampleCaveat } from './profileProvenance';
import type { SourceReduction } from '../../science/withheldCounts';
import type { VerticalReference } from '../../geo/height';


/** A located elevation extreme along the section. */
export interface ProfileExtreme {
  /** Chainage of the extreme, metres from the start. */
  readonly chainage: number;
  /** Elevation at that chainage, metres. */
  readonly elevation: number;
}

/** The steepest adjacent covered station pair. */
export interface SteepestSection {
  /** Station range start, metres of chainage. */
  readonly fromChainage: number;
  /** Station range end, metres of chainage. */
  readonly toChainage: number;
  /** Signed grade across the range (rise/run fraction, + = uphill). */
  readonly grade: number;
}

/** The Profile Intelligence summary. All distances/elevations in metres. */
export interface ProfileSummaryData {
  /** Horizontal length of the section (last − first chainage). */
  readonly lengthM: number;
  /** Fraction of stations with real coverage, 0..1. */
  readonly coverage: number;
  /** Total climb: Σ positive elevation deltas between adjacent covered stations. */
  readonly gainM: number | null;
  /** Total descent (as a positive number): Σ |negative deltas|. */
  readonly lossM: number | null;
  /**
   * Endpoint gradient: (last covered elevation − first covered elevation) /
   * chainage run between those two stations. Signed; null below 2 covered.
   * Stations between the two may be missing; see `endpointGaps`. The field
   * keeps its earlier name so saved data and callers are unaffected.
   */
  readonly averageGrade: number | null;
  /** The rise that grade is taken over: last covered elevation minus first, metres. Null below 2 covered. */
  readonly endpointRiseM: number | null;
  /** Missing stations between the first and last covered ones, which `averageGrade` spans. */
  readonly endpointGaps: number;
  /** The steepest segment's signed grade (largest |grade|), or null. */
  readonly maxGrade: number | null;
  /** Where that steepest segment lies (first such segment on a tie). */
  readonly steepest: SteepestSection | null;
  /** The steepest grade over {@link GRADE_BASE_M} or more, as the sheet prints it; null when no pair reaches it. */
  readonly baseGrade: BaseGrade | null;
  /** Highest covered point (first occurrence on a tie). */
  readonly highest: ProfileExtreme | null;
  /** Lowest covered point (first occurrence on a tie). */
  readonly lowest: ProfileExtreme | null;
}

/**
 * Take a sampled profile from render space to the numbers a reader is owed —
 * the B2 unit seam (v0.4.5), which is also where the datum comes back (v0.6).
 *
 * Render space keeps the scan's SOURCE units (a foot-CRS LAS stores feet), but
 * every profile consumer downstream of the controller (chart axes, summary,
 * CSV, PDF) is written in metres; applying the CRS's `linearUnitToMetres` once
 * here, before the series fans out, is what keeps the chart's raw numerals and
 * the formatted labels in lockstep.
 *
 * Heights arrive RENDER-LOCAL — recentred clouds store `local = world −
 * origin` — so `datumOffset`, the up-axis component of that origin, is added
 * back to make each height the elevation the source file describes. A `null`
 * offset is the scene REFUSING a datum it cannot assert (clouds with
 * conflicting origins): the heights stay local and the surfaces say so, which
 * is why the refusal changes no number here — only what the number is called. It belongs
 * at this seam and not in storage: `rebaseSessionGeometry` shifts stored
 * profile heights by an origin delta when a session is imported onto a
 * different-origin cloud, which only holds while what is stored is local. The
 * offset is in render units, so it goes on BEFORE the factor — converting the
 * two separately would leave the sum off by the units' ratio.
 *
 * Distances scale but never shift: chainage is measured from the profile line,
 * which has no datum. NaN gaps survive untouched (a datum cannot fill in a bin
 * that saw no points). The corridor `count` is a point tally, not a length —
 * copied verbatim, and an absent count stays absent so the CSV's "blank means
 * pre-count session" contract holds. An invalid factor falls back to 1 and an
 * invalid offset to 0 (same rationale as `format.ts`): a mislabelled scan is
 * the status quo, a series multiplied or shifted by garbage is strictly worse.
 */
export function scaleProfileSamples(
  samples: ReadonlyArray<ProfileChartSample>,
  unitToMetres: number,
  datumOffset: number | null = 0,
  verticalToMetres: number = unitToMetres,
): ProfileChartSample[] {
  const f = Number.isFinite(unitToMetres) && unitToMetres > 0 ? unitToMetres : 1;
  // Height rides the VERTICAL factor (a compound CRS can have metre eastings
  // over foot heights); defaults to the horizontal factor so a single-unit CRS
  // is byte-identical. Without this the chart gain/loss and grade disagreed
  // with the profile's own headline Δh (which already used the vertical factor).
  const vf = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : f;
  const d = datumOffset != null && Number.isFinite(datumOffset) ? datumOffset : 0;
  return samples.map((s) => {
    const out: ProfileChartSample = {
      distance: s.distance * f,
      height: (s.height + d) * vf,
    };
    if (s.count !== undefined) out.count = s.count;
    return out;
  });
}

/** Compute the Profile Intelligence summary over a sampled profile. */
export function computeProfileSummary(
  samples: ReadonlyArray<ProfileChartSample>,
): ProfileSummaryData {
  const n = samples.length;
  const lengthM = n > 0 ? samples[n - 1].distance - samples[0].distance : 0;

  let hits = 0;
  let gain = 0;
  let loss = 0;
  let segments = 0;
  let firstHit = -1;
  let lastHit = -1;
  let highest: ProfileExtreme | null = null;
  let lowest: ProfileExtreme | null = null;
  let steepest: SteepestSection | null = null;

  for (let i = 0; i < n; i++) {
    const h = samples[i].height;
    if (!profileSampleCovered(samples[i])) continue;
    hits++;
    if (firstHit < 0) firstHit = i;
    lastHit = i;
    // Strict > / < keep the FIRST extreme on ties — deterministic, and the
    // earliest station is the one a surveyor would call out.
    if (highest === null || h > highest.elevation) {
      highest = { chainage: samples[i].distance, elevation: h };
    }
    if (lowest === null || h < lowest.elevation) {
      lowest = { chainage: samples[i].distance, elevation: h };
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (!profileSampleCovered(a) || !profileSampleCovered(b)) continue; // gap — contribute nothing
    const run = b.distance - a.distance;
    if (!(run > 1e-9)) continue; // duplicate station — no honest grade
    segments++;
    const rise = b.height - a.height;
    if (rise > 0) gain += rise;
    else loss -= rise;
    const grade = rise / run;
    if (steepest === null || Math.abs(grade) > Math.abs(steepest.grade)) {
      steepest = { fromChainage: a.distance, toChainage: b.distance, grade };
    }
  }

  let averageGrade: number | null = null;
  let endpointRiseM: number | null = null;
  let endpointGaps = 0;
  if (firstHit >= 0 && lastHit > firstHit) {
    for (let i = firstHit + 1; i < lastHit; i++) if (!profileSampleCovered(samples[i])) endpointGaps++;
    const run = samples[lastHit].distance - samples[firstHit].distance;
    endpointRiseM = samples[lastHit].height - samples[firstHit].height;
    if (run > 1e-9) {
      averageGrade = endpointRiseM / run;
    }
  }

  return {
    lengthM,
    coverage: n > 0 ? hits / n : 0,
    gainM: segments > 0 ? gain : null,
    lossM: segments > 0 ? loss : null,
    averageGrade,
    endpointRiseM,
    endpointGaps,
    maxGrade: steepest ? steepest.grade : null,
    steepest,
    baseGrade: steepestGradeOverBase(
      samples.map((x) => ({ chainage: x.distance, height: profileSampleCovered(x) ? x.height : null })),
      GRADE_BASE_M,
    ),
    highest,
    lowest,
  };
}

/**
 * Format a chainage as civil stationing in the active unit system: metric is
 * the km+metres convention (`0+034.50`), imperial the US 100-ft station
 * convention (`1+13.45` = 113.45 ft). Matching what each drawing culture
 * expects beats forcing one notation on both.
 */
export function formatStation(chainageM: number, system: DisplayUnits, foot: FootKind = 'intl'): string {
  if (!Number.isFinite(chainageM)) return '—';
  if (system === 'unverified') return formatUnitUnverified(chainageM);
  if (system === 'metric') return formatStationing(chainageM);
  // Round to the printed hundredth before splitting, as the metric form does,
  // so 199.996 ft reads 2+00.00 and never 1+100.00.
  const hundredths = Math.round(Math.abs(chainageM) * feetPerMetre(foot) * 100);
  const sign = chainageM < 0 && hundredths > 0 ? '-' : '';
  const sta = Math.floor(hundredths / 10_000);
  const rem = (hundredths - sta * 10_000) / 100;
  return `${sign}${sta}+${rem.toFixed(2).padStart(5, '0')}`;
}

/**
 * Format a located extreme as `elevation at station` — the shared model behind
 * the panel's Highest/Lowest rows and the PDF's, so the sheet an engineer
 * checks against the screen cannot quote a different point. The elevation goes
 * through `formatElevation`, not the length formatter: it is a signed datum
 * reading, and treating it as a magnitude is what once printed a 418 m ground
 * as "-41186.5 cm".
 */
export function formatProfileExtreme(e: ProfileExtreme | null, system: DisplayUnits, foot: FootKind = 'intl'): string {
  if (e == null) return '—';
  return `${formatElevation(e.elevation, system, foot)} at ${formatStation(e.chainage, system, foot)}`;
}

/**
 * A name reduced to characters safe in a download file name. Letters and
 * numbers in any script ride through; every other run becomes one underscore.
 */
export function safeFileStem(name: string): string {
  return name.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '');
}

/**
 * The download name of a profile export: `<scan base name>-profile-<name>.<ext>`,
 * the style the map and report exports use for their scan. The measurement
 * name is slugified with {@link safeFileStem}, a leading word "profile" is
 * dropped ("Profile 1" gives `-profile-1`), and a name that is only that word
 * gives `<scan>-profile.<ext>`.
 *
 * Returns null when the scan's name is unknown, so the caller keeps the name
 * it used before.
 */
export function profileExportFileName(
  scanBaseName: string | null | undefined,
  profileName: string,
  ext: 'pdf' | 'csv' | 'png',
): string | null {
  const scan = safeFileStem(scanBaseName ?? '').replace(/^\.+|\.+$/g, '');
  if (scan === '') return null;
  const slug = safeFileStem(profileName.trim().replace(/^profile(?:[\s_-]+|$)/i, ''))
    .toLowerCase()
    .replace(/_+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  // The repo's one entry-name rule: byte cap, no leading dot, no device names.
  return safeEntryName(slug === '' ? `${scan}-profile.${ext}` : `${scan}-profile-${slug}.${ext}`, `profile.${ext}`);
}

/*
 * The "Picked endpoints rise" row. A profile's headline is read between the
 * two picked points; its summary and its PDF sheet read the derived surface at
 * the end stations, so the two rises can differ, for example when a pick lands
 * on a canopy return. The card's summary and the sheet's technical notes then
 * print the picked rise with the same label, reason and rule, all from here;
 * the sheet's language table takes its English text from here as well.
 */

/** The row label. */
export const PICKED_RISE_ITEM = 'Picked endpoints rise';

/** Why the row is there. */
export const PICKED_RISE_REMARK =
  'Height of the picked end point minus the picked start point, as the measurement readout shows it. ' +
  'The station figures are read off the derived surface at the end stations, so the two can differ.';

// ─── The steepest grade over a minimum base: the panel and the sheet print it ───

/** A station: where it is, and its height or null for a gap. */
export interface BaseGradeStation {
  readonly chainage: number;
  readonly height: number | null;
}

/** The steepest grade found, and the stations it runs between. */
export interface BaseGrade {
  /** Signed rise over run. */
  readonly grade: number;
  readonly fromChainage: number;
  readonly toChainage: number;
}

/**
 * The steepest grade between any two sampled stations at least `baseM` apart.
 * Every end station that reaches the base is considered, not only the nearest
 * one, so a rise split by a flat stretch is found over its full run. A pair
 * with a gap station anywhere between them is not used. The grade keeps its
 * sign; on equal steepness the first pair found (lowest start, then nearest
 * end) is kept.
 */
export function steepestGradeOverBase(
  stations: readonly BaseGradeStation[],
  baseM: number,
): BaseGrade | null {
  let best: BaseGrade | null = null;
  for (let i = 0; i < stations.length; i++) {
    const a = stations[i];
    if (a.height == null) continue;
    for (let j = i + 1; j < stations.length; j++) {
      const b = stations[j];
      if (b.height == null) break;
      const run = b.chainage - a.chainage;
      if (run < baseM - 1e-9) continue;
      const grade = (b.height - a.height) / run;
      if (best == null || Math.abs(grade) > Math.abs(best.grade)) {
        best = { grade, fromChainage: a.chainage, toChainage: b.chainage };
      }
    }
  }
  return best;
}

/** Minimum base length for the second max-grade figure, metres. */
export const GRADE_BASE_M = 10;

/** What a single-pair grade is taken over; `span` is the pair's formatted length. */
export function onePairPhrase(span: string | null): string {
  return `Grade over one station pair${span == null ? '' : ` of ${span}`}`;
}

/** Why the single-pair Max grade must be read with care. */
export function maxGradePairRemark(span: string | null): string {
  return `${onePairPhrase(span)}, sensitive to canopy and noise. ` +
    'Neighbouring pairs can read very differently; it is not a measure of buildability.';
}

/** The label of the grade over the base length; `base` is formatted. */
export const maxGradeOverBaseItem = (base: string): string => `Max grade over ${base} or more`;

/** How the grade over the base length is taken. */
export const maxGradeOverBaseRemark = (base: string): string =>
  `Steepest grade between sampled stations at least ${base} apart, ` +
  'with no gap station between them. Less sensitive to single-station noise than the pair figure.';

/**
 * The two rises differ when they are this far apart or more, in metres: one
 * centimetre, the step a rise prints to in metres. Held in metres so the row
 * does not come and go with the unit toggle.
 */
export const PICKED_RISE_DIFFERS_M = 0.01;

/**
 * Whether the row shows: the picked rise is known, and the surface rise is
 * unknown or differs from it by at least {@link PICKED_RISE_DIFFERS_M}. Both
 * are signed, in metres (end minus start).
 */
export function pickedRiseShown(pickedRiseM: number | null | undefined, surfaceRiseM: number | null | undefined): pickedRiseM is number {
  if (pickedRiseM == null || !Number.isFinite(pickedRiseM)) return false;
  if (surfaceRiseM == null || !Number.isFinite(surfaceRiseM)) return true;
  // The small allowance keeps a one-centimetre gap from reading as 0.00999... in binary.
  return Math.abs(pickedRiseM - surfaceRiseM) >= PICKED_RISE_DIFFERS_M - 1e-9;
}

/** One display row of the summary block. */
export interface ProfileSummaryRow {
  readonly label: string;
  readonly value: string;
  /** Why the row is there, printed under its value. */
  readonly note?: string;
}

/**
 * The summary as label/value display rows, honouring the unit system — the
 * single formatting source for the panel block and the PDF so the two can
 * never disagree on a number.
 *
 * `reference` is REQUIRED. It used to be a `datumKnown` boolean defaulting to
 * `true`, which is fail-open in the worst direction: a caller that omitted it
 * got the strongest claim on the page. Resolve it once with
 * `resolveProfileVerticalReference` and pass it in.
 */
/**
 * Which foot the imperial figures use. A US survey foot file differs from the
 * international foot by 2 ppm, so every imperial profile output names it.
 */
export const IMPERIAL_FOOT_SENTENCE = 'Imperial values are in international feet (1 ft = 0.3048 m).';

/** The sentence naming the foot of an imperial profile output. */
export function imperialFootSentence(foot: FootKind = 'intl'): string {
  return foot === 'us' ? 'Imperial values are in US survey feet (1 US ft = 1200/3937 m).' : IMPERIAL_FOOT_SENTENCE;
}

export function profileSummaryRows(
  s: ProfileSummaryData,
  system: DisplayUnits,
  reference: VerticalReference,
  /** The scan's height foot: every imperial figure reads in it. */
  foot: FootKind = 'intl',
  /** The headline's rise between the picked points, metres: a row of its own when it differs from the surface rise. */
  pickedRiseM?: number | null,
): ProfileSummaryRow[] {
  // The two absolute rows are the only ones that need a reference, and they
  // take their word from `heightLabel`: an undeclared datum reads "height
  // (datum unknown)", never "elevation". The numbers are unchanged and still
  // useful — every row above these two is a difference, and a difference never
  // needed the datum, which is why the gain/loss row names no reference at all.
  const heightWord = heightLabel(reference).toLowerCase();
  const len = (m: number | null): string => (m == null ? '—' : formatLength(m, system, foot));
  const elev = (m: number): string => formatElevation(m, system, foot);
  const sta = (m: number): string => formatStation(m, system, foot);
  const rise = (m: number): string =>
    system === 'unverified' ? elev(m) : formatRise(m, system === 'imperial' ? feetPerMetre(foot) : 1, unitLabel(system, foot));
  const extreme = (e: ProfileExtreme | null): string => formatProfileExtreme(e, system, foot);
  const pairSpan = s.steepest == null ? null : elev(s.steepest.toChainage - s.steepest.fromChainage);
  return [
    { label: 'Length', value: len(s.lengthM) },
    {
      label: 'Height gain / loss',
      // Both in one unit at one precision: a metre of gain beside a loss in
      // centimetres reads as two different quantities.
      value:
        s.gainM == null || s.lossM == null
          ? '—'
          : `+${rise(s.gainM)} / −${rise(s.lossM)}`,
    },
    { label: 'Endpoint gradient', value: formatEndpointGradient(s.averageGrade, s.endpointGaps) },
    ...(pickedRiseShown(pickedRiseM, s.endpointRiseM)
      ? [{ label: PICKED_RISE_ITEM, value: `${pickedRiseM < 0 ? '−' : '+'}${rise(Math.abs(pickedRiseM))}`, note: PICKED_RISE_REMARK }]
      : []),
    // The sheet's own wording: a single pair is said to be one, and the
    // figure over the base length sits beside it when the sheet prints it.
    { label: 'Max grade', value: formatGradePercent(s.maxGrade), ...(s.steepest ? { note: maxGradePairRemark(pairSpan) } : {}) },
    {
      label: 'Steepest section',
      value:
        s.steepest == null
          ? '—'
          : `${sta(s.steepest.fromChainage)} → ${sta(s.steepest.toChainage)} ` +
            `(${formatGradePercent(s.steepest.grade)})`,
      ...(s.steepest ? { note: `${onePairPhrase(pairSpan)}.` } : {}),
    },
    ...(s.baseGrade == null ? [] : [{
      label: maxGradeOverBaseItem(elev(GRADE_BASE_M)),
      value:
        `${formatGradePercent(s.baseGrade.grade)} (${sta(s.baseGrade.fromChainage)} → ` +
        `${sta(s.baseGrade.toChainage)}, ${elev(s.baseGrade.toChainage - s.baseGrade.fromChainage)})`,
      note: maxGradeOverBaseRemark(elev(GRADE_BASE_M)),
    }]),
    { label: `Highest ${heightWord}`, value: extreme(s.highest) },
    { label: `Lowest ${heightWord}`, value: extreme(s.lowest) },
    ...(system === 'imperial' ? [{
      label: 'Feet',
      value: foot === 'us' ? 'US survey (1 US ft = 1200/3937 m)' : 'international (1 ft = 0.3048 m)',
    }] : []),
  ];
}

/**
 * One station row of the data table — the SHARED row model behind the CSV
 * export and the in-panel station table (v0.4.5, B5/B6). All fields are
 * pre-formatted strings in the requested unit system; a no-coverage gap is
 * the empty string `''` (the CSV writes it verbatim as an honest blank, the
 * panel renders it as an em dash) — never a fabricated 0.
 */
export interface ProfileStationRow {
  /** Civil station label, e.g. `0+034.50` (metric) / `1+13.45` (imperial). */
  readonly station: string;
  /** Chainage in the system's unit, 2 decimals. */
  readonly chainage: string;
  /** Ground elevation, 3 decimals, or `''` for a gap. */
  readonly elevation: string;
  /** Corridor point count, or `''` for a pre-v0.4.5 series with no counts. */
  readonly points: string;
  /** Grade to the next station in percent, 2 decimals, or `''`. */
  readonly grade: string;
}

/**
 * The station rows for a sampled profile, one per sample, in order. Both the
 * CSV and the in-panel table read THIS — a number a reviewer checks against
 * the export can never disagree with the one on screen.
 */
export function profileStationRows(
  samples: ReadonlyArray<ProfileChartSample>,
  system: DisplayUnits,
  foot: FootKind = 'intl',
): ProfileStationRow[] {
  const k = system === 'imperial' ? feetPerMetre(foot) : 1;
  const rows: ProfileStationRow[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    let grade = '';
    if (i + 1 < samples.length) {
      const b = samples[i + 1];
      const run = b.distance - s.distance;
      if (profileSampleCovered(s) && profileSampleCovered(b) && run > 1e-9) {
        grade = (((b.height - s.height) / run) * 100).toFixed(2);
      }
    }
    rows.push({
      station: formatStation(s.distance, system, foot),
      chainage: (s.distance * k).toFixed(2),
      elevation: profileSampleCovered(s) ? (s.height * k).toFixed(3) : '',
      points: typeof s.count === 'number' && Number.isFinite(s.count) ? String(s.count) : '',
      grade,
    });
  }
  return rows;
}

/**
 * The height column's name for a reference, as a spreadsheet-safe token.
 *
 * A machine reader keys on this string, so it is a stable identifier rather
 * than a rendering of {@link heightLabel} — but it draws the same distinction:
 * only an orthometric reference is named `elevation`, and an undeclared datum
 * says so in the column name rather than borrowing one.
 */
function heightColumnToken(reference: VerticalReference): string {
  switch (reference) {
    case 'orthometric':
      return 'elevation';
    case 'ellipsoidal':
      return 'ellipsoidal_height';
    case 'depth':
      return 'depth';
    case 'local':
      return 'local_height';
    case 'unknown':
      return 'height_datum_unknown';
  }
}

/**
 * Build the profile station CSV — the data export the PDF-only station table
 * left missing. One row per station: civil station label, chainage, ground
 * height, the corridor point count behind the estimate (blank for samples
 * recorded before v0.4.5 stored counts), and the grade to the next station.
 * Gap stations keep their row with elevation/grade blank — the row count
 * always matches the sample count so downstream joins line up.
 *
 * Headers carry the unit (`_m`, `_ft`, `_usft`) so a spreadsheet never has to guess,
 * and the height column carries its REFERENCE for the same reason — a machine
 * reader must not have to assume `elevation_m` meant a sea-level datum.
 * Values are converted to that unit; grade is dimensionless percent. Row
 * content comes from `profileStationRows` — the same model the in-panel
 * station table renders. `reference` is required, for the same fail-open
 * reason as {@link profileSummaryRows}.
 */
/**
 * Why a profile CSV cannot be written, or null when it can. On a geographic CRS
 * the chainage is in degrees, and a `chainage_m` column would label degrees as
 * metres, so the export is refused with the same notice the panel shows. The
 * geographic refusal travels on the measurement's trust reasons, and the
 * caller passes the active CRS's geographic flag too.
 */
export function profileCsvRefusal(
  s: { readonly trust?: { readonly reasons: readonly string[] }; readonly value?: string },
  geographicCrs: boolean | undefined,
  verticalRefused?: boolean,
): string | null {
  // Either source is enough. A summary without trust proves nothing about the
  // frame, so the active CRS is checked as well rather than trusting absence.
  const geographic = geographicCrs === true || s.trust?.reasons.includes(GEOGRAPHIC_CRS_MEASURE_NOTICE) === true;
  if (geographic) return GEOGRAPHIC_CRS_MEASURE_NOTICE;
  // A frame with no local vertical refuses the profile's elevations too; the
  // live grade carries that reason on the trust record.
  // The live flag counts as well as the trust record, as for the geographic case.
  const fromTrust = s.trust?.reasons.find((r) => r.includes(VERTICAL_NOT_AVAILABLE) || r.includes(VERTICAL_SCALE_NOT_AVAILABLE));
  if (fromTrust) return fromTrust;
  // An unreadable vertical unit refuses the row itself; its value says why.
  if (s.value === VERTICAL_SCALE_NOT_AVAILABLE) return `Profile elevations ${VERTICAL_SCALE_NOT_AVAILABLE}.`;
  return verticalRefused === true ? `Profile elevations ${VERTICAL_NOT_AVAILABLE}.` : null;
}

export function buildProfileCsv(
  samples: ReadonlyArray<ProfileChartSample>,
  system: DisplayUnits,
  reference: VerticalReference,
  coverageNote?: string | null,
  reduction?: SourceReduction | null,
  foot: FootKind = 'intl',
  fileRead?: ProfileFileRead | null,
  /** True when the stations were sampled from the loaded part of a stream. */
  residentOnly?: boolean,
): string {
  const unit = system === 'imperial' && foot === 'us' ? 'usft' : unitToken(system);
  // An unearned reference renames the column; it must NOT blank it. A blank
  // already means "the corridor saw no points here", and spending that signal
  // on a different problem would trade one silent wrong answer for another.
  const heightCol = `${heightColumnToken(reference)}_${unit}`;
  // A truncated source gets one leading comment line; a complete read is
  // byte-identical to before.
  const note = coverageNote?.trim().replace(/[\r\n]+/g, ' ');
  const lines: string[] = [
    ...(note ? [`# ${note}. Profile sampled from the points read.`] : []),
    ...(fileRead ? [`# ${describeFileRead(fileRead)}. Read ${fileReadTime(fileRead)}.`] : []),
    ...(residentOnly && !fileRead ? ['# Sampled from streaming-resident points only. May refine as more data loads.'] : []),
    // A reduced sample is not the file: the percentile is over the sample.
    ...(reduction ? [`# ${describeSampleBasis(reduction)}. ${describeSampleCaveat(reduction)}`] : []),
    // A US survey foot file differs from the international foot by 2 ppm, so the foot is named.
    ...(system === 'imperial' ? [`# ${imperialFootSentence(foot)}`] : []),
    `station,chainage_${unit},${heightCol},points,grade_to_next_pct`,
  ];
  for (const r of profileStationRows(samples, system, foot)) {
    lines.push(`${r.station},${r.chainage},${r.elevation},${r.points},${r.grade}`);
  }
  return lines.join('\n') + '\n';
}
