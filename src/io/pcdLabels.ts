/**
 * pcdLabels.ts: where a PCD `label` field goes in the cloud.
 *
 * A label of 0 to 255 fits a classification byte and is used as one, as it
 * always was. A PCD label can also be a 32-bit identifier. Clamping it into a
 * byte merged distinct labels (255, 256 and 65535 all became class 255), so
 * when any label falls outside 0 to 255 none of them is used as
 * classification. The labels are kept as one LAS Extra Bytes field named
 * `label`, at the declared signedness and width (widened to 8 bytes when a
 * value does not fit the declared 4), the place the cloud model already
 * carries extra per-point values: LAS 1.4 writes them, and every other output
 * refuses unless a reduced copy is allowed (see `spectralLoss.ts`).
 *
 * Pure: no DOM, no I/O.
 */

/** Bytes in one LAS Extra Bytes descriptor (LAS 1.4 R15, table 24). */
const DESCRIPTOR = 192;
const DATA_TYPE_AT = 2;
const NAME_AT = 4;
const DESCRIPTION_AT = 160;
/** LAS Extra Bytes data types: unsigned long, long, unsigned long long, long long, double. */
const TYPE_U32 = 5;
const TYPE_I32 = 6;
const TYPE_U64 = 7;
const TYPE_I64 = 8;
const TYPE_F64 = 10;

const U32_MAX = 0xffffffff;
const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;

/**
 * The Extra Bytes type that holds every label exactly: the declared
 * signedness and width, an 8-byte integer when a value does not fit 4 bytes,
 * and a double for a float field or any fractional or non-finite value.
 */
function labelDataType(labels: Float64Array, type: string, size: number): number {
  if (type === 'F') return TYPE_F64;
  let negative = false;
  let beyond32 = false;
  for (let i = 0; i < labels.length; i++) {
    const v = labels[i];
    // A NaN or infinite ascii value counts too: an integer would store it as 0.
    if (!Number.isInteger(v)) return TYPE_F64;
    if (v < 0) negative = true;
    if (v > U32_MAX || v < I32_MIN) beyond32 = true;
  }
  const signed = type === 'I' || negative;
  if (signed) {
    for (let i = 0; i < labels.length && !beyond32; i++) if (labels[i] > I32_MAX) beyond32 = true;
    return size === 8 || beyond32 ? TYPE_I64 : TYPE_I32;
  }
  return size === 8 || beyond32 ? TYPE_U64 : TYPE_U32;
}

/** The label channel for the cloud: classification, or Extra Bytes and a warning. */
export interface PcdLabelChannel {
  readonly classification?: Uint8Array;
  /** One label per point at `width` bytes, little-endian, when they do not fit a byte. */
  readonly extraBytes?: Uint8Array;
  /** The LASF_Spec record 4 payload describing `extraBytes`. */
  readonly extraBytesRecord?: Uint8Array;
  readonly width: number;
  readonly warning?: string;
}

/** True when every label is a whole number from 0 to 255. */
function fitsClassByte(labels: Float64Array): boolean {
  for (let i = 0; i < labels.length; i++) {
    const v = labels[i];
    if (!(v >= 0 && v <= 255 && Number.isInteger(v))) return false;
  }
  return true;
}

function writeAscii(out: Uint8Array, at: number, text: string, max: number): void {
  for (let i = 0; i < Math.min(text.length, max); i++) out[at + i] = text.charCodeAt(i);
}

/**
 * Decide the label channel from labels read at their declared `type` (`U`,
 * `I` or `F`) and `size` in bytes. `opts` names the field and its source
 * format for another format that uses the same rule (PLY); by default it is a
 * PCD `label`.
 */
export function pcdLabelChannel(
  labels: Float64Array,
  type: string,
  size = 4,
  opts: { readonly field?: string; readonly source?: string } = {},
): PcdLabelChannel {
  const n = labels.length;
  if (fitsClassByte(labels)) {
    const classification = new Uint8Array(n);
    for (let i = 0; i < n; i++) classification[i] = labels[i];
    return { classification, width: 0 };
  }
  const dataType = labelDataType(labels, type, size);
  const width = dataType === TYPE_U32 || dataType === TYPE_I32 ? 4 : 8;
  const extraBytes = new Uint8Array(n * width);
  const view = new DataView(extraBytes.buffer);
  let outside = 0;
  for (let i = 0; i < n; i++) {
    const v = labels[i];
    if (!(v >= 0 && v <= 255 && Number.isInteger(v))) outside++;
    if (dataType === TYPE_U32) view.setUint32(i * width, v, true);
    else if (dataType === TYPE_I32) view.setInt32(i * width, v, true);
    else if (dataType === TYPE_U64) view.setBigUint64(i * width, BigInt(v), true);
    else if (dataType === TYPE_I64) view.setBigInt64(i * width, BigInt(v), true);
    else view.setFloat64(i * width, v, true);
  }
  const extraBytesRecord = new Uint8Array(DESCRIPTOR);
  extraBytesRecord[DATA_TYPE_AT] = dataType;
  const field = opts.field ?? 'label';
  const source = opts.source ?? 'PCD';
  writeAscii(extraBytesRecord, NAME_AT, field, 32);
  writeAscii(extraBytesRecord, DESCRIPTION_AT, `${source} ${field}`, 32);
  const pts = `${outside.toLocaleString('en-US')} point${outside === 1 ? '' : 's'}`;
  const named = field.slice(0, 32);
  return {
    extraBytes,
    extraBytesRecord,
    width,
    warning: opts.field === undefined
      ? `The PCD labels of ${pts} are outside 0 to 255, so no label is used as classification. ` +
        'The labels are kept as they are in the file: LAS 1.4 writes them as an Extra Bytes field named label, ' +
        'and other outputs need a reduced copy.'
      : `The ${source} ${field} values of ${pts} are not whole numbers from 0 to 255, so none is used as classification. ` +
        `The values are kept as they are in the file: LAS 1.4 writes them as an Extra Bytes field named ${named}, ` +
        'and other outputs need a reduced copy.',
  };
}
