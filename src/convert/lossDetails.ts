/**
 * lossDetails.ts: each thing a conversion changes or leaves out, as data.
 *
 * `conversionEvents.ts` holds the sentences the log, the panels and the
 * written file use. A detail says the same in fields: which value, what
 * happens to it, how many points, whether that number is known, and whether
 * the source value can be worked out again from the written file. One event
 * can cover several fields (a reduced copy without NIR and with 8-bit RGB), so
 * it has one detail per field, and one point can be counted in several of
 * them. A change the report states outside the event list (rounded
 * coordinates, points left out of a sample) has a detail with no event.
 *
 * Pure data. No DOM, no I/O.
 */

import { ATTR_COLOUR_INVALID } from '../model/PointCloud';
import { truncationCountUnknown, type Truncation } from '../io/truncation';
import { rgb16IsExact, type ChannelGap } from '../io/sourceSpectral';
import type { ClassLookupEntry } from '../io/lasClassLookup';
import type { AcquisitionField } from './acquisitionFields';
import { asciiDroppedColumns, type ConversionEvent, type ConversionEventKind } from './conversionEvents';
import type { GlobalPoints } from './globalPoints';
import { float32HalfSpacing, type Quantisation } from './lasQuantisation';
import type { SpectralLossFact } from './spectralLoss';
import type { ConvertFormat } from './types';

/** What a detail counts: points, records of the file (a class description), or the file as a whole. */
export type LossCountBasis = 'points' | 'records' | 'file';

/** How the value could be kept. */
export type LossRemedy =
  /** LAS 1.4 holds the value. */
  | 'use-las14'
  /** Converting the whole source file, not the loaded points, holds the value. */
  | 'use-full-resolution'
  /** The classification box leaves the codes in. */
  | 'include-classification'
  /** LAS 1.4 holds the value, with the classification box on. */
  | 'use-las14-with-classes'
  /** LAS 1.2 holds the value as a GeoTIFF key. */
  | 'use-las12'
  /** Another coordinate system choice keeps the source record. */
  | 'keep-crs'
  /** No output of the converter holds the value: keep the source file. */
  | 'keep-source'
  /** The source value can be worked out from the written file. */
  | 'none';

export interface LossDetail {
  /** The conversion event it belongs to, or null for a change stated outside the event list. */
  readonly eventId: string | null;
  /** Stable code of the field and what happens to it, for example `spectral.nir.dropped`. */
  readonly fieldCode: string;
  /** The names the source gives the fields, when the code covers named fields. */
  readonly fieldNames?: readonly string[];
  readonly kind: ConversionEventKind;
  readonly level: 'info' | 'warn';
  /** How many are affected; null when that is not known. */
  readonly count: number | null;
  readonly countBasis: LossCountBasis;
  /** `pending`: whether anything is affected, or how much, cannot be settled from what was read. */
  readonly certainty: 'known' | 'pending';
  /** The write is refused unless an opt-in box allows it. */
  readonly requiresApproval: boolean;
  readonly remedy: LossRemedy;
  /** The source value can be worked out again from the written file. */
  readonly reversible: boolean;
}

/** True when source information cannot be recovered from the written file. */
export function isMaterial(d: Pick<LossDetail, 'reversible'>): boolean {
  return !d.reversible;
}

type Shape = Pick<LossDetail, 'fieldCode' | 'kind'> & Partial<Omit<LossDetail, 'eventId' | 'fieldCode' | 'kind'>>;

/** A detail with the common values filled in: a known, irreversible change that needs no approval. */
export function lossDetail(eventId: string | null, shape: Shape): LossDetail {
  const reversible = shape.reversible ?? false;
  return {
    eventId,
    level: 'warn',
    count: null,
    countBasis: 'points',
    certainty: 'known',
    requiresApproval: false,
    remedy: reversible ? 'none' : 'use-las14',
    reversible,
    ...shape,
  };
}

