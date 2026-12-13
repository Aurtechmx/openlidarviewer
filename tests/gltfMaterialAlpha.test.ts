/**
 * A glTF material's opacity decides whether points are see-through or hidden:
 * the effective alpha is the COLOR_0 alpha (1 without one) times the base
 * colour factor alpha. Under OPAQUE alpha is ignored; under BLEND a point below
 * 1 is see-through; under MASK a point below alphaCutoff is hidden, and one
 * equal to it renders opaque. Lost transparency makes an export need the
 * reduced-copy choice and names the loss; geometry and RGB are kept.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { convertCloud } from '../src/convert/convertCloud';
import { toXyz } from '../src/io/exporters';
import type { PointCloud } from '../src/model/PointCloud';
import { GltfBuilder } from './helpers/gltfBuild';

const SIDE = 11;
const N = SIDE * SIDE;

interface MaterialCase {
  alphaMode: 'OPAQUE' | 'BLEND' | 'MASK';
  factor?: number;
  cutoff?: number;
  vertexAlpha?: number;
  texture?: boolean;
}

function materialGltf(c: MaterialCase): ArrayBuffer {
  const positions: number[] = [];
  const colours: number[] = [];
  for (let i = 0; i < N; i++) {
    positions.push(i % SIDE, Math.floor(i / SIDE), 0);
    colours.push((i % SIDE) / (SIDE - 1), Math.floor(i / SIDE) / (SIDE - 1), 0.5, c.vertexAlpha ?? 1);
  }
  const b = new GltfBuilder();
  const position = b.add({ values: positions, componentType: 5126, type: 'VEC3' });
  const color = b.add({ values: colours, componentType: 5126, type: 'VEC4' });
  const pbr: Record<string, unknown> = {};
  if (c.factor !== undefined) pbr.baseColorFactor = [1, 1, 1, c.factor];
  if (c.texture) pbr.baseColorTexture = { index: 0 };
  const material: Record<string, unknown> = { alphaMode: c.alphaMode, pbrMetallicRoughness: pbr };
  if (c.cutoff !== undefined) material.alphaCutoff = c.cutoff;
  // A 1x1 PNG, never decoded by the loader: only its binding is read.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  return b.build({
    materials: [material],
    ...(c.texture ? {
      textures: [{ source: 0 }],
      images: [{ uri: `data:image/png;base64,${png}` }],
    } : {}),
    meshes: [{ primitives: [{ attributes: { POSITION: position, COLOR_0: color }, material: 0, mode: 0 }] }],
    nodes: [{ mesh: 0 }],
  });
}

const open = (c: MaterialCase): Promise<PointCloud> => loadGltf(materialGltf(c), 'gltf', 'a.gltf');
const control = (): Promise<PointCloud> => open({ alphaMode: 'OPAQUE' });

function xyzBody(pc: PointCloud, allowSpectralLoss = false): string {
  const { file, report } = convertCloud(pc, { format: 'xyz', allowSpectralLoss });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return new TextDecoder().decode(file!.bytes).split('\n').filter((l) => !l.startsWith('#')).join('\n');
}

describe('glTF material opacity that loses nothing', () => {
  const cases: [string, MaterialCase][] = [
    ['OPAQUE with base colour factor alpha 0.25', { alphaMode: 'OPAQUE', factor: 0.25 }],
    ['BLEND with base colour factor alpha 1', { alphaMode: 'BLEND', factor: 1 }],
    ['MASK with factor alpha equal to the 0.5 cutoff', { alphaMode: 'MASK', factor: 0.5, cutoff: 0.5 }],
    ['MASK with vertex alpha 0.75 and factor 1', { alphaMode: 'MASK', factor: 1, vertexAlpha: 0.75 }],
  ];
  for (const [name, c] of cases) {
    it(name, async () => {
      const pc = await open(c);
      expect(pc.metadata?.spectral).toBeUndefined();
      expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
      expect(convertCloud(pc, { format: 'las' }).report.ok).toBe(true);
      expect(convertCloud(pc, { format: 'xyz' }).report.ok).toBe(true);
      expect(toXyz(pc)).not.toContain('transparency');
    });
  }
});

describe('glTF material opacity that is lost', () => {
  const cases: [string, MaterialCase, string, string][] = [
    [
      'BLEND with base colour factor alpha 0.25',
      { alphaMode: 'BLEND', factor: 0.25 },
      '121 of 121 glTF vertices are see-through under a BLEND material (from material opacity)',
      'Transparency (alpha) is not written (from material opacity: 121 points see-through)',
    ],
    [
      'MASK with cutoff 0.5 and factor alpha 0.25',
      { alphaMode: 'MASK', factor: 0.25, cutoff: 0.5 },
      "121 of 121 glTF vertices fall below a MASK material's alpha cutoff, so the asset hides them (from material opacity)",
      "Transparency (alpha) is not written (from material opacity: 121 points that the material's alpha cutoff hides are written as visible points)",
    ],
  ];
  for (const [name, c, warning, loss] of cases) {
    it(name, async () => {
      const pc = await open(c);
      const ref = await control();
      expect(Array.from(pc.positions)).toEqual(Array.from(ref.positions));
      expect(Array.from(pc.colors!)).toEqual(Array.from(ref.colors!));
      expect(pc.metadata?.spectral?.alpha).toBe(true);
      expect(pc.metadata?.loadWarnings?.join(' ')).toContain(warning);
      for (const format of ['las', 'xyz'] as const) {
        const refused = convertCloud(pc, { format });
        expect(refused.report.ok).toBe(false);
        expect(refused.file).toBeNull();
        expect(JSON.stringify(refused.report.log)).toContain(loss);
        const allowed = convertCloud(pc, { format, allowSpectralLoss: true });
        expect(allowed.report.ok).toBe(true);
        expect(JSON.stringify(allowed.report.log)).toContain(`Reduced copy of the source. ${loss}`);
      }
      expect(xyzBody(pc, true)).toEqual(xyzBody(ref));
    });
  }

  it('BLEND with a base colour texture discloses that texture alpha is not read', async () => {
    const pc = await open({ alphaMode: 'BLEND', texture: true });
    expect(pc.metadata?.spectral?.alpha).toBe(true);
    expect(pc.metadata?.loadWarnings?.join(' ')).toContain('base colour texture whose alpha is not read');
    const refused = convertCloud(pc, { format: 'xyz' });
    expect(refused.report.ok).toBe(false);
    expect(JSON.stringify(refused.report.log)).toContain("the base colour texture's alpha was not read for 121 points");
  });

  it('OPAQUE with a base colour texture keeps the ordinary path', async () => {
    const pc = await open({ alphaMode: 'OPAQUE', texture: true });
    expect(pc.metadata?.spectral).toBeUndefined();
    expect(convertCloud(pc, { format: 'xyz' }).report.ok).toBe(true);
  });
});
