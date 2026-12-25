/**
 * units.ts
 *
 * Compile-time unit safety for the measurement and CRS boundaries. A recurring
 * class of bug in this codebase has been mixing a raw source-unit coordinate
 * (US survey feet, an ungeoreferenced local unit) with a value the rest of the
 * app treats as metres. The numbers are both `number`, so the compiler never
 * caught it; the fixes were all runtime (native→metres reconciliation in the
 * lasso toast, the scan report, the export path).
 *
 * These branded types make that mistake a type error instead. A `Metres` and a
 * `SourceUnits` are both a `number` at runtime (zero cost), but the compiler
 * refuses to pass one where the other is required. Conversion is explicit and
 * one-directional through the named helpers, so every unit change is visible in
 * the source.
 *
 * Pure, deterministic, no dependencies. Runtime behaviour is identical to the
 * bare numbers; the whole value is at compile time.
 */

declare const unitBrand: unique symbol;
type Branded<B extends string> = number & { readonly [unitBrand]: B };

/** A length in metres — the app's canonical linear unit. */
export type Metres = Branded<'Metres'>;
/** A length in international feet (1 ft = 0.3048 m exactly). */
export type Feet = Branded<'Feet'>;
/** A length in the source file's own linear unit, before any conversion. */
export type SourceUnits = Branded<'SourceUnits'>;
/** An angle in degrees. */
export type Degrees = Branded<'Degrees'>;
/** An angle in radians. */
export type Radians = Branded<'Radians'>;
/** An area in square metres. */
export type SqMetres = Branded<'SqMetres'>;
/** A volume in cubic metres. */
export type CubicMetres = Branded<'CubicMetres'>;

/**
 * Reject a non-finite value at the point a unit is asserted. A NaN / Infinity
 * measurement is never valid physical data; catching it at construction turns a
 * silent poison value (that propagates through every downstream computation) into
 * a loud error at its source.
 */
function finite(n: number): number {
  if (!Number.isFinite(n)) throw new RangeError(`unit value must be finite, got ${n}`);
  return n;
}

// ── Constructors. Assert the unit of a raw number at the point it is known. ──
export const metres = (n: number): Metres => finite(n) as Metres;
export const feet = (n: number): Feet => finite(n) as Feet;
export const sourceUnits = (n: number): SourceUnits => finite(n) as SourceUnits;
export const degrees = (n: number): Degrees => finite(n) as Degrees;
export const radians = (n: number): Radians => finite(n) as Radians;
export const sqMetres = (n: number): SqMetres => finite(n) as SqMetres;
export const cubicMetres = (n: number): CubicMetres => finite(n) as CubicMetres;

/** Drop the brand to hand a plain number to formatting / rendering / IO. */
export const raw = (v: Branded<string>): number => v;

// ── Exact conversion factors. ────────────────────────────────────────────────
/** International foot: 1 ft = 0.3048 m exactly. */
const M_PER_FT = 0.3048;
/** US survey foot: 1 ft = 1200/3937 m exactly (differs from intl foot by ~2 ppm). */
const M_PER_US_FT = 1200 / 3937;
const DEG_PER_RAD = 180 / Math.PI;

// ── Linear conversions. ──────────────────────────────────────────────────────
export const feetToMetres = (ft: Feet): Metres => metres(raw(ft) * M_PER_FT);
export const metresToFeet = (m: Metres): Feet => feet(raw(m) / M_PER_FT);

/**
 * Convert a source-unit length to metres using the CRS's own factor. This is
 * the honest boundary: the factor comes from the file's linear-unit definition
 * (LAS GeoKey / WKT), NOT a guess. When the unit is unknown the caller passes
 * `1` and must NOT then present the result as metres — see the CRS docs.
 */
export const sourceToMetres = (v: SourceUnits, unitToMetres: number): Metres =>
  metres(raw(v) * unitToMetres);

/** US-survey-foot helper, kept separate so the ~2 ppm difference is explicit. */
export const usSurveyFeetToMetres = (ft: number): Metres => metres(ft * M_PER_US_FT);

/**
 * A source frame's linear-unit scale, as a DISCRIMINATED union so an unknown
 * unit can never be silently treated as metres. When the CRS names its linear
 * unit we carry the exact metres-per-unit factor; when it does not, the scale is
 * explicitly `unknown` and no metre value can be produced from it.
 */
export type LinearUnitScale =
  | { readonly known: true; readonly metresPerUnit: number }
  | { readonly known: false };

