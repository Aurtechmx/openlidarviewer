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
  'noWalls:imperial:classic': '7195698aabf4e10bfc6c009eb8395f47acfde14b302e3a77392929b721bf880b',
  'noWalls:imperial:dark': 'e30abdc96541bf7062a00d7508d0d2d6952e3e1e6cb508e5094d0e5a952a6296',
  'noWalls:imperial:light': '0ae2ce74f7748da79f46d4faf10e9ad81c4d8372af1859acbdd430b2c231f461',
  'noWalls:metric:classic': '9f4569f6ad8aafd0dc8fc0b7539cd33e37171cd98e398dd1ae3d26be79d63716',
  'noWalls:metric:dark': '0b8666cff5ccc9d661847d50dba5af9f491942445e67d6b3d4022e6618598141',
  'noWalls:metric:light': '13826408490e5398ac8cc4a3133f8e45792c009b43080eb109f5d40f376ffcbf',
  'room:imperial:classic': '876cb1ff8b30052e45747c7e81c30be2d30b29f84f6ba43bd7609ec0c0653cab',
  'room:imperial:dark': '42814af11ceade4afeea534f174d9eff02572359c828f7008b32566149e4c1f2',
  'room:imperial:light': '7c859b3c674898d97e205f555a77265a4703623556a51aa25aec6e94773e8e4b',
  'room:metric:classic': 'b98a2e0a6debb9a042e112a68b33093c5e46aa17abe565996d6e8ccfa9253ffd',
  'room:metric:dark': 'b2240630d0df5013ffabb221e8aa516cef1d2a03edbab636efe5daa16b6ca6ec',
  'room:metric:light': '95592213b37d177bd54b1117e152751147baa0454de494d13bc301eee35433b9',
  'twoRooms:imperial:classic': '419a540b34ff39bd5a2ffea86bad99ac5fc905005d206e49fb4f9e992ffc64b9',
  'twoRooms:imperial:dark': '281685cc70d7581629d26438b12114db3b56abce83ac9a66690f8ad499929692',
  'twoRooms:imperial:light': '1737ca0b65642c2b2d63cb4b41ef0f7b5076a33be7d120339cfc843b0952cb7f',
  'twoRooms:metric:classic': '3d8117fd563e8456be3ffbcf8d2ed1780c058a4a96b72c284d4f77fc5523c8d1',
  'twoRooms:metric:dark': '7d8e742f0c9106da253e14498fe686b287654931cd4ff2d7225e76f8de7b7e39',
  'twoRooms:metric:light': 'c6db224bc5dace7745b6e87ecfaaefabb94c669f0455d2abea4f2e0d2fdae668',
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
