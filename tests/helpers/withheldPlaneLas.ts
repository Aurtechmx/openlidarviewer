/**
 * A small sloped ground plane, as display positions and as a LAS file written
 * by the repository's own writer with every `withheldEvery`-th point Withheld.
 * Shared by the terrain runner's Withheld recovery tests.
 */
import { writeLas } from '../../src/convert/writeLas';
import type { GlobalPoints } from '../../src/convert/globalPoints';

/** The Withheld bit in the extended classification flags. */
export const WITHHELD_FLAG = 0b0100;

/** A 20 x 20 sloped plane at 0.5 spacing: enough for a real core, cheap enough for a unit test. */
export function smallPlane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 10; x += 0.5) {
    for (let y = 0; y < 10; y += 0.5) pts.push(x, y, 0.02 * x + 0.01 * y);
  }
  return Float32Array.from(pts);
}

/** A LAS file of `n` class 2 points on the same slope, one in `withheldEvery` Withheld. */
export function buildLasFile(name: string, n: number, withheldEvery: number): File {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const classification = new Uint8Array(n).fill(2);
  const classificationFlags = new Uint8Array(n);
  let i = 0;
  const side = Math.ceil(Math.sqrt(n));
  for (let r = 0; r < side && i < n; r++) {
    for (let c = 0; c < side && i < n; c++, i++) {
      x[i] = c * 0.5;
      y[i] = r * 0.5;
      z[i] = 0.02 * (c * 0.5) + 0.01 * (r * 0.5);
      if (i % withheldEvery === 0) classificationFlags[i] = WITHHELD_FLAG;
    }
  }
  const g: GlobalPoints = { count: n, x, y, z, classification, classificationFlags };
  const bytes = writeLas(g);
  return new File([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], name);
}
