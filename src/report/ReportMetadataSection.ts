/**
 * ReportMetadataSection.ts
 *
 * Builds the dataset-summary row list the metadata section renders.
 * Pure data — takes a typed `MetadataInputs` (the report engine's view
 * of the live scan) and returns the formatted `ReportDatasetRow[]` the
 * renderer lays out as a label / value table.
 *
 * Tests pin: the row order, the formatted units, the optional rows
 * (CRS only when known, etc.).
 */

import { creditLines } from '../model/sourceCredit';
import { BOUNDING_BOX_ESTIMATE } from '../analysis/streamingExtentRows';
import type { ReportDatasetRow, ReportTerrainSummary } from './types';
import { HEIGHT_INCLUDES_NOISE_SUFFIX, HEIGHT_UNIT_GAP_SUFFIX, type HeightUnitGap } from '../geo/height';
import { CLASS_ORIGIN_UNKNOWN_TEXT, CLASSES_EDITED_IN_VIEWER_TEXT, CLEARED_CLASS_NOTE } from '../export/clearedClassNote';
import { sourceSha256Text, type ExportDigests } from '../science/exportDigestRecord';
import { crsSourceSentence } from '../science/crsOrigin';
import { heightsInPhrase, linearUnitName } from '../units/units';
import { readFromArchiveText } from '../io/archiveSource';

