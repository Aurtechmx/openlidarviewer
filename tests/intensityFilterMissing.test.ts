/**
 * A point whose intensity is missing is stored as 0 with ATTR_INTENSITY_INVALID
 * set. While the intensity filter is on it never passes, for any window; a
 * measured 0 still passes a window that holds 0; with the filter off nothing
 * changes. The CPU predicate (picks, lasso, empty-view count) and the shader's
 * per-point validity attribute agree point for point.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { loadPcd } from '../src/io/loadPcd';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, type PointCloud } from '../src/model/PointCloud';
import {
  INTENSITY_VALID_ATTRIBUTE, buildPointFilterAccept, intensityMeasuredAt, intensityValidityData, type PointFilterWindow,
} from '../src/render/pointFilterAccept';
import { bytesPerPoint, pointAttributeLayout, uploadedAttributesOf } from '../src/render/pointAttributeLayout';
import { Viewer } from '../src/render/Viewer';
import { F4, pcdBytes, type PcdValue } from './helpers/pcdBytes';

const FIELDS = [F4('x'), F4('y'), F4('z'), F4('intensity')];
const rows = (vals: PcdValue[]): PcdValue[][] => vals.map((v, i) => [i, 0, 0, v]);
const load = (fourth: PcdValue): Promise<PointCloud> => loadPcd(pcdBytes(FIELDS, rows([100, 200, 300, fourth]), 'ascii'));

function win(range?: [number, number]): PointFilterWindow {
  return {
    classActive: false, classMask: null,
    elevActive: false, elevAxisIdx: 2, elevMin: 0, elevMax: 0,
    intenActive: range !== undefined, intenMin: range?.[0] ?? 0, intenMax: range?.[1] ?? 0,
  };
}

/** Indices the CPU predicate keeps, the way every Viewer caller builds it. */
function keptCpu(pc: PointCloud, range?: [number, number]): number[] {
  const accept = buildPointFilterAccept(pc.positions, pc.classification, pc.intensity, win(range), pc.attributeInvalid);
  return Array.from({ length: pc.pointCount }, (_, i) => i).filter((i) => !accept || accept(i));
}

/** Indices the shader keeps: `mix(1, step(min,v)*step(v,max)*valid, enabled) > 0`, from the uploaded data. */
function keptGpu(pc: PointCloud, range?: [number, number]): number[] {
  const inten = Float32Array.from(pc.intensity!);
  const valid = intensityValidityData(pc.pointCount, pc.intensity, pc.attributeInvalid);
  const out: number[] = [];
  for (let i = 0; i < pc.pointCount; i++) {
    if (!range) { out.push(i); continue; }
    const v = inten[i];
    const inRange = (v >= range[0] ? 1 : 0) * (v <= range[1] ? 1 : 0) * (valid ? valid[i] : 1);
    if (inRange > 0) out.push(i);
  }
  return out;
}

