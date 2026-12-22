/**
 * src/geo/frameCompatibility.ts
 *
 * Two {@link SpatialContext}s, and the two SEPARATE permissions a consumer
 * needs before it may compare them:
 *
 *   • planimetric — may these two datasets be compared, differenced, or
 *     measured against each other in the horizontal plane?
 *   • vertical — may their HEIGHTS be compared?
 *
 * Keeping them apart is the point. The pre-existing epoch-comparison path
 * answered a single "are these compatible" question and then applied the
 * answer to both axes, which is wrong in both directions: two epochs on one
 * metre grid with two different vertical datums are planimetrically comparable
 * and vertically not, and two epochs on one vertical datum whose horizontal
 * unit is undeclared have comparable heights and no comparable footprint. A
 * consumer that reads one boolean cannot express either case, so it either
 * withholds a figure it could have reported or reports one it could not.
 *
 * Every verdict here fails CLOSED. An absent unit, an absent datum, or an
 * absent CRS identity is never resolved to a default that would let a claim
 * through — it produces `*Unverified`, and `*Comparable` stays false. A
 * PROVEN disagreement is reported distinctly (`*Conflict`) because absence of
 * evidence and evidence of absence deserve different words in the caveat.
 *
 * Pure — no DOM, no three.js, no proj4. Runs unchanged in Node tests.
 */

import { epsgCrsKind } from '../convert/epsg';
import { epsgNameQualifiers, isEllipsoidalCode, nameContradictsCode, resolveVerticalEpsg, statedBeyondCode, verticalCodeOfName, verticalDatumFamily } from './height';
import { geoidModelIn, gravityModelIn, nameQualifiers } from './verticalNames';
import { compareHorizontalKeys, horizontalKey } from '../model/layerCompatibility';
import { localFrameKey } from './CoordinateTypes';
import type { SpatialContext } from './SpatialContext';
import { verticalMetresPerUnit } from './SpatialContext';

// ─────────────────────────────────────────────────────────────────────────────
// The verdict
// ─────────────────────────────────────────────────────────────────────────────

/** The two-axis compatibility verdict for a pair of spatial contexts. */
export interface FrameCompatibility {
  // ── Horizontal ───────────────────────────────────────────────────────────
  /** True when EITHER side is geographic — degrees never enter a linear metric. */
  readonly isGeographic: boolean;
  /** True only when BOTH sides declare a real linear unit. */
  readonly horizontalUnitKnown: boolean;
  /**
   * The linear-unit → metres factor the pair SHARES. Present only when both
   * units are known and equal; `undefined` when either is unknown or the two
   * disagree, because no single factor then describes both.
   */
  readonly horizontalUnitToMetres?: number;
  /** True when the two sides declare DIFFERENT horizontal frames (proven clash). */
  readonly horizontalFrameConflict: boolean;
  /** True when at least one side declares no usable horizontal identity. */
  readonly horizontalFrameUnverified: boolean;
  /**
   * The planimetric permission. True only when both frames are planar, both
   * linear units are known and equal, and no horizontal conflict was proven.
   */
  readonly planimetricComparable: boolean;

  // ── Vertical ─────────────────────────────────────────────────────────────
  /** True only when BOTH sides carry a real, positive vertical scale. */
  readonly verticalScaleKnown: boolean;
  /** The vertical → metres factor the pair SHARES; `undefined` when they differ. */
  readonly verticalUnitToMetres?: number;
  /** True when the two sides sit on DIFFERENT vertical references (proven clash). */
  readonly verticalFrameConflict: boolean;
  /** True when a side declares no vertical reference, or the two cannot be shown to be one. */
  readonly verticalFrameUnverified: boolean;
  /**
   * The vertical permission. Decided WITHOUT reference to the horizontal
   * verdict: a shared, known vertical reference and a shared, known vertical
   * scale are necessary and sufficient.
   */
  readonly verticalComparable: boolean;

  /** Plain-language caveats, empty when both permissions are granted. */
  readonly notes: readonly string[];
}

