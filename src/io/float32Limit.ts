/**
 * float32Limit.ts: the lowest and highest Float32 as text writes them. Both are
 * common markers for a cell with no height, and writers print them with few
 * digits. Pure.
 */
export const FLOAT32_MAX = 3.4028234663852886e38;

/** True when `x` is the highest Float32 rounded or cut to the digits `x` has, two at least. */
export function shortensFloat32Max(x: number): boolean {
  const text = x.toExponential();
  const digits = text.slice(0, text.indexOf('e')).replace('.', '');
  if (digits.length < 2 || !text.endsWith('e+38')) return false;
  return text === FLOAT32_MAX.toExponential(digits.length - 1) || FLOAT32_MAX.toExponential().replace('.', '').startsWith(digits);
}