/** What `buildDatasetSummary` needs to know about the scan. */
export interface MetadataInputs {
  readonly fileName: string;
  /** Name of the ZIP the scan was read from, when it was opened from inside one. */
  readonly sourceArchive?: string;
  readonly format: 'COPC' | 'EPT' | 'LAS' | 'LAZ' | 'PLY' | 'E57' | 'PCD' | 'PTX' | 'PTS' | 'OBJ' | 'GLTF' | 'XYZ' | (string & {});
  readonly sourcePointCount: number | null;
  /** Bounds in metres: width × depth × height. Pass NaN when unknown. */
  readonly width: number;
  readonly depth: number;
  /** Height in metres, or in source units when {@link heightUnitGap} is set. */
  readonly height: number;
  /**
   * Set when the horizontal unit is confirmed but the height is not in metres:
   * the vertical unit is not declared, or the declared one is invalid. The
   * Height row then prints the source span with the same words as the
   * on-screen Scan Report. Absent means the height is in the extents' unit.
   */
  readonly heightUnitGap?: HeightUnitGap;
  /** Noise classes 7 or 18 sit inside the extent, so the Height row says so like the on-screen Scan Report. */
  readonly heightIncludesNoise?: boolean;
  /**
   * Lowest and highest elevation of the points, in the source frame and in
   * Height's unit (metres, or source units when Height is). Absent: no rows.
   */
  readonly elevationRange?: { readonly min: number; readonly max: number };
  /** What the elevation range is taken over when not every point, e.g. "display sample". */
  readonly elevationBasis?: string;
  /** Source point density in pts/m² on the XY footprint. NaN when unknown. */
  readonly density: number;
  readonly hasRgb: boolean;
  readonly hasIntensity: boolean;
  readonly hasClassification: boolean;
  /**
   * Share of points carrying ASPRS code 0 (Created) or 1 (Unclassified) — the
   * same rule as `render/class/classificationCoverage`. Absent when the channel
   * is missing or the share cannot be counted (streaming), in which case the
   * row states presence only.
   */
  readonly unclassifiedFraction?: number;
  /** `unclassifiedFraction` was counted on the display sample, not the file. */
  readonly unclassifiedOfDisplaySample?: boolean;
  /**
   * What `unclassifiedFraction` is a share of, in plain words (e.g. "an even
   * sample of 8,786,971 points"). Wins over `unclassifiedOfDisplaySample`.
   */
  readonly unclassifiedBasis?: string;
  /** The classification was derived in the viewer (heuristic), not supplied. */
  readonly classificationDerived?: boolean;
  /** The source classes were cleared in the viewer. */
  readonly classificationCleared?: boolean;
  /** Source codes of unknown origin: an earlier OpenLiDARViewer build changed them. */
  readonly classificationOriginUnknown?: boolean;
  /** The producer's classes, edited by hand in the viewer (this session or an earlier one). */
  readonly classificationHandEdited?: boolean;
  /** `methodRegistry` id@version of the classifier behind derived codes. */
  readonly classificationMethod?: string;
  /** CRS label + linear unit when the source carries projection metadata. */
  readonly crsName?: string;
  readonly crsUnit?: string;
  /** The heights' unit, set only when it differs from `crsUnit`. */
  readonly crsVerticalUnit?: string;
  /** Source-file digest and CRS origin; absent rows when the caller resolved none. */
  readonly digests?: ExportDigests;
  /**
   * Whether the extent figures above are in confirmed metres. Absent (or
   * `'confirmed'`) means `width`/`depth`/`height` are metres and `density` is
   * pts·m⁻² — the summary is byte-identical to the pre-feature output. When
   * `'unknown'`, the CRS declares no real linear unit: `width`/`depth`/`height`
   * are RAW SOURCE-UNIT spans and `density` is NaN, so the summary prints the
   * extents with a "source units" suffix, omits the density row, and adds a
   * visible "units unconfirmed" warning rather than stamping metres on feet /
   * degrees. Set by `footprintToMetadataExtent` behind the `isLinearUnitKnown`
   * gate.
   */
  readonly extentUnitStatus?: 'confirmed' | 'unknown';
  /**
   * With `extentUnitStatus: 'unknown'`: why a frame whose unit is known is
   * still not ground metres (Web Mercator, geocentric). Printed in the Units row.
   */
  readonly extentUnitRefusal?: string;
  /**
   * Why the scan's up axis is not resolved (glTF under a CRS), so the depth,
   * height, density and elevation range are not stated. The summary prints it
   * in place of those figures.
   */
  readonly upAxisRefusal?: string;
  /**
   * Active class-filter scope stamp — e.g. `"Ground + Building · 2 of 5
   * classes"`. Present ONLY while a class filter narrows the live view at
   * export time. When set, the dataset-summary table prepends an honesty row
   * disclosing the filter and warning that the figures below remain
   * full-cloud (the PDF's own figures are not re-derived per visible class —
   * the row makes that explicit rather than presenting filter-affected-looking
   * numbers silently). Absent / empty for an unfiltered export, in which case
   * the row list is byte-identical to the pre-feature output.
   */
  readonly classScopeNote?: string;
  /**
   * Coverage note for a truncated source file, e.g. `"Truncated: 4 of 2,601
   * points read"`. When set, `sourcePointCount` is the count read, the Points
   * row states it against `declaredPointCount`, and a Coverage row says the
   * density and extents come from the points read. Absent for a complete read.
   */
  readonly coverageNote?: string;
  /** Which points the analysed figures read, e.g. "Point basis: display sample (n of N points)". */
  readonly pointBasis?: string;
  /** The header's declared total, stated beside the read count when truncated. */
  readonly declaredPointCount?: number;
  /**
   * Streaming-preview accounting for COPC / EPT scans. When the report is
   * generated mid-stream, every figure in the PDF describes the FULL source
   * cloud, but only a resident subset has actually been decoded into memory.
   * This optional block lets the dataset summary disclose how much of the
   * cloud was loaded at export time — an honesty row so a reader does not
   * assume the whole cloud was inspected. Absent for fully-static formats
   * (LAS / PLY / E57 / …), where every point is resident by definition.
   */
  readonly streamingResident?: {
    /** Points decoded + resident in the viewer at export time. */
    readonly points: number;
    /** Resident octree nodes at export time. */
    readonly nodes: number;
    /** Total known octree nodes in the hierarchy. */
    readonly totalNodes: number;
  };
}

/**
 * Format a raw source-unit extent — used when the CRS declares no real linear
 * unit. No km/m/cm scaling and no "m" label: the magnitude's unit is unknown,
 * so the value is shown verbatim with an explicit "(source units)" suffix.
 */
