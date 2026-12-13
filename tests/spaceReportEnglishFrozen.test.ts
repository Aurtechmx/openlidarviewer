/**
 * spaceReportEnglishFrozen.test.ts
 *
 * The English space and object reports, byte for byte. These digests were
 * taken before the report text moved into a language catalog, so English
 * output can never drift while other languages are added. A change to the
 * English report is a deliberate change: update the digests with it.
 * 2026-12-09: the spacing row reads "Spacing from density" (was "Mean spacing").
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSpaceReportPdf } from '../src/render/measure/spaceReportPdf';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { objectMetrics } from '../src/terrain/objectMetrics';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';

const loadFont = async (n: string): Promise<Uint8Array> =>
  new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const AT = '2026-06-05T12:00:00.000Z';

function room(W = 10, D = 8, H = 2.5, step = 0.1): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
  for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  return Float32Array.from(t);
}
function cube(): Float32Array {
  const t: number[] = [];
  for (let u = 0; u <= 4; u += 0.25)
    for (let w = 0; w <= 4; w += 0.25) t.push(u, w, 0, u, w, 4, u, 0, w, u, 4, w, 0, u, w, 4, u, w);
  return Float32Array.from(t);
}

const roomPos = room();
const roomSpace = spaceMetrics(roomPos, { upAxis: 'z', spaceKind: 'interior', hasRgb: true });
const roomPlan = extractFloorPlan(roomPos, { upAxis: 'z' });
const cubePos = cube();
const cubeSpace = spaceMetrics(cubePos, { upAxis: 'z', spaceKind: 'object' });
const cubeObject = objectMetrics(cubePos);
const unknownSpace = spaceMetrics(roomPos, { upAxis: 'z', spaceKind: 'interior', unitKnown: false });

const SPACE_REPORT_CASES = {
  interior: { space: roomSpace, name: 'Room', softwareVersion: '0.4.3', metricVersion: 'v0.4.1', generatedAt: AT, floorPlan: roomPlan },
  object: { space: cubeSpace, object: cubeObject, name: 'Box', softwareVersion: '0.4.3', metricVersion: 'v0.4.1', generatedAt: AT },
  unknownUnit: { space: unknownSpace, name: 'Room', softwareVersion: '0.4.3', metricVersion: 'v0.4.1', generatedAt: AT },
  empty: { space: null, name: 'Nothing', softwareVersion: '0.4.3', metricVersion: 'v0.4.1', generatedAt: AT },
} as const;

const FROZEN: Record<string, string> = {
  'empty:classic': '606d3daf6d7cfae11d3f4b85c0da1e14a515af381a463dcf136d172184354fd9',
  'empty:dark': 'c0ac7de24c8743a20ee546aa15329dba1044cda118065f69c9cbfbf790a4bb97',
  'empty:light': 'f7bddfe79900e8a89b2ef11a8feabc19157f42b5341e94a6a27253ca67d16f64',
  'interior:classic': '6bcfa29122a32f89725c5391d31a7b74c26402decf3a3f6dd5b98d16baadd26d',
  'interior:dark': 'ad96aa7267e6a11f20e690fe0106d3cdff9264e465ca38c58c0afb9d73fba5e7',
  'interior:light': 'b45c353429ea63cfdab60e77be9e3677ca86b76e73b10a658bfc14e3ff3084c7',
  'object:classic': '5259ec8f998e5f26de35bef12a3757cba58b36879472bbc6d9c03eb3115f7c9d',
  'object:dark': 'e76e6e0c0a09bdd2e324b84e3f15d3731d0942978793899460ecc96b1f806fab',
  'object:light': 'd37f241a4d41df22c592cf8b481d8a5bd04e2bb72dbccea5b66e7358fffdbd8b',
  'unknownUnit:classic': 'f24ce9d7ad72f923730b8c2865e550e6a86f898d7b5d88be2049f505d30de29d',
  'unknownUnit:dark': 'c1ef394a359fc391cfc3954b90a8d012836d1f1392f11301d6873befb1ef39f9',
  'unknownUnit:light': 'bfcc5120b6149634286ff4b35fa85938c5319d35d3174cefb025ca1f864fdd09',
};

describe('English space reports are unchanged', () => {
  for (const [name, input] of Object.entries(SPACE_REPORT_CASES)) {
    for (const style of ['classic', 'light', 'dark'] as const) {
      it(`${name} ${style}`, async () => {
        const bytes = await buildSpaceReportPdf(input as never, style === 'classic' ? {} : { style, loadFont });
        const key = `${name}:${style}`;
        if (process.env.OLV_PRINT_DIGESTS) console.log(`DIGEST ${key} ${sha(bytes)}`);
        expect(sha(bytes)).toBe(FROZEN[key]);
      }, 60_000);
    }
  }
});
