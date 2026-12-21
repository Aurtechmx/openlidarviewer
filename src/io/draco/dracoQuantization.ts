/**
 * The position quantisation a Draco stream stored, and the arithmetic that
 * turns its integers back into values. Shared by the glTF and PNTS decode
 * steps, so both report the same reconstruction and the same step.
 */
import type { DracoAttribute, DracoModule } from './dracoDecoderModule';

/** How a quantised attribute's integers map back to values. */
export interface Quantization {
  bits: number;
  range: number;
  min: number[];
}

/**
 * The quantisation of an attribute decoded with its transform skipped, or
 * undefined when it is not quantised. `fail` is called for a stream whose
 * quantisation values are out of range.
 */
export function quantizationOf(
  draco: DracoModule, attribute: DracoAttribute, components: number, fail: () => never,
): Quantization | undefined {
  const transform = new draco.AttributeQuantizationTransform();
  try {
    if (!transform.InitFromAttribute(attribute)) return undefined;
    const bits = transform.quantization_bits();
    const range = transform.range();
    const min = Array.from({ length: components }, (_, axis) => transform.min_value(axis));
    if (!(bits >= 1 && bits <= 30) || !Number.isFinite(range) || !min.every(Number.isFinite)) fail();
    return { bits, range, min };
  } finally {
    draco.destroy(transform);
  }
}

/** The distance between two adjacent quantised values: range / (2^bits - 1). */
export function quantizationStep(quant: Quantization): number {
  return quant.range / (2 ** quant.bits - 1);
}

/**
 * Quantised integers back to values, in the decoder's float32 arithmetic:
 * value = q * (range / (2^bits - 1)) + min, each step rounded to float32 as
 * the decoder rounds it, so the result is the decoder's own.
 */
export function dequantize(q: Int32Array, quant: Quantization, components: number): Float32Array {
  const delta = Math.fround(quant.range / Math.fround(2 ** quant.bits - 1));
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) {
    out[i] = Math.fround(Math.fround(Math.fround(q[i]) * delta) + quant.min[i % components]);
  }
  return out;
}