export const knownUnit = (metresPerUnit: number): LinearUnitScale => {
  // Enforce the invariant at the constructor rather than trusting callers: a
  // known unit scale must be finite and strictly positive. NaN/Infinity/0/-1
  // are not "known" scales — refuse them so a bad scale can never masquerade as
  // a valid conversion factor.
  if (!Number.isFinite(metresPerUnit) || metresPerUnit <= 0) {
    throw new RangeError(
      `knownUnit: metresPerUnit must be finite and > 0, received ${metresPerUnit}`,
    );
  }
  return { known: true, metresPerUnit };
};
export const unknownUnit = (): LinearUnitScale => ({ known: false });

/**
 * Human display label for a metres-per-unit scale: 'm' at unity, 'ft' at either
 * the international (0.3048) or US-survey (1200/3937) foot, else 'units'. Used to
 * label source-unit numbers honestly (a foot interval must read "ft", never "m")
 * without threading a separate name field alongside the numeric scale.
 */
export function verticalUnitLabel(metresPerUnit: number): 'm' | 'ft' | 'units' {
  if (!Number.isFinite(metresPerUnit) || metresPerUnit <= 0) return 'units';
  if (Math.abs(metresPerUnit - 1) < 1e-6) return 'm';
  if (Math.abs(metresPerUnit - M_PER_FT) < 1e-4 || Math.abs(metresPerUnit - M_PER_US_FT) < 1e-4) {
    return 'ft';
  }
  return 'units';
}

/** As {@link verticalUnitLabel}, with the US survey foot by its own symbol: what a record states, as the two feet differ by 2 parts per million. */
export function verticalUnitSymbol(metresPerUnit: number): 'm' | 'ft' | 'US ft' | 'units' {
  return Math.abs(metresPerUnit - M_PER_US_FT) < 1e-9 ? 'US ft' : verticalUnitLabel(metresPerUnit);
}

/**
 * Convert a source-unit length to metres ONLY when the unit is known. Returns
 * `null` for an unknown unit, so the caller is forced to handle it (show source
 * units, refuse a metric claim) rather than receiving a `Metres` it would
 * present as if it were real metres. This is the type-level guard against the
 * "unknown unit branded as metres" bug.
 */
export function toMetresIfKnown(v: SourceUnits, scale: LinearUnitScale): Metres | null {
  return scale.known ? metres(raw(v) * scale.metresPerUnit) : null;
}

/**
 * The name of a linear-unit code for report text: "US survey foot (1200/3937 m)"
 * for `us-survey-foot`, "international foot (0.3048 m)" for `foot`. `metre`
 * and `unknown` read as themselves; any other text passes through unchanged.
 */
export function linearUnitName(unit: string): string {
  switch (unit) {
    case 'us-survey-foot': return 'US survey foot (1200/3937 m)';
    case 'foot': return 'international foot (0.3048 m)';
    default: return unit;
  }
}

/**
 * The report phrase for heights held in another unit than the grid: "heights
 * in metres", "heights in US survey feet (1200/3937 m)".
 */
export function heightsInPhrase(unit: string): string {
  const plural: Record<string, string> = {
    metre: 'metres',
    foot: 'international feet (0.3048 m)',
    'us-survey-foot': 'US survey feet (1200/3937 m)',
  };
  return `heights in ${plural[unit] ?? unit}`;
}

/**
 * Median nearest-neighbour spacing in horizontal source units for a scan whose
 * heights are in another unit (a US survey foot grid with metre heights). The
 * probe points are gathered with the estimator's own stride (every n/2000th)
 * and each height times `zScale` (vertical metres-per-unit over horizontal),
 * so the 3-D distance is in one unit. The third coordinate is the height, so
 * a caller passes a `zScale` other than 1 only for a layer whose up axis is Z.
 * Memoised per buffer, scale and declared total; 0 when nothing is measured.
 */
export function spacingInHorizontalUnits(
  xyz: Float32Array,
  declaredPointCount: number | null | undefined,
  zScale: number,
  estimate: (probe: number[], p: { probeSamples: number; sourcePointCount: number }) => number,
): number {
  const declared = Number.isFinite(declaredPointCount) && (declaredPointCount as number) > 0 ? Math.floor(declaredPointCount as number) : 0;
  const hit = spacingMemo.get(xyz);
  if (hit && hit.zScale === zScale && hit.declared === declared) return hit.value;
  const n = Math.floor(xyz.length / 3);
  const stride = Math.max(1, Math.floor(n / Math.min(n, 2000)));
  const probe: number[] = [];
  for (let i = 0; n >= 4 && i < n; i += stride) probe.push(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2] * zScale);
  const value = probe.length > 0 && Number.isFinite(zScale) && zScale > 0
    ? estimate(probe, { probeSamples: probe.length / 3, sourcePointCount: Math.max(n, declared) })
    : 0;
  spacingMemo.set(xyz, { zScale, declared, value });
  return value;
}
const spacingMemo = new WeakMap<Float32Array, { zScale: number; declared: number; value: number }>();

