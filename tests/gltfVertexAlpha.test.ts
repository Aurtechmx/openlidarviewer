/**
 * A glTF COLOR_0 with alpha below 1 under a BLEND or MASK material is
 * transparency no export writes. The cloud records it, so a conversion needs
 * the reduced-copy choice and names the loss. Opaque alpha, and any alpha under
 * an OPAQUE material (where the format ignores it), keep the ordinary path.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { convertCloud } from '../src/convert/convertCloud';
import { toXyz } from '../src/io/exporters';
import type { PointCloud } from '../src/model/PointCloud';
import { GltfBuilder } from './helpers/gltfBuild';

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const RGB = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

type ColourType = 'float' | 'ubyte' | 'ushort';
const MAX = { float: 1, ubyte: 255, ushort: 65535 } as const;
const TYPE = { float: 5126, ubyte: 5121, ushort: 5123 } as const;

function alphaGltf(alphas: number[], alphaMode: string | undefined, colour: ColourType = 'float', vec3 = false): ArrayBuffer {
  const b = new GltfBuilder();
  const position = b.add({ values: POSITIONS, componentType: 5126, type: 'VEC3' });
  const values = RGB.flatMap((c, i) => (vec3 ? c : [...c, alphas[i]]).map((v) => Math.round(v * MAX[colour] * 1e6) / 1e6));
  const color = b.add({ values, componentType: TYPE[colour], type: vec3 ? 'VEC3' : 'VEC4', normalized: colour !== 'float' });
  return b.build({
    materials: [alphaMode === undefined ? {} : { alphaMode }],
    meshes: [{ primitives: [{ attributes: { POSITION: position, COLOR_0: color }, material: 0, mode: 0 }] }],
    nodes: [{ mesh: 0 }],
  });
}

function xyzRows(pc: PointCloud, allowSpectralLoss = false): number[][] {
  const { file, report } = convertCloud(pc, { format: 'xyz', allowSpectralLoss });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return new TextDecoder().decode(file!.bytes).trim().split('\n')
    .filter((l) => !l.startsWith('#')).map((l) => l.split(' ').map(Number));
}

const open = (bytes: ArrayBuffer): Promise<PointCloud> => loadGltf(bytes, 'gltf', 'a.gltf');

describe('glTF vertex alpha under a material that uses it', () => {
  for (const alphaMode of ['BLEND', 'MASK']) {
    for (const colour of ['float', 'ubyte', 'ushort'] as const) {
      it(`${alphaMode}, ${colour}: alpha 0, 0.5 and 1 needs a reduced copy`, async () => {
        const pc = await open(alphaGltf([0, 0.5, 1], alphaMode, colour));
        const control = await open(alphaGltf([1, 1, 1], alphaMode, colour));
        expect(Array.from(pc.colors!)).toEqual(Array.from(control.colors!));
        expect(pc.metadata?.spectral?.alpha).toBe(true);
        // BLEND draws alpha 0 and 0.5 see-through. MASK hides alpha below the
        // default 0.5 cutoff: a float 0.5 equals it and renders opaque, while
        // 8- and 16-bit 0.5 store as 127/255 and 32767/65535, just below it.
        const hidden = alphaMode === 'MASK' && colour === 'float' ? 1 : 2;
        expect(pc.metadata?.loadWarnings?.join(' ')).toContain(`${hidden} of 3 glTF vertices`);
        for (const format of ['las', 'xyz'] as const) {
          const refused = convertCloud(pc, { format });
          expect(refused.report.ok).toBe(false);
          expect(refused.file).toBeNull();
          expect(JSON.stringify(refused.report.log)).toContain('Transparency (alpha) is not written');
          const allowed = convertCloud(pc, { format, allowSpectralLoss: true });
          expect(allowed.report.ok).toBe(true);
          expect(JSON.stringify(allowed.report.log)).toContain('Reduced copy of the source. Transparency (alpha) is not written');
        }
        expect(xyzRows(pc, true)).toEqual(xyzRows(control));
        expect(toXyz(pc)).toContain('# reduced copy of the source: transparency (alpha) is not written');
      });
    }
  }
});

describe('glTF vertex colour that loses nothing', () => {
  const cases: [string, ArrayBuffer][] = [
    ['fully opaque alpha under BLEND', alphaGltf([1, 1, 1], 'BLEND')],
    ['fully opaque 8-bit alpha under MASK', alphaGltf([1, 1, 1], 'MASK', 'ubyte')],
    ['alpha below 1 under OPAQUE', alphaGltf([0, 0.5, 1], 'OPAQUE')],
    ['alpha below 1 under the default material mode', alphaGltf([0, 0.5, 1], undefined)],
    ['an RGB colour under BLEND', alphaGltf([], 'BLEND', 'float', true)],
  ];
  for (const [name, bytes] of cases) {
    it(name, async () => {
      const pc = await open(bytes);
      expect(pc.metadata?.spectral).toBeUndefined();
      expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
      expect(convertCloud(pc, { format: 'las' }).report.ok).toBe(true);
      expect(convertCloud(pc, { format: 'xyz' }).report.ok).toBe(true);
      expect(toXyz(pc)).not.toContain('transparency');
    });
  }
});