function formatSourceUnits(n: number): string {
  if (!Number.isFinite(n)) return 'unknown';
  return `${n.toFixed(1)} (source units)`;
}

/**
 * The resident share as whole percent. Rounded, but a partial load never reads
 * "100" and a started one never "0": 99.6% is "99", 0.3% is "<1".
 */
export function loadedPercent(resident: number, total: number): string {
  if (resident >= total) return '100';
  const share = (resident / total) * 100;
  if (share < 0.5) return '<1';
  return String(Math.min(99, Math.round(share)));
}

/**
 * Width and Depth share one unit, chosen from the largest metre dimension.
 * Formatting each independently let a 1000 m depth cross the km threshold while
 * its 922 m sibling stayed in metres, so the report read "922.0 m / 1.00 km"
 * for one box while the on-screen Scan Report showed 1000.0 m for the same
 * depth. Height joins that unit when it is in metres too, so the three figures
 * stay comparable by eye.
 *
 * Height has its own unit. When the vertical unit is not declared, or the
 * declared one is invalid, the height is a source-unit span: it takes no part
 * in the km/m/cm choice and prints with the on-screen Scan Report's words.
 */
export function extentRows(inputs: {
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly unitKnown: boolean;
  /** Why the height is not in metres; absent when it is. Ignored when `unitKnown` is false. */
  readonly heightUnit?: HeightUnitGap;
  /** Append the noise-class qualifier to the Height value. */
  readonly includesNoise?: boolean;
  /** Source-frame Min/Max elevation in Height's unit; rows follow Height when set. */
  readonly elevation?: { readonly min: number; readonly max: number };
  /** Named in the elevation labels when the range is not over every point. */
  readonly elevationBasis?: string;
}): Array<{ label: string; value: string }> {
  const noise = inputs.includesNoise ? HEIGHT_INCLUDES_NOISE_SUFFIX : '';
  // Elevations are absolute values, so they keep centimetres whatever unit the
  // spans above settle on, and they share Height's unit and noise note.
  const elevationRows = (unit: (v: number) => string): Array<{ label: string; value: string }> => {
    const e = inputs.elevation;
    if (!e || !Number.isFinite(e.min) || !Number.isFinite(e.max)) return [];
    const basis = inputs.elevationBasis ? ` (${inputs.elevationBasis})` : '';
    return [
      { label: `Min elevation${basis}`, value: unit(e.min) + noise },
      { label: `Max elevation${basis}`, value: unit(e.max) + noise },
    ];
  };
  // The plan extent is read from the same points as the elevation range.
  const extent = inputs.elevationBasis ? ` (${inputs.elevationBasis})` : '';
  if (!inputs.unitKnown) {
    return [
      { label: `Width${extent}`, value: formatSourceUnits(inputs.width) },
      { label: `Depth${extent}`, value: formatSourceUnits(inputs.depth) },
      { label: `Height${extent}`, value: formatSourceUnits(inputs.height) + noise },
      ...elevationRows((v) => `${v.toFixed(2)} (source units)`),
    ];
  }
  const gap = inputs.heightUnit;
  const metric = gap === undefined
    ? [inputs.width, inputs.depth, inputs.height]
    : [inputs.width, inputs.depth];
  const scale = sharedMetricScale(metric);
  const fmt = (v: number): string =>
    Number.isFinite(v) ? `${(v / scale.div).toFixed(scale.dp)} ${scale.unit}` : 'unknown';
  const h = inputs.height;
  return [
    { label: `Width${extent}`, value: fmt(inputs.width) },
    { label: `Depth${extent}`, value: fmt(inputs.depth) },
    {
      label: `Height${extent}`,
      value: (gap === undefined
        ? fmt(h)
        : Number.isFinite(h) ? `${h.toFixed(1)}${HEIGHT_UNIT_GAP_SUFFIX[gap]}` : 'unknown') + (Number.isFinite(h) ? noise : ''),
    },
    ...elevationRows((v) => (gap === undefined ? `${v.toFixed(2)} m` : `${v.toFixed(2)}${HEIGHT_UNIT_GAP_SUFFIX[gap]}`)),
  ];
}