// ── Angular conversions. ─────────────────────────────────────────────────────
export const radToDeg = (r: Radians): Degrees => degrees(raw(r) * DEG_PER_RAD);
export const degToRad = (d: Degrees): Radians => radians(raw(d) / DEG_PER_RAD);

// ── Display labels for values carried in a source frame's OWN unit. ──────────
/**
 * Horizontal-unit label for a value carried in a source frame's OWN linear unit
 * (grid cell size, footprint extent), NOT in metres. A geographic frame reads
 * `'degrees'`; a projected foot CRS (international or US survey) reads `'ft'`;
 * a declared metre CRS reads `'m'`; an UNRESOLVED frame reads `'units'`.
 *
 * This axis used to keep `'m'` for an unresolved frame, for back-compat with the
 * DEM / DXF seams whose `unitToMetres` defaults to 1. That made a map sheet print
 * "1,000 x 1,000 m" on the same page as "Horizontal CRS: not georeferenced", and
 * a scale bar in metres for a scan whose unit nothing had established. The
 * "never assert metres" rule the vertical label follows applies here too: a
 * number carried in an unknown unit is labelled as being in unknown units.
 */
export function horizontalUnitLabel(opts: {
  readonly isGeographic?: boolean | null;
  readonly linearUnit?: string | null;
}): string {
  if (opts.isGeographic) return 'degrees';
  if (opts.linearUnit === 'foot' || opts.linearUnit === 'us-survey-foot') return 'ft';
  return opts.linearUnit === 'metre' ? 'm' : 'units';
}

/**
 * Suffix (with a leading space) for a value in the source vertical unit:
 * `' m'` | `' ft'` | `' units'` when the scale is known, and
 * `' (vertical unit unverified)'` when it is not. The single formatting seam so
 * no call site accidentally stamps a false `'m'` on an unknown-unit value.
 */
export function verticalUnitSuffix(metresPerUnit: number | null | undefined): string {
  // Own unknown-check: verticalUnitLabel returns 'units' (not null) for an
  // absent/invalid scale, so the "unverified" case is distinguished here.
  if (metresPerUnit == null || !Number.isFinite(metresPerUnit) || metresPerUnit <= 0) {
    return ' (vertical unit unverified)';
  }
  return ` ${verticalUnitLabel(metresPerUnit)}`;
}

/**
 * Suffix for a vertical value whose unit was resolved earlier and PERSISTED as a
 * label rather than as a scale. `ExportProvenance` stores the resolved Z unit
 * this way (`contourIntervalUnit`), so a consumer holding a provenance record
 * can hedge exactly as {@link verticalUnitSuffix} does without re-deriving the
 * scale — and cannot accidentally fall back to metres when the record says the
 * unit was never established.
 */
export function verticalSuffixFromLabel(label: string | null | undefined): string {
  // 'z-units' is the vocabulary ExportProvenance.zUnit uses for a resolved but
  // non-metric, non-foot axis; 'units' is the units-module spelling. Both are
  // resolved states and are echoed as-is. Anything else — 'unknown', null,
  // absent — never established a unit and must not be printed as one.
  if (label === 'm' || label === 'ft' || label === 'units' || label === 'z-units') {
    return ` ${label}`;
  }
  return ' (vertical unit unverified)';
}

// ── Area / volume, derived from the exact linear factor. ─────────────────────
export const sqMetresToSqFeet = (a: SqMetres): number => raw(a) / (M_PER_FT * M_PER_FT);
export const cubicMetresToCubicFeet = (v: CubicMetres): number =>
  raw(v) / (M_PER_FT * M_PER_FT * M_PER_FT);

/**
 * Exact metres→feet reciprocal, as a PLAIN number for the display and report
 * formatters that work in unbranded metres. Exported so no surface redeclares
 * it: a rounded 3.28084 used to live in the Measure panel and the report
 * section, which made the same length convert two different ways.
 */
export const FT_PER_M = 1 / M_PER_FT;

/** The exact factors, exposed for tests and for callers that must document them. */
export const UNIT_FACTORS = {
  M_PER_FT,
  M_PER_US_FT,
  DEG_PER_RAD,
} as const;