/** The events whose id names one field, with what the detail adds to them. */
const SINGLE: Readonly<Record<string, Omit<Shape, 'kind'>>> = {
  'axes-y-up-to-z-up': { fieldCode: 'coordinates.axes.rotated', reversible: true },
  'attribute-invalid': { fieldCode: 'missing-samples.marked', reversible: true },
  'crs-assigned': { fieldCode: 'crs.assigned', countBasis: 'file', remedy: 'keep-crs' },
  'return-zero-raised': { fieldCode: 'returns.zero.raised', remedy: 'keep-source' },
  'intensity-measured': { fieldCode: 'intensity.measured.extra-bytes', reversible: true },
  'intensity-missing': { fieldCode: 'intensity.missing.extra-bytes', reversible: true },
  'time-invalid': { fieldCode: 'acquisition.gps-time.missing.extra-bytes', reversible: true },
  'class-wrap': { fieldCode: 'classification.codes.wrapped', requiresApproval: true },
  'return-clamp': { fieldCode: 'returns.number.clamped', requiresApproval: true },
  'scan-angle-clipped': { fieldCode: 'acquisition.scan-angle.clipped', requiresApproval: true },
  'scan-angle-rounded': { fieldCode: 'acquisition.scan-angle.rounded' },
  'scanner-channel-dropped': { fieldCode: 'acquisition.scanner-channel.omitted', requiresApproval: true },
  'synthetic-returns-dropped': { fieldCode: 'returns.synthetic-declaration.omitted', countBasis: 'file' },
  'overlap-dropped': { fieldCode: 'classification.overlap-flag.omitted', requiresApproval: true },
};

/** The events whose id ends in a class code or a field name. */
const FAMILIES: readonly { readonly id: RegExp; readonly shape: (tail: string, legacyTarget: boolean) => Omit<Shape, 'kind'> }[] = [
  { id: /^class-(\d+)-translated$/, shape: (c) => ({ fieldCode: `classification.translated.class-${c}`, reversible: true }) },
  { id: /^class-meaning-(\d+)$/, shape: (c, legacy) => ({ fieldCode: `classification.meaning.class-${c}`, requiresApproval: legacy, remedy: legacy ? 'use-las14' : 'keep-source' }) },
  { id: /^class-lookup-(\d+)-dropped$/, shape: (c, legacy) => ({ fieldCode: `classification.description.class-${c}`, countBasis: 'records', remedy: legacy ? 'use-las14' : 'keep-source' }) },
  { id: /^validity-renamed-(.+)$/, shape: (f) => ({ fieldCode: 'extra-bytes.field-renamed', fieldNames: [f], reversible: true }) },
];

/**
 * The detail of an event that names one field. An event this module has no
 * entry for is still listed, as an irreversible change under its own id, so a
 * new event can never be left out of a check.
 */
export function detailOfEvent(e: ConversionEvent, target: ConvertFormat): LossDetail {
  const known = SINGLE[e.id] ?? FAMILIES.flatMap(({ id, shape }) => {
    const m = id.exec(e.id);
    return m ? [shape(m[1], target === 'las')] : [];
  })[0];
  const shape = known ?? { fieldCode: `event.${e.id}`, remedy: 'keep-source' as const };
  const basis = shape.countBasis ?? 'points';
  return lossDetail(e.id, { kind: e.kind, level: e.level, count: basis === 'points' ? e.points : 1, ...shape });
}

/** The detail of the event `id` before it is recorded, for `points` points. */
export function detailOfField(id: string, points: number, target: ConvertFormat): LossDetail {
  const kind = id === 'class-wrap' ? 'clipped' : 'dropped';
  return { ...detailOfEvent({ id, kind, level: 'warn', points, message: '', acknowledged: false }, target), eventId: null };
}

/** Points whose stored 16-bit RGB is not an 8-bit value times 257. */
function countReducedRgb(rgb16: Uint16Array, count: number): number {
  let n = 0;
  for (let i = 0; i < count; i++) if (!rgb16IsExact(rgb16.subarray(i * 3, i * 3 + 3))) n++;
  return n;
}

const slug = (field: string): string => field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const notReadCode = (field: string): string => `acquisition.${slug(field)}.not-read`;

/** What a write cannot carry whatever the target. */
const NO_OUTPUT = new Set(['waveform.omitted', 'alpha.omitted', 'source-field.omitted', 'returns.omitted']);
/** A stored value kept, with a marker beside it that is lost. */
const REREAD = new Set(['intensity.missing-marker', 'acquisition.gps-time.missing-marker', 'acquisition.gps-time.unknown-marker']);