describe('intensity filter with a missing intensity', () => {
  const cases: { label: string; fourth: PcdValue; windows: [string, [number, number] | undefined, number[]][] }[] = [
    { label: 'fourth point 400', fourth: 400, windows: [
      ['0..1', [0, 1], []], ['100..101', [100, 101], [0]], ['1000..2000', [1000, 2000], []], ['off', undefined, [0, 1, 2, 3]],
    ] },
    { label: 'fourth point a measured 0', fourth: 0, windows: [
      ['0..1', [0, 1], [3]], ['100..101', [100, 101], [0]], ['1000..2000', [1000, 2000], []], ['off', undefined, [0, 1, 2, 3]],
    ] },
    { label: 'fourth point missing (nan)', fourth: 'nan', windows: [
      ['0..1', [0, 1], []], ['100..101', [100, 101], [0]], ['1000..2000', [1000, 2000], []], ['off', undefined, [0, 1, 2, 3]],
    ] },
  ];
  for (const c of cases) {
    for (const [name, range, expected] of c.windows) {
      it(`${c.label}, window ${name}: CPU and shader keep the same points`, async () => {
        const pc = await load(c.fourth);
        expect(Array.from(pc.intensity!).slice(0, 3)).toEqual([100, 200, 300]);
        expect(keptCpu(pc, range)).toEqual(expected);
        expect(keptGpu(pc, range)).toEqual(expected);
      });
    }
  }

  it('the missing point stores 0 and is flagged, the measured zero is not', async () => {
    const missing = await load('nan');
    const zero = await load(0);
    expect(missing.intensity![3]).toBe(0);
    expect(missing.attributeInvalid![3] & ATTR_INTENSITY_INVALID).toBe(ATTR_INTENSITY_INVALID);
    expect(zero.intensity![3]).toBe(0);
    expect(zero.attributeInvalid).toBeUndefined();
  });

  it('a missing intensity is rejected for any window, even one spanning every value', async () => {
    const pc = await load('nan');
    const accept = buildPointFilterAccept(pc.positions, null, pc.intensity, win([-1e30, 1e30]), pc.attributeInvalid)!;
    expect([0, 1, 2, 3].map(accept)).toEqual([true, true, true, false]);
  });

  it('keeps the four-argument call working, treating every intensity as measured', async () => {
    const pc = await load('nan');
    const accept = buildPointFilterAccept(pc.positions, null, pc.intensity, win([0, 1]))!;
    expect(accept(3)).toBe(true);
    expect(buildPointFilterAccept(pc.positions, null, pc.intensity, win(), pc.attributeInvalid)).toBeUndefined();
  });

  it('ignores the mask while the intensity filter is off but another filter is on', () => {
    const positions = new Float32Array([0, 0, 1, 0, 0, 2]);
    const invalid = Uint8Array.from([0, ATTR_INTENSITY_INVALID]);
    const accept = buildPointFilterAccept(positions, null, new Uint16Array([0, 0]),
      { ...win(), elevActive: true, elevMin: 0, elevMax: 5 }, invalid)!;
    expect([accept(0), accept(1)]).toEqual([true, true]);
  });
});

describe('intensity validity attribute data', () => {
  it('is null for a cloud with no missing intensity, so nothing extra is uploaded', () => {
    expect(intensityValidityData(3, new Uint16Array(3), undefined)).toBeNull();
    expect(intensityValidityData(3, new Uint16Array(3), Uint8Array.from([0, ATTR_COLOUR_INVALID, 0]))).toBeNull();
    expect(intensityValidityData(3, null, Uint8Array.from([ATTR_INTENSITY_INVALID, 0, 0]))).toBeNull();
  });

  it('marks missing intensities 0 and measured ones 1, one float per point', () => {
    const mask = Uint8Array.from([0, ATTR_INTENSITY_INVALID, ATTR_COLOUR_INVALID, ATTR_COLOUR_INVALID | ATTR_INTENSITY_INVALID]);
    const data = intensityValidityData(4, new Uint16Array(4), mask);
    expect(data).toBeInstanceOf(Float32Array);
    expect(Array.from(data!)).toEqual([1, 0, 1, 0]);
  });

  it('treats points past the end of a short mask as measured', () => {
    expect(Array.from(intensityValidityData(3, new Uint16Array(3), Uint8Array.from([ATTR_INTENSITY_INVALID]))!)).toEqual([0, 1, 1]);
  });

  it('reads the per-point flag the same way the predicate does', () => {
    const mask = Uint8Array.from([0, ATTR_INTENSITY_INVALID]);
    expect([intensityMeasuredAt(mask, 0), intensityMeasuredAt(mask, 1), intensityMeasuredAt(undefined, 1)]).toEqual([true, false, true]);
  });

  it('counts the attribute in the uploaded bytes only when the mesh carries it', () => {
    const carrier = (...names: string[]) => ({ getAttribute: (n: string) => (names.includes(n) ? {} : undefined) });
    const plain = uploadedAttributesOf(carrier('aPos', 'aColor', 'aIntensity'));
    expect(plain).toEqual({ classification: false, intensity: true });
    expect(bytesPerPoint(plain)).toBe(28);
    const withValid = uploadedAttributesOf(carrier('aPos', 'aColor', 'aIntensity', INTENSITY_VALID_ATTRIBUTE));
    expect(pointAttributeLayout(withValid).map((a) => a.name)).toEqual(['aPos', 'aColor', 'aIntensity', 'aIntenValid']);
    expect(bytesPerPoint(withValid)).toBe(32);
  });
});