/** One km / m / cm scale and decimal count for a group of metre values. */
function sharedMetricScale(dims: readonly number[]): { div: number; unit: string; dp: number } {
  const finite = dims.filter((d) => Number.isFinite(d));
  const largest = finite.length > 0 ? Math.max(...finite) : Number.NaN;
  // One scale for the whole group, picked from the largest dimension. km starts
  // at 10 km, not 1 km: a 1 km survey tile reads 1000.0 m on screen, and the
  // report must not render that same depth as 1.00 km.
  const base = !Number.isFinite(largest)
    ? { div: 1, unit: 'm' }
    : largest >= 10_000
      ? { div: 1000, unit: 'km' }
      : largest >= 1
        ? { div: 1, unit: 'm' }
        : { div: 0.01, unit: 'cm' };
  // Decimals come from the SMALLEST side, so a thin box does not round its own
  // thickness away once every side shares one unit: a 2500 x 78.8 x 0.05 m box
  // reads 0.050 m, not 0.1 m.
  const smallest = finite.filter((d) => d > 0).reduce((a, b) => Math.min(a, b), Infinity);
  const scaledSmall = Number.isFinite(smallest) ? smallest / base.div : Number.NaN;
  const dp = !Number.isFinite(scaledSmall) || scaledSmall >= 10
    ? 1
    : Math.min(3, Math.max(1, Math.ceil(-Math.log10(scaledSmall)) + 1));
  return { ...base, dp };
}

/** Pretty-format an integer point count with locale separators. */
function formatInt(n: number): string {
  if (!Number.isFinite(n)) return 'unknown';
  return n.toLocaleString('en-US');
}