/** The details of the reduced-copy event, one or more per lost field. */
export function spectralDetails(facts: readonly SpectralLossFact[], g: Pick<GlobalPoints, 'count' | 'rgb16'>, target: ConvertFormat): LossDetail[] {
  const writtenRemedy = target === 'las14' ? 'use-full-resolution' as const : 'use-las14' as const;
  return facts.flatMap((f): LossDetail[] => {
    const base = {
      requiresApproval: true,
      count: f.count === 'all' ? g.count : f.count,
      remedy: NO_OUTPUT.has(f.code) ? 'keep-source' as const : writtenRemedy,
    };
    if (f.code === 'spectral.rgb.rescaled') {
      return [lossDetail('spectral-reduced', { ...base, fieldCode: f.code, kind: 'translated', reversible: true, remedy: 'none' })];
    }
    if (f.code === 'spectral.rgb.depth-reduced') {
      if (g.rgb16) {
        // The stored values are held, so the points that lose detail are counted.
        const reduced = countReducedRgb(g.rgb16, g.count);
        return [lossDetail('spectral-reduced', {
          ...base, fieldCode: f.code, kind: 'quantised', count: reduced, ...(reduced === 0 ? { reversible: true, remedy: 'none' as const } : {}),
        })];
      }
      return [lossDetail('spectral-reduced', { ...base, fieldCode: f.code, kind: 'quantised', certainty: f.count === null ? 'pending' : 'known' })];
    }
    if (f.code === 'acquisition.not-read') {
      return (f.fields ?? []).map((field) => lossDetail('spectral-reduced', { ...base, fieldCode: notReadCode(field), kind: 'dropped' }));
    }
    const otherKind = REREAD.has(f.code) ? 'reinterpreted' : 'dropped';
    const kind: ConversionEventKind = f.code === 'intensity.measured.reduced' ? 'quantised' : otherKind;
    return [lossDetail('spectral-reduced', { ...base, fieldCode: f.code, kind, ...(f.fields && f.fields.length > 0 ? { fieldNames: f.fields } : {}) })];
  });
}

/** The details of acquisition fields the points do not hold. */
export function notReadDetails(fields: readonly string[], count: number): LossDetail[] {
  return fields.map((f) => lossDetail('acquisition-not-read', { fieldCode: notReadCode(f), kind: 'dropped', count, remedy: 'use-full-resolution' }));
}

/** The details of the columns an ASCII write leaves out. */
export function columnDetails(columns: readonly { readonly code: string }[], count: number): LossDetail[] {
  return columns.map((c) => lossDetail('ascii-fields-dropped', { fieldCode: c.code, kind: 'dropped', level: 'info', count }));
}

/** The acquisition columns the source carries, the points do not hold and an ASCII file has no place for, apart from the `dropped` ones. */
export function sourceColumnDetails(fields: readonly AcquisitionField[], dropped: readonly { readonly code: string }[], count: number): LossDetail[] {
  const columns = asciiDroppedColumns(Object.fromEntries(fields.map((f) => [f, true])), 'xyz').filter((c) => !dropped.some((d) => d.code === c.code));
  return columnDetails(columns, count).map((d) => ({ ...d, eventId: null }));
}

/**
 * The details of the channels only some merged scans carry, which the cloud
 * holds for no point: surface normals in every format, and return numbers in
 * an ASCII file (a LAS write reports those with its reduced copy). The facts
 * count the points of the whole load, so a part of them has no count.
 */
export function channelGapDetails(gaps: readonly ChannelGap[] | undefined, count: number, hasNormals: boolean, ascii: boolean): LossDetail[] {
  return (gaps ?? []).flatMap((g) => {
    if (g.channel === 'normals' ? hasNormals : !ascii) return [];
    return [lossDetail(null, {
      fieldCode: g.channel === 'normals' ? 'normals.omitted' : 'returns.omitted', kind: 'dropped',
      count: g.measured + g.without === count ? g.measured : null, remedy: 'keep-source',
    })];
  });
}

/** How to keep class codes left out on request. XYZ and ASC hold none either way. */
export function omittedClassesRemedy(ascii: boolean): LossRemedy {
  return ascii ? 'use-las14-with-classes' : 'include-classification';
}

/** The detail of a source's class descriptions when the output has no record of them; none without entries. */
export function unwrittenDescriptions(entries: readonly ClassLookupEntry[] | null | undefined, remedy: LossRemedy): LossDetail[] {
  return entries && entries.length > 0
    ? [lossDetail(null, { fieldCode: 'classification.description', kind: 'dropped', count: entries.length, countBasis: 'records', remedy })]
    : [];
}

interface Sample { readonly held: number; readonly source: number | null }
const outsideSample = (s: Sample): number | null => (s.source === null ? null : s.source - s.held);
const outsideCut = (c: Truncation): number | null => (truncationCountUnknown(c) ? null : c.declared - c.read);

/**
 * The source points a write leaves out: those outside a display sample, else
 * the records a cut file declares and does not hold. None when every one is
 * written.
 */
