/**
 * plyFields.ts: the PLY vertex properties beyond x/y/z, colour and normals.
 *
 * Every property the vertex element declares is listed with whether the cloud
 * keeps its values (`CloudMetadata.sourceFields`). Two scientific fields are
 * kept:
 *   - intensity (`intensity`, `scalar_intensity`, any letter case), through the
 *     same store as PCD intensity (`pcdIntensity.ts`): a value the 16-bit
 *     store would change is also kept as measured, so LAS 1.4 writes it and
 *     LAS 1.2 needs a reduced copy;
 *   - classification (`classification`, `scalar_classification`, `class`, or an
 *     integer `label`), through the same rule as a PCD label (`pcdLabels.ts`):
 *     whole numbers 0 to 255 are the classification, anything else is kept as
 *     stored in an Extra Bytes field, which only LAS 1.4 writes.
 * An alpha below fully opaque is named as transparency no output writes; an
 * alpha that is fully opaque everywhere loses nothing. Any other property is
 * named as a field the cloud does not keep, so every export asks for a
 * reduced copy before leaving it out (see `spectralLoss.ts`).
 *
 * Pure: no DOM, no I/O.
 */

import { ATTR_INTENSITY_INVALID } from '../model/PointCloud';
import { pcdIntensityStore } from './pcdIntensity';
import { pcdLabelChannel } from './pcdLabels';
import { outputRecordFor, type CompactionWitness } from './sanitizeCloud';
import type { SourceField, SourceIntensityFacts, SourceSpectral } from './sourceSpectral';

/** One declared vertex property: its name, its scalar type, and whether it is a list. */
export interface PlyVertexProperty {
  readonly name: string;
  readonly type: string;
  readonly list?: unknown;
}

const INTENSITY_NAMES: ReadonlySet<string> = new Set(['intensity', 'scalar_intensity']);
const CLASS_NAMES: ReadonlySet<string> = new Set(['classification', 'scalar_classification', 'class']);
const INTEGER_TYPES: ReadonlySet<string> = new Set([
  'char', 'uchar', 'int8', 'uint8', 'short', 'ushort', 'int16', 'uint16', 'int', 'uint', 'int32', 'uint32',
]);
const SIGNED_TYPES: ReadonlySet<string> = new Set(['char', 'int8', 'short', 'int16', 'int', 'int32']);
const TYPE_BYTES: Record<string, number> = {
  char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8,
};

const isFloat = (type: string): boolean => !INTEGER_TYPES.has(type);
/** The PCD field type letter for a PLY scalar type, as the PCD stores read it. */
const pcdType = (type: string): string => (isFloat(type) ? 'F' : SIGNED_TYPES.has(type) ? 'I' : 'U');

/** The fully opaque alpha of a PLY type: 1 for a float, else the type's largest value. */
function opaqueAlpha(type: string): number {
  if (isFloat(type)) return 1;
  const bits = (TYPE_BYTES[type] ?? 1) * 8;
  return SIGNED_TYPES.has(type) ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
}

/** Which scalar property is used as each kept field, by index; -1 when none. */
export interface PlyFieldColumns {
  readonly intensity: number;
  readonly classification: number;
  readonly alpha: number;
}

/** The first scalar property of each recognised field. */
export function plyFieldColumns(props: readonly PlyVertexProperty[]): PlyFieldColumns {
  const find = (match: (name: string, type: string) => boolean): number =>
    props.findIndex((p) => !p.list && match(p.name.toLowerCase(), p.type));
  return {
    intensity: find((n) => INTENSITY_NAMES.has(n)),
    classification: find((n, t) => CLASS_NAMES.has(n) || (n === 'label' && INTEGER_TYPES.has(t))),
    alpha: find((n) => n === 'alpha'),
  };
}

/** What the recognised fields add to the cloud. */
export interface PlyFieldChannels {
  readonly intensity?: Uint16Array;
  readonly sourceIntensity?: Float64Array;
  readonly intensityFacts?: SourceIntensityFacts;
  /** ATTR_INTENSITY_INVALID where an intensity is not a finite number. */
  readonly attributeInvalid?: Uint8Array;
  readonly classification?: Uint8Array;
  readonly extraBytes?: Uint8Array;
  readonly extraBytesRecord?: Uint8Array;
  readonly extraBytesWidth: number;
  /** Points whose alpha is below fully opaque. */
  readonly translucent: number;
  /** Property indices whose values the cloud keeps. */
  readonly kept: ReadonlySet<number>;
  readonly warnings: readonly string[];
}

/**
 * Build the kept channels from `values`, the columns of {@link plyFieldColumns}
 * read in that order (intensity, classification, alpha, skipping any that is
 * -1), interleaved per vertex. `values` null: the body could not be walked, so
 * nothing is kept.
 */