/** Compact point count — "15.7M" / "4.2M" / "950K" / "420". Mirrors the live panel. */
function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return 'unknown';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${Math.round(n)}`;
}

/**
 * "Yes" alone states presence, which a reader takes for a classified cloud.
 * When the share of ASPRS 0/1 codes is known it is printed next to presence,
 * and a viewer-derived classification says so, so the row states what the
 * on-screen scan report states.
 */
function classificationValue(inputs: MetadataInputs): string {
  if (!inputs.hasClassification) return 'No';
  const parts: string[] = [];
  if (inputs.classificationCleared) parts.push(CLEARED_CLASS_NOTE);
  if (inputs.classificationOriginUnknown) parts.push(`origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT})`);
  else if (inputs.classificationHandEdited) parts.push(CLASSES_EDITED_IN_VIEWER_TEXT);
  if (inputs.classificationDerived) {
    parts.push(`derived by the viewer (heuristic${inputs.classificationMethod ? `, ${inputs.classificationMethod}` : ''})`);
  }
  const u = inputs.unclassifiedFraction;
  if (u !== undefined && Number.isFinite(u)) {
    if (u <= 0) {
      parts.push('every point carries a class');
    } else {
      const scope = inputs.unclassifiedBasis
        ? `, of ${inputs.unclassifiedBasis}`
        : inputs.unclassifiedOfDisplaySample ? ', of display sample' : '';
      parts.push(`${(u * 100).toFixed(1)} % ASPRS code 0/1 (unclassified${scope})`);
    }
  }
  return parts.length > 0 ? `Yes: ${parts.join('; ')}` : 'Yes';
}

/**
 * Build the ordered row list for the dataset-summary section.
 * Each row is `{ label, value }`. Order: identity → counts → extents →
 * capabilities → projection. Optional rows (CRS) appear only when known.
 */
export function buildDatasetSummary(inputs: MetadataInputs): readonly ReportDatasetRow[] {
  const rows: ReportDatasetRow[] = [];
  // Class-filter honesty row — prepended so it reads before the figures it
  // qualifies. Present only while a filter is active; an unfiltered export
  // omits it entirely, keeping the row list byte-identical to before.
  const coverage = inputs.coverageNote?.trim();
  const scopeNote = inputs.classScopeNote?.trim();
  if (scopeNote) {
    rows.push({
      label: 'Class filter',
      value: `${scopeNote}: figures below are full-cloud`,
    });
  }
  rows.push(
    { label: 'File',   value: readFromArchiveText(inputs.fileName, inputs.sourceArchive) },
    ...creditLines(inputs.digests?.credits).map((value) => ({ label: 'Source credit', value })),
    { label: 'Format', value: inputs.format },
    {
      label: 'Points',
      // Unknown, not zero: a source that cannot state its total has not
      // stated that it is empty.
      value: inputs.sourcePointCount === null
        ? 'Unknown from source metadata'
        : coverage && inputs.declaredPointCount != null
          ? `${formatInt(inputs.sourcePointCount)} read of ${formatInt(inputs.declaredPointCount)} declared`
          : formatInt(inputs.sourcePointCount),
    },
  );
  const basis = inputs.pointBasis?.trim();
  if (basis) rows.push({ label: 'Point basis', value: basis.replace(/^Point basis: /, '') });
  if (coverage) {
    rows.push({
      label: 'Coverage',
      value: `${coverage}. Density and extents are from the points read.`,
    });
  }
  // Streaming-preview disclosure — for a COPC / EPT scan exported mid-stream,
  // surface how much of the cloud is actually resident. Reads directly below
  // the full-cloud "Points" total so the relationship is unambiguous, and
  // tells the reviewer the figures reflect a partial preview, not the full
  // decode. Omitted entirely for static formats (every point resident).
  const sr = inputs.streamingResident;
  if (sr && Number.isFinite(sr.points) && sr.points > 0) {
    const total = inputs.sourcePointCount;
    const pct =
      total !== null && Number.isFinite(total) && total > 0 ? loadedPercent(sr.points, total) : null;
    const nodePart =
      Number.isFinite(sr.totalNodes) && sr.totalNodes > 0
        ? ` · ${sr.nodes}/${sr.totalNodes} nodes`
        : '';
    const pctPart = pct !== null ? ` (${pct}%${nodePart})` : '';
    rows.push({
      label: 'Loaded',
      value:
        total === null
          ? `${formatCompactCount(sr.points)} resident, source total unknown: streaming preview`
          : `${formatCompactCount(sr.points)} of ${formatCompactCount(total)} pts${pctPart}: streaming preview`,
    });
  }
  // FAIL CLOSED on an unconfirmed linear unit. When the CRS declares no real
  // linear unit the extents are raw source-unit spans, not metres — a warning
  // row discloses that, the extents carry a "(source units)" suffix instead of
  // "m", and the density row is omitted (density is NaN, caught below). A
  // confirmed unit (or the absent default) is byte-identical to before.
  const unitsUnconfirmed = inputs.extentUnitStatus === 'unknown';
  if (unitsUnconfirmed) {
    rows.push({
      label: 'Units',
      value: inputs.extentUnitRefusal
        ? `Not ground metres. ${inputs.extentUnitRefusal} Extents are in source units.`
        : 'Unit not confirmed. Extents are in source units.',
    });
  }
  rows.push(
    ...extentRows({
      width: inputs.width,
      depth: inputs.depth,
      height: inputs.height,
      unitKnown: !unitsUnconfirmed,
      ...(inputs.heightIncludesNoise ? { includesNoise: true } : {}),
      ...(inputs.heightUnitGap ? { heightUnit: inputs.heightUnitGap } : {}),
      ...(inputs.elevationRange ? { elevation: inputs.elevationRange } : {}),
      ...(inputs.elevationBasis ? { elevationBasis: inputs.elevationBasis } : {}),
    }),
  );
  if (inputs.upAxisRefusal) {
    rows.push({ label: 'Up axis', value: inputs.upAxisRefusal });
  }
  if (Number.isFinite(inputs.density) && inputs.density > 0) {
    // One decimal — same as the Inspection-summary finding and the on-screen
    // panel. Integer rounding printed 2.586 as "3", disagreeing with them.
    // Count over the axis-aligned bounding box, as the panel's row says.
    rows.push({ label: 'Density', value: `${inputs.density.toFixed(1)} pts/m² ${BOUNDING_BOX_ESTIMATE}` });
  }
  rows.push(
    { label: 'RGB',            value: inputs.hasRgb ? 'Yes' : 'No' },
    { label: 'Intensity',      value: inputs.hasIntensity ? 'Yes' : 'No' },
    { label: 'Classification', value: classificationValue(inputs) },
  );
  if (inputs.crsName) {
    rows.push({ label: 'CRS',   value: inputs.crsName });
  }
  // The dedicated "Units — Unconfirmed …" warning above already states the unit
  // status, so skip the redundant `crsUnit` row (which would read "unknown").
  if (!unitsUnconfirmed && inputs.crsUnit) {
    const heights = inputs.crsVerticalUnit ? `; ${heightsInPhrase(inputs.crsVerticalUnit)}` : '';
    rows.push({ label: 'Units', value: `${linearUnitName(inputs.crsUnit)}${heights}` });
  }
  if (inputs.digests) {
    const o = inputs.digests.crsOrigin;
    rows.push(
      { label: 'Source SHA-256', value: sourceSha256Text(inputs.digests) },
      { label: 'CRS origin', value: crsSourceSentence(o) },
    );
  }
  return rows;
}

/** The terrain figures the Technical Report states, read off the analysis. */
export interface TerrainSummaryFacts {
  /** Hold-out RMSEz in metres; null when the vertical scale did not resolve. */
  readonly rmseZM: number | null;
  /** Highest minus lowest ground cell, metres; null when not in metres. */
  readonly reliefM: number | null;
  /** Measured cells over covered cells, 0 to 1; null when nothing is covered. */
  readonly measuredOfCovered: number | null;
  /**
   * Points the ground surface rests on. On a scan with source ground classes
   * this is the class 2 points among those read, not every point read.
   */
  readonly analysedPointCount: number;
  /**
   * The analysed-basis sentence the map sheet and DEM package print, when the
   * run recorded one. The Basis row states it so the exports agree.
   */
  readonly analysedBasisLine?: string;
  /** Points loaded for the scan, and the total the file declares. */
  readonly loadedPointCount?: number;
  readonly declaredPointCount?: number;
}

/**
 * The Technical Report's Terrain analysis section. Plain labels: the RMSEz is
 * an internal hold-out on the analysed ground points, not a checkpoint test,
 * and the basis says which points were read.
 */
export function buildTerrainSummary(f: TerrainSummaryFacts): ReportTerrainSummary {
  const fmt = (n: number): string => n.toLocaleString('en-US');
  const loaded = f.loadedPointCount;
  const declared = f.declaredPointCount;
  const sample = loaded !== undefined && declared !== undefined && declared > loaded
    ? `, from the loaded display sample (${fmt(loaded)} of ${fmt(declared)} points)`
    : '';
  const rows: ReportDatasetRow[] = [
    {
      label: 'RMSEz (internal hold-out)',
      value: f.rmseZM != null && Number.isFinite(f.rmseZM) ? `${f.rmseZM.toFixed(2)} m` : 'not stated: vertical unit not resolved',
    },
    {
      label: 'Bare-earth relief',
      value: f.reliefM != null && Number.isFinite(f.reliefM) ? `${f.reliefM.toFixed(2)} m` : 'not stated: vertical unit not resolved',
    },
    {
      label: 'Measured ground cells',
      value: f.measuredOfCovered != null ? `${Math.round(f.measuredOfCovered * 100)} % of covered cells` : 'none',
    },
    ...(f.analysedBasisLine
      ? [
        { label: 'Basis', value: `${f.analysedBasisLine.charAt(0).toUpperCase()}${f.analysedBasisLine.slice(1)}` },
        { label: 'Surface points', value: `${fmt(f.analysedPointCount)} ground points` },
      ]
      : [{ label: 'Basis', value: `${fmt(f.analysedPointCount)} points analysed${sample}` }]),
  ];
  return {
    note:
      'From the terrain analysis run in this session. RMSEz is an internal hold-out on the analysed ground '
      + 'points, not a check against independent ground control. Relief is the highest minus the lowest ground cell.',
    rows,
  };
}
