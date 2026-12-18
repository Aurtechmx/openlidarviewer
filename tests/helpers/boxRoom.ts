/**
 * A closed box room of W x D x H source units: floor, ceiling and four walls
 * sampled every `step`, for the space report and floor plan tests.
 */
export function boxRoom(W: number, D: number, H: number, step: number): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
  for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  return Float32Array.from(t);
}
