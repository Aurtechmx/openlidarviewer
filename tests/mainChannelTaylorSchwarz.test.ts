/**
 * Taylor-Schwarz slope on two measured main-channel profiles that each cross
 * one reach of filled flat.
 *
 * The heights are a drainage package's main-channel stations (distance from
 * the divide end, filled height above the outlet). On the routed surface a
 * filled flat is not exactly level: Priority-Flood tilts it by the smallest
 * step a float can hold, so the flat reach falls by about 1e-13 m. That reach
 * must still take the declared floor slope (1e-4), or one reach dominates the
 * sum and the slope prints as 0.0 %.
 *
 * Expected values, recomputed outside the app from the same stations with
 * numpy (np.interp, 10 equal reaches, floor max(S, 1e-4)): 0.13362641 % and
 * 0.22853822 %.
 */

import { describe, expect, it } from 'vitest';
import { TAYLOR_SCHWARZ_FLOOR_SLOPE, taylorSchwarzSlope } from '../src/simulation/flowPulse/watershed/mainChannel';

const LONG_DISTANCE_M = [
    0, 1.635, 3.947, 6.259, 7.894, 10.206, 12.518, 14.153, 16.465, 18.777, 21.089, 22.724, 25.036, 27.348,
    28.983, 30.618, 32.93, 35.242, 36.877, 38.512, 40.147, 42.459, 44.771, 46.406, 48.041, 49.676, 51.311,
    53.623, 55.935, 58.247, 59.882, 62.194, 64.506, 66.818, 69.13, 70.765, 72.4, 74.035, 76.347, 78.659,
    80.294, 82.606, 84.241, 86.553, 88.188, 89.823, 91.457, 93.092, 95.404, 97.716, 99.351, 101.663, 103.975,
    105.61, 107.922, 109.557, 111.869, 114.182, 115.816, 117.451, 119.086, 120.721, 122.356, 123.991,
    125.626, 127.938, 130.25, 132.562, 134.874, 137.186, 139.498, 141.81, 143.445, 145.08, 146.715, 149.027,
    150.662, 152.297, 154.609, 156.921, 159.233, 161.545, 163.857, 166.169, 168.481, 170.793, 173.105,
    174.74, 176.375, 178.01, 179.645, 181.957, 183.592, 185.227, 187.539, 189.851, 192.163, 194.475, 196.787,
    198.422, 200.734, 203.046, 204.681, 206.993, 209.305, 211.617, 213.252, 215.564, 217.876, 220.189,
    222.501, 224.813, 227.125, 228.76, 231.072, 232.707, 235.019, 236.654,
];
const LONG_FILLED_M = [
    1.1925, 1.142, 1.0815, 1.0115, 0.9965, 0.918, 0.901, 0.882, 0.875, 0.875, 0.872, 0.86, 0.838, 0.838,
    0.838, 0.838, 0.8345, 0.824, 0.824, 0.824, 0.824, 0.824, 0.804, 0.792, 0.792, 0.79, 0.784, 0.784, 0.784,
    0.784, 0.768, 0.7495, 0.748, 0.748, 0.711, 0.711, 0.695, 0.695, 0.695, 0.695, 0.695, 0.695, 0.695, 0.695,
    0.695, 0.695, 0.695, 0.695, 0.6275, 0.6275, 0.6275, 0.627, 0.627, 0.621, 0.615, 0.615, 0.615, 0.615,
    0.615, 0.614, 0.594, 0.5845, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582,
    0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.582, 0.572,
    0.572, 0.57, 0.57, 0.5615, 0.5615, 0.5615, 0.5615, 0.5615, 0.5615, 0.535, 0.364, 0.364, 0.364, 0.3195,
    0.3105, 0.31, 0.2995, 0.2995, 0.2995, 0.2995, 0.2995, 0.228, 0.114, 0.044, 0.001, 0.001, 0.001, 0.001, 0,
    0,
];
const SHORT_DISTANCE_M = [0, 1.635, 3.27, 4.905, 7.217, 9.529, 11.841];
const SHORT_FILLED_M = [0.24, 0.168, 0.0635, 0.056, 0.056, 0.012, 0];

/** The stations as the routed surface holds them: every station a hair above the next. */
function routed(heights: readonly number[], step: number): Float64Array {
  const n = heights.length;
  return Float64Array.from(heights, (h, i) => h + (n - 1 - i) * step);
}

describe('Taylor-Schwarz slope on a channel over a filled flat', () => {
  it('gives 0.134 % on the 236.65 m channel, flat reach on the floor slope', () => {
    const d = Float64Array.from(LONG_DISTANCE_M);
    expect(taylorSchwarzSlope(d, Float64Array.from(LONG_FILLED_M), 236.654) * 100).toBeCloseTo(0.13362641, 6);
    expect(taylorSchwarzSlope(d, routed(LONG_FILLED_M, 1e-13), 236.654) * 100).toBeCloseTo(0.13362641, 6);
  });

  it('gives 0.228 % on the 11.84 m channel, flat reach on the floor slope', () => {
    const d = Float64Array.from(SHORT_DISTANCE_M);
    expect(taylorSchwarzSlope(d, Float64Array.from(SHORT_FILLED_M), 11.841) * 100).toBeCloseTo(0.22853822, 6);
    expect(taylorSchwarzSlope(d, routed(SHORT_FILLED_M, 1e-13), 11.841) * 100).toBeCloseTo(0.22853822, 6);
  });

  it('never falls below the floor slope', () => {
    const d = Float64Array.from([0, 5, 10]);
    expect(taylorSchwarzSlope(d, Float64Array.from([2e-12, 1e-12, 0]), 10)).toBeCloseTo(TAYLOR_SCHWARZ_FLOOR_SLOPE, 15);
  });
});