export function notIncludedDetails(sample: Sample | null | undefined, cut: Truncation | null): LossDetail[] {
  if (!sample && !cut) return [];
  const left = sample ? outsideSample(sample) : outsideCut(cut!);
  return left !== null && left <= 0
    ? []
    : [lossDetail(null, { fieldCode: 'points.not-included', kind: 'dropped', count: left, remedy: cut ? 'keep-source' : 'use-full-resolution' })];
}

/** Points marked colour-missing that hold a stored value other than 0, which a write replaces. */
export function countOverwrittenColour(g: GlobalPoints): number {
  const values = g.rgb16 ?? g.colors;
  if (!values || !g.attributeInvalid) return 0;
  let n = 0;
  for (let i = 0; i < g.count; i++) {
    if ((g.attributeInvalid[i] & ATTR_COLOUR_INVALID) !== 0 && (values[i * 3] | values[i * 3 + 1] | values[i * 3 + 2]) !== 0) n++;
  }
  return n;
}

/** Points marked with `bit` whose stored intensity is not 0, which a write replaces with 0 or `nan`. */
export function countOverwrittenIntensity(g: GlobalPoints, bit: number): number {
  if (!g.intensity || !g.attributeInvalid) return 0;
  let n = 0;
  for (let i = 0; i < g.count; i++) if ((g.attributeInvalid[i] & bit) !== 0 && g.intensity[i] !== 0) n++;
  return n;
}

/**
 * Whether legacy class `code`, written as class 1 plus `flag`, can be told
 * apart in the written file: no translated point had the flag already, and no
 * other point is written as class 1 with it.
 */
export function classTranslationReversible(
  code: number,
  before: Pick<GlobalPoints, 'classification' | 'classificationFlags' | 'count'>,
  after: { readonly classification: Uint8Array | undefined; readonly classificationFlags: Uint8Array | undefined },
): boolean {
  const flag = code === 8 ? 0x2 : 0x8;
  const { classification: was, classificationFlags: had } = before;
  const { classification: cls, classificationFlags: flags } = after;
  if (!was || !cls || !flags) return true;
  for (let i = 0; i < before.count; i++) {
    const translated = was[i] === code && cls[i] !== code;
    if (translated ? ((had?.[i] ?? 0) & flag) !== 0 : cls[i] === 1 && (flags[i] & flag) !== 0) return false;
  }
  return true;
}

/** Double-precision rounding allowance, as a share of the quantity involved. */
const DOUBLE_ALLOWANCE = 8 * 2 ** -52;

/**
 * Points with a coordinate the write rounds by more than the 32-bit position
 * it was held in already does. `origin` is the frame the held positions are
 * relative to, or null when the coordinates were computed (a reprojection),
 * which has no 32-bit step to allow for.
 */
export function countRoundedCoordinates(
  g: Pick<GlobalPoints, 'count' | 'x' | 'y' | 'z'>,
  q: Quantisation,
  origin: readonly [number, number, number] | null,
): number {
  const axes = [g.x, g.y, g.z];
  let n = 0;
  for (let i = 0; i < g.count; i++) {
    for (let a = 0; a < 3; a++) {
      const v = axes[a][i];
      const written = Math.round((v - q.offset[a]) / q.scale[a]) * q.scale[a] + q.offset[a];
      const allowed = (origin ? float32HalfSpacing(v - origin[a]) : 0) + DOUBLE_ALLOWANCE * Math.max(Math.abs(v), Math.abs(q.offset[a]));
      if (Math.abs(written - v) > allowed) {
        n++;
        break;
      }
    }
  }
  return n;
}

/** What {@link lossLedger} collects during one conversion. */
export interface LossLedger {
  /** The details of an event that covers several fields, in place of its own one. */
  parts(eventId: string, details: readonly LossDetail[]): void;
  /** A change stated outside the event list. */
  add(...details: readonly LossDetail[]): void;
  /** Every detail: the events in order, then the changes outside the list. */
  list(events: readonly ConversionEvent[], target: ConvertFormat): LossDetail[];
}

export function lossLedger(): LossLedger {
  const parts = new Map<string, readonly LossDetail[]>();
  const outside: LossDetail[] = [];
  return {
    parts: (id, details) => { if (details.length > 0) parts.set(id, details); },
    add: (...details) => { outside.push(...details); },
    list: (events, target) => [...events.flatMap((e) => parts.get(e.id) ?? [detailOfEvent(e, target)]), ...outside],
  };
}
