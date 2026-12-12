/**
 * floorPlanEnglishFrozen.test.ts
 *
 * The English floor plan sheet, byte for byte. These digests were taken before
 * the sheet's text moved into a language catalog, so English output can never
 * drift while other languages are added. A change to the English sheet is a
 * deliberate change: update the digests with it.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function room(W = 10, D = 8, H = 2.5, step = 0.1, partition = false): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
  for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  if (partition) {
    // An interior wall at x = W/2 with a 1 m doorway.
    for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) if (y < 3 || y > 4) t.push(W / 2, y, z);
  }
  return Float32Array.from(t);
}
function flat(): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= 6; x += 0.1) for (let y = 0; y <= 6; y += 0.1) t.push(x, y, 0);
  return Float32Array.from(t);
}

const MODELS = {
  room: extractFloorPlan(room(), { upAxis: 'z' }),
  twoRooms: extractFloorPlan(room(10, 8, 2.5, 0.1, true), { upAxis: 'z' }),
  noWalls: extractFloorPlan(flat(), { upAxis: 'z' }),
};

const FROZEN: Record<string, string> = {
  'noWalls:imperial:classic': 'fab5a8ce7bda68d011ca7b759529b8679702d5b5e757a13cd7837fc681151452',
  'noWalls:imperial:dark': '8718b197dfbf4b24b2830e1c941dffd2e14fa64453dbea5cad17e93eef47f5a1',
  'noWalls:imperial:light': 'a1fe044411b5fffb5ae5eab554d0337e924506aa931d981f9e2e2108ffcb650e',
  'noWalls:metric:classic': '0fd8cfa21b25e07d61961f18843113ac7931a4eb542bcacc097f430756ccf15d',
  'noWalls:metric:dark': '428501398e907cf97848e9b6abb5c0341e88af770a2fa87b239387c8f1b298e5',
  'noWalls:metric:light': '72f61326eafbb895d7993e2c0959aa1d78e9354ee8b740b1162aa646e5349efa',
  'room:imperial:classic': 'c8e5cbcaead494cb0d5ef46f1c6a73f44e5905fd82cf11aa040890f648a06a7c',
  'room:imperial:dark': '67306c55d65cae6ff7fa1c3dd3756e99eada4c9db08953a8093409052e6fa290',
  'room:imperial:light': 'b07a31961906460cc5050f4f2960549db7c1807e13e4db6b84f800e14fce895d',
  'room:metric:classic': 'feb2598441b16a3401ca69e0e8af9de6f643ceb58ba1e4715ed0baccb781a9ca',
  'room:metric:dark': '47ec4d8ba8596819d7307bf8b933ab191c76fd030b44642946a131f4722a70b5',
  'room:metric:light': 'c18877fde6dd85987b6397d0a6b2af10547d205fee9f311c18126e8244cea5c8',
  'twoRooms:imperial:classic': '366d152305327741657560040f186a1af159ba8e2d2b6258d07dbda9d474cefc',
  'twoRooms:imperial:dark': '10f2b7221511d97cf9a15fb8bdc74dea0b0706f568aa286d2ed9206d85e4c10e',
  'twoRooms:imperial:light': 'cef8e385e3991a813dbbdc9a7e6f65d263e04c5a84a3d62cb7949f595ab917d5',
  'twoRooms:metric:classic': '7025f98c41bf6b097a24199e43f88516b0a0caeeb65dc520d230fc5d5d53d848',
  'twoRooms:metric:dark': '5f74ec31fae9042858ce744cd0d7a6211c7f02fcbd6288514caaac32d15365d5',
  'twoRooms:metric:light': '5b0f6ae5b2f3707dd745a5d2bff50aa60aa2d1ebe726c95d83bdc24bd201d0f1',
};

describe('English floor plan sheets are unchanged', () => {
  for (const [name, model] of Object.entries(MODELS)) {
    for (const unitSystem of ['metric', 'imperial'] as const) {
      for (const style of ['classic', 'light', 'dark'] as const) {
        const key = `${name}:${unitSystem}:${style}`;
        it(key, () => {
          const svg = floorPlanSvg(model, { title: 'Room', dateText: '2026-06-05', unitSystem, ...(style === 'classic' ? {} : { style }) });
          if (process.env.OLV_PRINT_DIGESTS) console.log(`DIGEST ${key} ${sha(svg)}`);
          expect(sha(svg)).toBe(FROZEN[key]);
        });
      }
    }
  }
});