/**
 * The horizontal identity a frame comparison keys on. EPSG when declared (the
 * authoritative form), else the CRS name, else `undefined` for "no identity" —
 * which is unverified, never a match. Two contexts that both resolve to
 * `undefined` are NOT thereby equal.
 */
function horizontalIdentity(ctx: SpatialContext): string | undefined {
  if (typeof ctx.epsg === 'number') return `epsg:${ctx.epsg}`;
  // A named local / engineering frame keys on its name. Two different names are
  // two frames; the same name is still unverified (see compareSpatialFrames).
  if (ctx.kind === 'local' && ctx.localFrameName) return localFrameKey(ctx.localFrameName);
  if (ctx.kind === 'unknown' || ctx.kind === 'local') return undefined;
  // The layer check's own key: without a code the definition identifies the
  // CRS, and a bare name is unproven.
  return horizontalKey({ id: '', crsName: ctx.crsName, crsDefinition: ctx.crsDefinition }) ?? undefined;
}

/**
 * The CRS label when the source ACTUALLY declared one, and `null` when it did
 * not. Never the placeholder that `unknownCrs()` carries for display.
 *
 * The distinction is load-bearing wherever two datasets are checked for a
 * shared frame: a check written as `a.crs === b.crs` reads two undeclared
 * scans, both labelled "CRS unknown", as a MATCH and reports a confirmed
 * common frame that nothing established. Passing `null` keeps them on the
 * unverified branch, where they belong.
 */
export function declaredFrameLabel(ctx: SpatialContext): string | null {
  return ctx.kind === 'unknown' || ctx.kind === 'local' ? null : ctx.crsName;
}

/** A vertical reference as a source declares it. */
export interface VerticalDeclaration {
  readonly verticalEpsg?: number | null;
  /** Set when the source gives no code and {@link verticalEpsg} was read from the name. */
  readonly verticalEpsgFromName?: boolean;
  readonly verticalDatum?: string | null;
  /** Geoid model, when it was read from somewhere other than the label. */
  readonly verticalGeoid?: string;
}

/**
 * What two vertical declarations show about each other: one reference, two
 * different ones, not enough to tell, or at least one side declares nothing.
 */
export type VerticalAgreement = 'same' | 'different' | 'unconfirmed' | 'undeclared';

/** An agreement, with what leaves the pair open when it is `'unconfirmed'`. */
interface VerticalVerdict {
  readonly agreement: VerticalAgreement;
  readonly cause?: string;
}

const unconfirmed = (cause: string): VerticalVerdict => ({ agreement: 'unconfirmed', cause });

/** One side of a comparison, read once. */
interface VerticalSide {
  /** The label as declared, for a message. */
  readonly name: string;
  /** The label with case, underscores and spacing set aside, to compare. */
  readonly label: string;
  readonly code: number | undefined;
  readonly family: number | undefined;
  /** Whether the code rests on a name that says more than the name of the datum. */
  readonly looseCode: boolean;
  /** Keys of the geoid models the label or the source names, and the first of them as printed. */
  readonly models: readonly string[];
  readonly model: string | undefined;
}

function verticalSide(d: VerticalDeclaration): VerticalSide {
  const name = d.verticalDatum?.trim() ?? '';
  const named = verticalCodeOfName(name);
  const code = resolveVerticalEpsg({ verticalEpsg: d.verticalEpsg ?? undefined, verticalDatum: name }) ?? named;
  const family = code === undefined ? undefined : verticalDatumFamily(code);
  const elsewhere = d.verticalGeoid ? nameQualifiers(d.verticalGeoid).models : [];
  return {
    name,
    label: name.toLowerCase().replace(/[_\s]+/g, ' '),
    code,
    family,
    looseCode: d.verticalEpsgFromName === true && (named === undefined || verticalDatumFamily(named) !== family),
    model: d.verticalGeoid ?? geoidModelIn(name) ?? gravityModelIn(name),
    // A model with a name of no known series is compared as written.
    models: [...new Set([
      ...nameQualifiers(name).models,
      ...(d.verticalGeoid && elsewhere.length === 0 ? [d.verticalGeoid.trim().toLowerCase()] : elsewhere),
    ])],
  };
}