export function plyFieldChannels(
  props: readonly PlyVertexProperty[],
  cols: PlyFieldColumns,
  values: Float64Array | null,
  count: number,
): PlyFieldChannels {
  const kept = new Set<number>();
  const warnings: string[] = [];
  const order = [cols.intensity, cols.classification, cols.alpha].filter((c) => c >= 0);
  const empty: PlyFieldChannels = { extraBytesWidth: 0, translucent: 0, kept, warnings };
  if (order.length === 0 || values === null) return empty;
  const width = order.length;
  const column = (c: number): Float64Array => {
    const k = order.indexOf(c);
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++) out[i] = values[i * width + k];
    return out;
  };
  let out: { -readonly [K in keyof PlyFieldChannels]: PlyFieldChannels[K] } = { ...empty };
  if (cols.intensity >= 0) {
    const type = props[cols.intensity].type;
    const store = pcdIntensityStore(column(cols.intensity), pcdType(type), TYPE_BYTES[type] ?? 4);
    kept.add(cols.intensity);
    let attributeInvalid: Uint8Array | undefined;
    if (store.invalid) {
      attributeInvalid = new Uint8Array(count);
      for (let i = 0; i < count; i++) if (store.invalid[i]) attributeInvalid[i] = ATTR_INTENSITY_INVALID;
    }
    out = {
      ...out,
      intensity: store.intensity,
      ...(store.sourceIntensity ? { sourceIntensity: store.sourceIntensity, intensityFacts: store.facts } : {}),
      ...(attributeInvalid ? { attributeInvalid } : {}),
    };
  }
  if (cols.classification >= 0) {
    const prop = props[cols.classification];
    const channel = pcdLabelChannel(column(cols.classification), pcdType(prop.type), TYPE_BYTES[prop.type] ?? 4, {
      field: prop.name,
      source: 'PLY',
    });
    kept.add(cols.classification);
    if (channel.warning) warnings.push(channel.warning);
    out = channel.classification
      ? { ...out, classification: channel.classification }
      : { ...out, extraBytes: channel.extraBytes, extraBytesRecord: channel.extraBytesRecord, extraBytesWidth: channel.width };
  }
  if (cols.alpha >= 0) {
    const alpha = column(cols.alpha);
    const opaque = opaqueAlpha(props[cols.alpha].type);
    let translucent = 0;
    for (let i = 0; i < count; i++) if (!(alpha[i] >= opaque)) translucent++;
    out = { ...out, translucent };
  }
  return out;
}

/**
 * Every declared vertex property and whether the cloud keeps it, and the
 * names of those it drops that an export has to name. An opaque alpha and
 * normals the cloud does not hold (no output writes normals) are listed as not
 * kept but are not named as a loss; a translucent alpha is named as
 * transparency instead.
 */
export function plyFieldInventory(
  props: readonly PlyVertexProperty[],
  cols: PlyFieldColumns,
  held: { readonly colours: boolean; readonly normals: boolean; readonly fields: ReadonlySet<number> },
): { fields: SourceField[]; notKept: string[] } {
  const fields: SourceField[] = [];
  const notKept: string[] = [];
  props.forEach((p, i) => {
    const type = p.list ? 'list' : p.type;
    const keptHere =
      ['x', 'y', 'z'].includes(p.name) ||
      (held.colours && ['red', 'green', 'blue'].includes(p.name)) ||
      (held.normals && ['nx', 'ny', 'nz'].includes(p.name)) ||
      held.fields.has(i);
    fields.push({ name: p.name, type, kept: keptHere });
    if (keptHere || i === cols.alpha || ['nx', 'ny', 'nz'].includes(p.name)) return;
    notKept.push(p.name);
  });
  return { fields, notKept };
}

/** The spectral facts the kept fields and the dropped ones add. */
export function plyFieldSpectral(
  channels: PlyFieldChannels,
  notKept: readonly string[],
  intensityHeld: boolean,
): SourceSpectral {
  return {
    ...(channels.extraBytes ? { extraBytes: channels.extraBytesWidth } : {}),
    ...(channels.translucent > 0 ? { alpha: true as const, alphaFacts: { translucent: channels.translucent, vertexAlpha: true as const } } : {}),
    ...(channels.intensityFacts && intensityHeld ? { intensity: channels.intensityFacts } : {}),
    ...(notKept.length > 0 ? { fieldsNotKept: notKept } : {}),
  };
}

/** The load warning naming the declared properties the cloud does not keep. */
export function plyNotKeptWarning(notKept: readonly string[]): string | undefined {
  if (notKept.length === 0) return undefined;
  const one = notKept.length === 1;
  return `The PLY vertex propert${one ? 'y' : 'ies'} ${notKept.join(', ')} ${one ? 'is' : 'are'} not kept. ` +
    'Every export names what it leaves out and needs a reduced copy.';
}

/** Keep the Extra Bytes of the records sanitation kept, in order. */
export function compactPlyExtraBytes(
  extra: Uint8Array,
  width: number,
  count: number,
  witness: CompactionWitness | undefined,
): Uint8Array | undefined {
  if (!witness || witness.sourceCount !== count) return undefined;
  if (witness.kind === 'identity') return extra;
  let keptCount = 0;
  for (let i = 0; i < count; i++) if (outputRecordFor(witness, i) >= 0) keptCount++;
  const out = new Uint8Array(keptCount * width);
  for (let i = 0; i < count; i++) {
    const o = outputRecordFor(witness, i);
    if (o >= 0) out.set(extra.subarray(i * width, (i + 1) * width), o * width);
  }
  return out;
}