describe('the point mesh uploads validity only for clouds with a missing intensity', () => {
  type Built = { mesh: THREE.Mesh; material: THREE.PointsNodeMaterial };
  function fakeViewer() {
    const withValid = new WeakSet<THREE.PointsNodeMaterial>();
    const v = Object.assign(Object.create(Viewer.prototype) as object, {
      _pointSize: 2,
      _splatMode: 'classic',
      _antialiasing: false,
      _gaussianOpacityFactor: { value: 1 },
      _materialsWithClass: new WeakSet(),
      _materialsWithElev: new WeakSet(),
      _materialsWithInten: new WeakSet(),
      _materialsWithIntenValid: withValid,
      _applySizeMode: () => {},
    }) as unknown as { buildPointMesh(...a: unknown[]): Built };
    return { v, withValid };
  }
  const build = (pc: PointCloud) => {
    const { v, withValid } = fakeViewer();
    const h = v.buildPointMesh(pc.positions, new Uint8Array(pc.pointCount * 3), null, pc.intensity ?? null, pc.attributeInvalid ?? null);
    return { geometry: h.mesh.geometry, registered: withValid.has(h.material) };
  };

  it('a cloud with a missing intensity carries aIntenValid', async () => {
    const { geometry, registered } = build(await load('nan'));
    const attr = geometry.getAttribute(INTENSITY_VALID_ATTRIBUTE) as THREE.BufferAttribute;
    expect(Array.from(attr.array)).toEqual([1, 1, 1, 0]);
    expect(Array.from((geometry.getAttribute('aIntensity') as THREE.BufferAttribute).array)).toEqual([100, 200, 300, 0]);
    expect(registered).toBe(true);
  });

  it('a cloud whose intensities are all measured keeps the plain mesh', async () => {
    for (const fourth of [0, 400] as const) {
      const { geometry, registered } = build(await load(fourth));
      expect(geometry.getAttribute(INTENSITY_VALID_ATTRIBUTE)).toBeUndefined();
      expect(registered).toBe(false);
    }
  });
});

describe('the intensity mask in the size graph', () => {
  /** Every attribute name a TSL node graph reads. */
  function attributeNames(root: unknown): Set<string> {
    type N = { getChildren(): Iterable<N>; getAttributeName?: () => string; isNode?: boolean };
    const names = new Set<string>();
    const seen = new Set<N>();
    const walk = (n: N): void => {
      if (seen.has(n)) return;
      seen.add(n);
      if (typeof n.getAttributeName === 'function') names.add(n.getAttributeName());
      for (const c of n.getChildren()) walk(c);
    };
    walk(root as N);
    return names;
  }
  function multiplierFor(registered: boolean) {
    const material = new THREE.PointsNodeMaterial();
    const withValid = new WeakSet<THREE.PointsNodeMaterial>();
    if (registered) withValid.add(material);
    const v = Object.assign(Object.create(Viewer.prototype) as object, {
      _intenFilterEnabled: uniform(1), _intenFilterMin: uniform(0), _intenFilterMax: uniform(1),
      _materialsWithIntenValid: withValid,
    }) as unknown as { _intenMaskMultiplier(m: THREE.PointsNodeMaterial): unknown };
    return v._intenMaskMultiplier(material);
  }

  it('reads aIntenValid only for a mesh that carries it', () => {
    expect(attributeNames(multiplierFor(true))).toEqual(new Set(['aIntensity', 'aIntenValid']));
    expect(attributeNames(multiplierFor(false))).toEqual(new Set(['aIntensity']));
  });
});