/** A label that names no datum: an axis or a unit alone ("height", "elevation (m)"). */
const GENERIC_LABEL = /^(?:(?:vertical|orthometric|height|elevation|altitude|depth|datum|crs|unknown|unnamed|none|m|ft|ftus|met(?:re|er)s?|foot|feet)[\s()-]*)+$/;

/** Whether a code names a vertical reference: a vertical CRS, or ellipsoidal height. */
const isVerticalReference = (code: number): boolean => epsgCrsKind(code).kind === 'vertical' || isEllipsoidalCode(code);

/**
 * What the geoid models of two declarations of one datum show, or null when
 * they are not in the way. A code whose EPSG name states a model (6647,
 * CGVD2013(CGG2013)) has that model when its label names none.
 */
function geoidVerdict(a: VerticalSide, b: VerticalSide): VerticalVerdict | null {
  const own = (s: VerticalSide): readonly string[] => (s.family === undefined ? [] : epsgNameQualifiers(s.family).filter((q) => /[a-z]\d/.test(q)));
  const known = [...own(a), ...own(b)];
  const [ma, mb] = [a, b].map((s) => (s.models.length > 0 ? s.models : own(s)));
  if (ma.length === 0 && mb.length === 0) return null;
  if (ma.length === 0 || mb.length === 0) {
    return unconfirmed(`only one of them names a geoid model (${a.model ?? b.model})`);
  }
  if ([...ma, ...mb].every((m) => known.includes(m))) return null;
  const shared = ma.filter((m) => mb.includes(m)).length;
  if (shared === 0) return { agreement: 'different' };
  return shared === ma.length && shared === mb.length ? null : unconfirmed('only one of them names a second geoid model');
}

/**
 * What a label states that its code does not, for two spellings of one code:
 * a word that makes it another reference ("local", "derived"), a number such as
 * a year that the other does not have, or a depth. Null when neither says more.
 */
function qualifierVerdict(a: VerticalSide, b: VerticalSide): VerticalVerdict | null {
  const [sa, sb] = [a, b].map((s) => (s.family === undefined ? { numbers: [], words: [] } : statedBeyondCode(s.name, s.family)));
  for (const [side, { words }] of [[a, sa], [b, sb]] as const) {
    if (words.length > 0) return unconfirmed(`"${side.name}" calls the reference ${words.join(' and ')}, which EPSG:${side.code} does not`);
  }
  const depth = (s: VerticalSide): boolean => /\bdepth\b/.test(s.label);
  const named = (s: VerticalSide): boolean => s.label !== '' && !/^epsg:\d+$/.test(s.label);
  if (sa.numbers.join() !== sb.numbers.join()) {
    // The EPSG names of a code newer than the table are not known here, so
    // only two names can be compared.
    if (a.family !== undefined && epsgCrsKind(a.family).kind !== 'vertical' && !isEllipsoidalCode(a.family)) {
      return named(a) && named(b) ? unconfirmed(`"${a.name}" and "${b.name}" have different numbers`) : null;
    }
    const side = sa.numbers.length > 0 ? a : b;
    return unconfirmed(`"${side.name}" has a number that the EPSG name of EPSG:${side.code} does not`);
  }
  if (named(a) && named(b) && depth(a) !== depth(b)) return unconfirmed('only one of them is named as a depth');
  return null;
}

function verticalVerdict(da: VerticalDeclaration, db: VerticalDeclaration): VerticalVerdict {
  const a = verticalSide(da);
  const b = verticalSide(db);
  const sides = [a, b];
  if (sides.some((s) => s.code === undefined && s.label === '')) return { agreement: 'undeclared' };
  const sameLabel = a.label !== '' && a.label === b.label;
  const sameCode = a.family !== undefined && a.family === b.family;
  const bothCoded = a.code !== undefined && b.code !== undefined;
  const loose = sides.find((s) => s.looseCode);
  const looseCause = loose && `EPSG:${loose.code} was read from the name "${loose.name}", which the file gives no code for`;
  if (!sameCode && bothCoded) {
    // A code read from part of a name does not prove a difference.
    if (looseCause) return unconfirmed(looseCause);
    const stray = sides.find((s) => !isVerticalReference(s.family!));
    return stray ? unconfirmed(`EPSG:${stray.code} is not a vertical CRS code`) : { agreement: 'different' };
  }
  if (!sameCode && !bothCoded) {
    const uncoded = sides.find((s) => s.code === undefined)!;
    if (GENERIC_LABEL.test(uncoded.label)) return unconfirmed(`"${uncoded.name}" names no datum`);
    if (!sameLabel) return unconfirmed(`"${uncoded.name}" has no EPSG code in the file, and the name does not identify one`);
  }
  const contradicted = sides.find((s) => s.code !== undefined && isVerticalReference(s.family!) && nameContradictsCode(s.name, s.code));
  if (contradicted) return unconfirmed(`"${contradicted.name}" is the name of another reference than EPSG:${contradicted.code}`);
  const geoid = geoidVerdict(a, b);
  if (geoid) return geoid;
  if (sameLabel) return { agreement: 'same' };
  if (looseCause) return unconfirmed(looseCause);
  return qualifierVerdict(a, b) ?? { agreement: 'same' };
}

/**
 * Compare two vertical references. Every comparison of heights reads this one
 * answer: the suggestion, the frame preparation, the alignment and the
 * difference.
 *
 * The EPSG code decides, not the label: NAVD88 from GeoKeys and "NAVD_1988"
 * from WKT are both 5703, and two files both labelled "height" with 3855 and
 * 5773 are tens of centimetres to metres apart. Unit variants of one datum
 * (5703, 6360) are one reference. Two codes for two references are
 * `'different'` when each is a vertical CRS or ellipsoidal height, and
 * `'unconfirmed'` when one names neither.
 *
 * With one code, two different geoid models are two references. A geoid model
 * on one side only, a word such as "local", or a number the EPSG name does not
 * have is `'unconfirmed'`: it does not show the heights differ, and it does not
 * show they agree. So is a label that is the EPSG name of another code, a name
 * that has no code and is not an EPSG name, and a code read from a name that
 * says more than the datum ("NAVD88 surface model"), where the file gives none.
 */
export function compareVerticalReferences(a: VerticalDeclaration, b: VerticalDeclaration): VerticalAgreement {
  return verticalVerdict(a, b).agreement;
}

/** What leaves an `'unconfirmed'` pair open, as a clause for a message; empty for any other pair. */
export function verticalUnconfirmedCause(a: VerticalDeclaration, b: VerticalDeclaration): string {
  return verticalVerdict(a, b).cause ?? '';
}

/** A vertical label with the geoid model it does not already name: "NAVD88 - Geoid09". */
function labelWithGeoid(d: VerticalDeclaration): string {
  const label = d.verticalDatum?.trim() || (d.verticalEpsg != null ? `EPSG:${d.verticalEpsg}` : '');
  if (!d.verticalGeoid || !label || geoidModelIn(label) || label.toLowerCase().includes(d.verticalGeoid.toLowerCase())) return label;
  return `${label} - ${d.verticalGeoid}`;
}

/** A vertical reference for a message, with its declared code: "EGM96 height (EPSG:5773)". */
export function describeVerticalReference(d: VerticalDeclaration): string {
  const label = labelWithGeoid(d);
  if (label === '') return 'not declared';
  return d.verticalEpsg != null && !label.includes(`EPSG:${d.verticalEpsg}`) ? `${label} (EPSG:${d.verticalEpsg})` : label;
}

/** Whether a metres-per-unit factor is a real measurement rather than a placeholder. */
function realFactor(v: number | undefined): v is number {
  return v !== undefined && Number.isFinite(v) && v > 0;
}

/** Two factors describe the same scale (to floating-point tolerance). */
function sameFactor(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-12;
}

/**
 * Compare two spatial contexts and return the planimetric and vertical
 * permissions separately. See the module header for why they are separate.
 */
export function compareSpatialFrames(
  a: SpatialContext,
  b: SpatialContext,
): FrameCompatibility {
  const notes: string[] = [];

  // ── Horizontal ───────────────────────────────────────────────────────────
  const isGeographic = a.isGeographic || b.isGeographic;
  if (isGeographic) {
    notes.push(
      'Geographic (degree) frame: a degree is not a linear unit, so horizontal ' +
        'distances, areas and volumes are not computable. Reproject to a projected CRS.',
    );
  }

  const horizontalUnitKnown = a.linearUnitKnown && b.linearUnitKnown;
  if (!horizontalUnitKnown && !isGeographic) {
    notes.push(
      'Horizontal linear unit is unknown on at least one side: the grid spacing has no ' +
        'confirmed metre scale, so horizontal figures cannot be reported in metres.',
    );
  }
  const unitsAgree =
    horizontalUnitKnown && sameFactor(a.linearUnitToMetres, b.linearUnitToMetres);
  const horizontalUnitToMetres = unitsAgree ? a.linearUnitToMetres : undefined;

  const idA = horizontalIdentity(a);
  const idB = horizontalIdentity(b);
  // Two local frames sharing a name are not shown to share an origin or axes.
  // The same rule the layer check applies: equal keys prove a shared frame
  // unless the key proves nothing; two definitions under one name differ only
  // when they can be compared and do; anything else is unverified.
  const keyComparison = idA !== undefined && idB !== undefined ? compareHorizontalKeys(idA, idB) : 'unproven';
  const horizontalFrameUnverified = keyComparison === 'unproven';
  let horizontalFrameConflict = keyComparison === 'different';
  if (horizontalFrameConflict) {
    notes.push(
      `Horizontal CRS differs (${a.crsName} vs ${b.crsName}): the two are not in the same frame.`,
    );
  } else if (horizontalUnitKnown && !unitsAgree) {
    // Same declared identity (or none) yet two different linear units. One of
    // the readings must be wrong, and neither factor may stand for the pair.
    horizontalFrameConflict = true;
    notes.push(
      `Horizontal linear unit differs (${a.linearUnit} vs ${b.linearUnit}): ` +
        'one factor cannot convert both, so horizontal figures are withheld.',
    );
  } else if (horizontalFrameUnverified) {
    notes.push(
      idA !== undefined && idB !== undefined && !idA.startsWith('local:')
        ? `Both sides name ${a.crsName}, but the name alone does not show they are one definition, ` +
          'so treat any horizontal comparison as unverified, not measured.'
        : 'Horizontal CRS is unknown on at least one side: the two cannot be confirmed to ' +
          'share a frame, so treat any horizontal comparison as unverified, not measured.',
    );
  }

  const planimetricComparable =
    !isGeographic && horizontalUnitKnown && unitsAgree && !horizontalFrameConflict
    && !horizontalFrameUnverified;

  // ── Vertical — decided on its OWN evidence, not the horizontal verdict ────
  const aScale = realFactor(a.verticalUnitToMetres) ? a.verticalUnitToMetres : undefined;
  const bScale = realFactor(b.verticalUnitToMetres) ? b.verticalUnitToMetres : undefined;
  const verticalScaleKnown = aScale !== undefined && bScale !== undefined;
  const verticalScalesAgree = verticalScaleKnown && sameFactor(aScale, bScale);
  const verticalUnitToMetres = verticalScalesAgree ? aScale : undefined;

  const agreement = compareVerticalReferences(a, b);
  const verticalFrameUnverified = agreement === 'undeclared' || agreement === 'unconfirmed';
  const verticalFrameConflict = agreement === 'different';
  if (verticalFrameConflict) {
    notes.push(
      `Vertical reference differs (${describeVerticalReference(a)} vs ` +
        `${describeVerticalReference(b)}): heights are not on a common surface.`,
    );
  } else if (agreement === 'unconfirmed') {
    notes.push(
      `Vertical reference is not confirmed to be the same (${describeVerticalReference(a)} vs ` +
        `${describeVerticalReference(b)}): ${verticalUnconfirmedCause(a, b)}, ` +
        'so the elevation comparison is unverified.',
    );
  } else if (verticalFrameUnverified) {
    notes.push(
      'Vertical datum is unknown on at least one side: heights cannot be confirmed on a ' +
        'common reference, so the elevation comparison is unverified.',
    );
  }
  if (!verticalScaleKnown) {
    notes.push(
      'Vertical unit is unknown on at least one side: an elevation of unstated unit has no ' +
        'metre value, so height figures are withheld rather than labelled metres.',
    );
  } else if (!verticalScalesAgree) {
    notes.push(
      'Vertical unit differs between the two: one factor cannot convert both, so height ' +
        'figures are withheld.',
    );
  }

  const verticalComparable =
    verticalScalesAgree && !verticalFrameConflict && !verticalFrameUnverified;

  return {
    isGeographic,
    horizontalUnitKnown,
    horizontalUnitToMetres,
    horizontalFrameConflict,
    horizontalFrameUnverified,
    planimetricComparable,

    verticalScaleKnown,
    verticalUnitToMetres,
    verticalFrameConflict,
    verticalFrameUnverified,
    verticalComparable,

    notes,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The epoch-comparison adapter
// ─────────────────────────────────────────────────────────────────────────────

/** The frame facts the two-epoch pipeline reads. See {@link epochFrameOptions}. */
export interface EpochFrameOptions {
  /** True when EITHER epoch is geographic — refuses degree-based volumes. */
  readonly isGeographic: boolean;
  /** True only when BOTH epochs declare a real linear unit. */
  readonly horizontalUnitKnown: boolean;
  /**
   * Metres per horizontal source unit for the BEFORE epoch, which the change
   * pipeline treats as the reference frame (`compareEpochs` documents the same
   * rule). `undefined` when that epoch's unit is unknown — the inert
   * placeholder factor 1 is NOT a measurement and is never passed on as one.
   */
  readonly horizontalUnitToMetres?: number;
}

/** The per-epoch frame facts the change pipeline's cloud inputs carry. */
export interface EpochFrameFacts {
  /** Declared CRS label, or `null` when none was declared. See {@link declaredFrameLabel}. */
  readonly crs: string | null;
  /** Declared vertical datum label with any geoid model the source names, or `null`. */
  readonly verticalDatum: string | null;
  /** Declared vertical EPSG code, or `null`. */
  readonly verticalEpsg: number | null;
  /** Set when the source gives no code and `verticalEpsg` was read from the name. */
  readonly verticalEpsgFromName?: boolean;
  /** The geoid model the source names, when it names one. */
  readonly verticalGeoid?: string;
  /** Whether this epoch's frame is geographic (degrees). */
  readonly isGeographic: boolean;
  /** Metres per horizontal source unit as declared (1 is the placeholder when unknown). */
  readonly linearUnitToMetres: number;
  /**
   * Metres per VERTICAL source unit, when the frame declares one of its own.
   *
   * Dropped here before, so the epoch DTM scaled Z by the horizontal factor. On
   * a compound frame (foot heights over a metre grid — GeoTIFF key 4099, or a
   * VERT_CS UNIT) that applied the SMRF filter's physical 0.5 m / 2.5 m ground
   * tolerances as feet, roughly 3.3x too tight, changing which points were
   * taken as ground. Undefined leaves the consumer on the horizontal factor,
   * which is correct for every single-unit frame.
   */
  readonly verticalUnitToMetres?: number;
}

/**
 * The frame facts ONE epoch contributes, read off its context. Written once so
 * the before-epoch and the after-epoch cannot be spelled differently — the two
 * literals this replaces were four `?.` chains each, and a divergence between
 * them is invisible at the call site.
 */
export function epochFrameFacts(ctx: SpatialContext): EpochFrameFacts {
  return {
    crs: declaredFrameLabel(ctx),
    verticalDatum: ctx.verticalDatum ? labelWithGeoid(ctx) : null,
    verticalEpsg: ctx.verticalEpsg ?? null,
    ...(ctx.verticalEpsgFromName ? { verticalEpsgFromName: true } : {}),
    ...(ctx.verticalGeoid ? { verticalGeoid: ctx.verticalGeoid } : {}),
    isGeographic: ctx.isGeographic,
    linearUnitToMetres: ctx.linearUnitToMetres,
    ...(Number.isFinite(ctx.verticalUnitToMetres) && (ctx.verticalUnitToMetres as number) > 0
      ? { verticalUnitToMetres: ctx.verticalUnitToMetres as number }
      : {}),
  };
}

/**
 * Derive the epoch-comparison frame options from the two contexts, so the
 * alignment step and the difference step read ONE answer instead of computing
 * the same three facts from two independent expressions. When those two
 * expressions drift, the alignment reports a shift in metres that the
 * difference then refuses to report at all, and nothing in the output says why.
 *
 * The richer verdict — including the vertical permission the pipeline's grid
 * checks handle separately — is available from {@link compareSpatialFrames}.
 */
export function epochFrameOptions(
  before: SpatialContext,
  after: SpatialContext,
): EpochFrameOptions {
  return {
    isGeographic: before.isGeographic || after.isGeographic,
    horizontalUnitKnown: before.linearUnitKnown && after.linearUnitKnown,
    horizontalUnitToMetres: before.linearUnitKnown ? before.linearUnitToMetres : undefined,
  };
}

/**
 * Whether two epochs' vertical scales are safe to difference directly.
 *
 * The change pipeline computes `(afterZ - beforeZ) * verticalUnitToMetres` with
 * a SINGLE factor — valid only when both epochs share the vertical scale. If
 * the two differ (metres vs feet), subtracting the raw source-unit Z values
 * before normalising is meaningless, so the caller must refuse rather than
 * report a wrong elevation change.
 *
 * The scale compared is the EFFECTIVE one, via
 * {@link verticalMetresPerUnit}(`'horizontal-when-known'`): a declared vertical
 * unit when there is one, otherwise the horizontal unit when THAT is known,
 * because a single-unit CRS puts Z on the horizontal unit. This read its own
 * `verticalScaleKnown` flags instead and returned true whenever either epoch
 * declared no SEPARATE vertical unit — so a foot-vertical epoch differenced
 * against a plain metre UTM epoch was permitted, and 100 ft against the
 * physically identical 30.48 m reported a 21 m change instead of zero.
 *
 * Unknown is not permission. Two cases used to pass on the grounds that there
 * was no evidence of a mismatch, and both could reach a metre-denominated Δz:
 *
 *   - A DECLARED but degenerate vertical unit (zero, negative, non-finite). The
 *     file states a scale and states it wrongly, and `main.ts` hands the change
 *     pipeline `ctxA.verticalUnitToMetres` — that same corrupt number — as the
 *     shared factor. Wrong on its face, whatever the other epoch says.
 *   - Exactly ONE side resolving. The unresolved side cannot be shown to match
 *     the resolved one, yet a single factor is applied to both.
 *
 * Neither side declaring anything still permits, and that case is closed
 * downstream rather than here: an undeclared vertical resolves to `undefined`
 * under `'horizontal-when-known'` only when that epoch's HORIZONTAL unit is also
 * unknown, and {@link epochFrameOptions} ands the two horizontal flags, so
 * `compareDtms` sees `horizontalUnitKnown: false` and withholds every metre
 * figure. Refusing here as well would remove the unreferenced-pair comparison
 * without removing a single number that survives to a user.
 */
export function epochVerticalScalesComparable(
  before: SpatialContext,
  after: SpatialContext,
): boolean {
  for (const ctx of [before, after]) {
    if ((ctx.verticalUnitToMetres !== undefined || ctx.verticalScaleState === 'invalid') && !ctx.verticalScaleKnown) return false;
  }
  const vb = verticalMetresPerUnit(before, 'horizontal-when-known');
  const va = verticalMetresPerUnit(after, 'horizontal-when-known');
  if ((vb === undefined) !== (va === undefined)) return false;
  if (vb === undefined || va === undefined) return true;
  return Math.abs(vb - va) <= 1e-9 * Math.max(vb, va);
}
