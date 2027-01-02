/**
 * meshUpReading.test.ts
 *
 * The up axis of a PLY or OBJ with no coordinate system, read from its points
 * (`terrain/meshUpReading.ts`), the user's choice over it (`model/meshUp.ts`),
 * and what the app says about both (`app/upAxisControl.ts`). Each shape is
 * built Z-up and read in both storage orders, turned about the vertical.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readMeshUp, withUpReading } from '../src/terrain/meshUpReading';
import { loadPly } from '../src/io/loadPly';
import { loadObj } from '../src/io/loadObj';
import { PointCloud } from '../src/model/PointCloud';
import {
  carryMeshUp, chooseMeshUp, chosenMeshUp, meshUpChoicesToSave, meshUpOf, parseMeshUpChoices, restoreMeshUpChoices, settleMeshUp, type MeshUpSource,
} from '../src/model/meshUp';
import { upAxisControlOf, upAxisNotice } from '../src/app/upAxisControl';
import { localCrs, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import { resolveLayerUpFrame } from '../src/geo/frame/layerUpFrame';
import { voxelDownsample } from '../src/process/voxelDownsample';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Shape = (r: () => number) => Array<[number, number, number]>;

/** Points on the six faces of a box, by face area, with 5 mm of noise. */
function box(r: () => number, w: number, d: number, h: number, n: number, x0 = 0, y0 = 0, z0 = 0): Array<[number, number, number]> {
  const faces = [w * d, w * d, w * h, w * h, d * h, d * h];
  const total = faces.reduce((a, b) => a + b, 0);
  return faces.flatMap((area, f) => Array.from({ length: Math.round((n * area) / total) }, (): [number, number, number] => {
    const [a, b, e] = [r(), r(), (r() - 0.5) * 0.01];
    if (f < 2) return [x0 + a * w, y0 + b * d, z0 + f * h + e];
    if (f < 4) return [x0 + a * w, y0 + (f - 2) * d + e, z0 + b * h];
    return [x0 + (f - 4) * w + e, y0 + a * d, z0 + b * h];
  }));
}

const SHAPES: Record<string, Shape> = {
  'a room': (r) => box(r, 6, 8, 2.8, 12000),
  'a long corridor': (r) => box(r, 30, 2, 2.6, 12000),
  'two storeys': (r) => [...box(r, 12, 9, 2.7, 9000), ...box(r, 12, 9, 2.7, 9000, 0, 0, 3)],
  'sloping ground': (r) => Array.from({ length: 12000 }, (): [number, number, number] => { const x = r() * 60; const y = r() * 60; return [x, y, 0.05 * x + 0.5 * Math.sin(y / 9) + r() * 0.05]; }),
  'a steep slope': (r) => Array.from({ length: 12000 }, (): [number, number, number] => { const x = r() * 60; const y = r() * 60; return [x, y, 0.35 * x + 2 * Math.sin(y / 7)]; }),
  'a wooded slope': (r) => Array.from({ length: 12000 }, (): [number, number, number] => { const x = r() * 50; const ground = 0.06 * x; return [x, r() * 50, r() < 0.3 ? ground : ground + 4 + r() * 12]; }),
};

/** The shape turned about the vertical and written with Z or with Y as its up axis. */
function stored(shape: Shape, axis: 'y' | 'z', degrees: number): Float32Array {
  const a = (degrees * Math.PI) / 180;
  const out: number[] = [];
  for (const [x, y, z] of shape(rng(5))) {
    const e = x * Math.cos(a) - y * Math.sin(a);
    const n = x * Math.sin(a) + y * Math.cos(a);
    if (axis === 'z') out.push(e, n, z); else out.push(e, z, -n);
  }
  return Float32Array.from(out);
}

const UTM = { kind: 'projected', epsg: 32613, name: 'UTM 13N', linearUnit: 'metre', linearUnitToMetres: 1 } as unknown as ResolvedCrs;
let files = 0;
/** A fingerprint no other test uses: choices are kept by fingerprint for the page. */
const digest = (): string => `sha256:${String(++files).padStart(64, '0')}`;
const scan = (reading?: 'y' | 'z' | 'unclear', sourceDigest: string | null = digest()): MeshUpSource & { sourceDigest: string | null; sourceFormat: string } =>
  ({ sourceFormat: 'ply', sourceDigest, metadata: reading ? { upReading: reading } : {} });

describe('the up axis read from the points', () => {
  for (const [name, shape] of Object.entries(SHAPES)) {
    it.each(['y', 'z'] as const)(`${name}, stored %s up, at four headings`, (axis) => {
      expect([10, 30, 45, 70].map((d) => readMeshUp(stored(shape, axis, d)))).toEqual([axis, axis, axis, axis]);
    });
  }

  it('is not clear for a corridor square to the axes, whose walls hold as many points at one level as its floor', () => {
    for (const axis of ['y', 'z'] as const) expect(readMeshUp(stored(SHAPES['a long corridor']!, axis, 0))).toBeNull();
  });

  it('reads a bare wall square to the axes as ground, the layout it shares with flat ground', () => {
    const r = rng(7);
    const wall = Float32Array.from(Array.from({ length: 6000 }, () => [r() * 40, r() * 0.3, r() * 30]).flat());
    expect(readMeshUp(wall)).toBe('y');
  });

  it('is not clear for a ball, and absent for a few points', () => {
    const r = rng(3);
    const ball = Float32Array.from(Array.from({ length: 6000 }, () => {
      const u = r() * 2 - 1; const t = r() * 2 * Math.PI; const s = Math.sqrt(1 - u * u);
      return [s * Math.cos(t), s * Math.sin(t), u];
    }).flat());
    expect(readMeshUp(ball)).toBeNull();
    expect(withUpReading(ball, undefined)).toEqual({ upReading: 'unclear' });
    expect(withUpReading(ball.subarray(0, 300), undefined)).toBeUndefined();
  });

  /** A tube of radius `w` and height `h` standing on the origin. */
  const tube = (r: () => number, w: number, h: number, n: number): Array<[number, number, number]> => Array.from({ length: n }, () => {
    const t = r() * 2 * Math.PI;
    return [w * Math.cos(t), w * Math.sin(t), r() * h];
  });
  const crown = (r: () => number): Array<[number, number, number]> => Array.from({ length: 8000 }, () => {
    const u = r() * 2 - 1; const t = r() * 2 * Math.PI; const s = Math.sqrt(1 - u * u) * Math.cbrt(r());
    return [2.5 * s * Math.cos(t), 2.5 * s * Math.sin(t), 7 + 3 * u];
  });
  const ROUND: Record<string, Shape> = {
    'a pole': (r) => tube(r, 0.1, 6, 8000),
    'a column': (r) => tube(r, 0.5, 4, 8000),
    'a tree': (r) => [...tube(r, 0.15, 4, 2000), ...crown(r)],
  };
  it.each(Object.keys(ROUND))('is not clear for %s, which has as many points at a few X values as at a few values of the other level axis', (name) => {
    for (const axis of ['y', 'z'] as const) expect([0, 10, 45, 70].map((d) => readMeshUp(stored(ROUND[name]!, axis, d)))).toEqual([null, null, null, null]);
  });

  it('follows the ground a pole stands on', () => {
    const onGround: Shape = (r) => [...tube(r, 0.1, 6, 6000), ...Array.from({ length: 2000 }, (): [number, number, number] => {
      const t = r() * 2 * Math.PI; const d = 1.5 * Math.sqrt(r());
      return [d * Math.cos(t), d * Math.sin(t), r() * 0.02];
    })];
    for (const axis of ['y', 'z'] as const) expect([0, 10, 45, 70].map((d) => readMeshUp(stored(onGround, axis, d)))).toEqual([axis, axis, axis, axis]);
  });

  it('ignores points that are not finite', () => {
    const p = stored(SHAPES['a room']!, 'z', 20);
    for (let i = 0; i < 300; i += 3) p[i] = NaN;
    expect(readMeshUp(p)).toBe('z');
  });

  it('is recorded by both loaders and kept by a voxel downsample', async () => {
    const p = stored(SHAPES['a room']!, 'z', 20);
    const rows = Array.from({ length: p.length / 3 }, (_, i) => `${p[i * 3]} ${p[i * 3 + 1]} ${p[i * 3 + 2]}`);
    const bytes = (t: string): ArrayBuffer => new TextEncoder().encode(t).buffer as ArrayBuffer;
    const ply = await loadPly(bytes(`ply\nformat ascii 1.0\nelement vertex ${rows.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${rows.join('\n')}\n`), 'room.ply');
    const obj = await loadObj(bytes(`${rows.map((r) => `v ${r}`).join('\n')}\n`), 'room.obj');
    expect([ply.metadata?.upReading, obj.metadata?.upReading]).toEqual(['z', 'z']);
    expect(voxelDownsample(ply, 0.2).metadata?.upReading).toBe('z');
  });
});

describe('the chosen axis', () => {
  it('wins over the reading, and clearing it goes back to the points', () => {
    const s = scan('z');
    expect(resolveLayerUpFrame({ format: 'ply', crs: null, ...meshUpOf(s) })).toEqual({ ok: true, axis: 'z', basis: 'detected' });
    chooseMeshUp(s, 'y');
    expect(resolveLayerUpFrame({ format: 'ply', crs: null, ...meshUpOf(s) })).toEqual({ ok: true, axis: 'y', basis: 'chosen' });
    chooseMeshUp(s, null);
    expect(meshUpOf(s)).toEqual({ detected: 'z' });
  });

  it('never overrides a coordinate system or a specification', () => {
    const mesh = { chosen: 'y', detected: 'y' } as const;
    expect(resolveLayerUpFrame({ format: 'ply', crs: UTM, ...mesh })).toMatchObject({ axis: 'z', basis: 'crs' });
    expect(resolveLayerUpFrame({ format: 'las', crs: null, ...mesh })).toMatchObject({ axis: 'z', basis: 'specification' });
    expect(resolveLayerUpFrame({ format: 'glb', crs: null, chosen: 'z', detected: 'z' })).toMatchObject({ axis: 'y', basis: 'specification' });
  });

  it('follows the file: the same bytes opened again keep it, and a scan made from it carries it', () => {
    const d = digest();
    chooseMeshUp(scan('z', d), 'y');
    expect(chosenMeshUp(scan('z', d))).toBe('y');
    const unhashed = scan('z', null);
    chooseMeshUp(unhashed, 'y');
    expect(chosenMeshUp(carryMeshUp(scan('z', null), unhashed))).toBe('y');
    expect(chosenMeshUp(scan('z', null))).toBeNull();
  });
});

describe('the chosen axis in a session', () => {
  const base = { upAxis: 'y', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [] } as unknown as InspectionSession;
  const roundTrip = (choices: unknown): InspectionSession => parseSession(JSON.stringify({ ...JSON.parse(serializeSession(base)) as object, upChoices: choices }));

  it('is saved by fingerprint and read back', () => {
    const s = scan('unclear');
    expect(meshUpChoicesToSave([s, undefined])).not.toContainEqual(expect.objectContaining({ content: s.sourceDigest }));
    chooseMeshUp(s, 'z');
    const saved = meshUpChoicesToSave([s]).filter((c) => c.content === s.sourceDigest);
    expect(saved).toEqual([{ content: s.sourceDigest, axis: 'z' }]);
    expect(parseSession(serializeSession({ ...base, upChoices: saved })).upChoices).toEqual(saved);
    expect(JSON.parse(serializeSession(base))).not.toHaveProperty('upChoices');
  });

  it('is left out of the next save once it is set back to the points, also when a session brought it', () => {
    const s = scan('z');
    restoreMeshUpChoices([{ content: s.sourceDigest!, axis: 'y' }]);
    settleMeshUp(s);
    expect(meshUpChoicesToSave([s])).toContainEqual({ content: s.sourceDigest, axis: 'y' });
    chooseMeshUp(s, null);
    expect(chosenMeshUp(s)).toBeNull();
    expect(meshUpChoicesToSave([s]).map((c) => c.content)).not.toContain(s.sourceDigest);
  });

  it('applies to an open file, and to one hashed or opened later', () => {
    const open = scan('z');
    const d = digest();
    const waiting = scan('z', null) as { sourceDigest: string | null } & MeshUpSource;
    expect(restoreMeshUpChoices([{ content: open.sourceDigest!, axis: 'y' }, { content: d, axis: 'y' }])).toBe(true);
    expect(chosenMeshUp(open)).toBe('y');
    expect(settleMeshUp(waiting)).toBe(false);
    (waiting as { sourceDigest: string | null }).sourceDigest = d;
    expect(settleMeshUp(waiting)).toBe(true);
    expect(settleMeshUp(waiting)).toBe(false);
    expect(chosenMeshUp(waiting)).toBe('y');
    // The same session again changes nothing.
    expect(restoreMeshUpChoices([{ content: d, axis: 'y' }])).toBe(false);
  });

  it('keeps the choice for a file of the session that stays closed', () => {
    const d = digest();
    restoreMeshUpChoices([{ content: d, axis: 'z' }]);
    expect(meshUpChoicesToSave([])).toContainEqual({ content: d, axis: 'z' });
  });

  it('drops entries that do not name a file and an axis', () => {
    const good = { content: 'sha256:aa', axis: 'z' };
    expect(roundTrip([good, { content: '', axis: 'z' }, { content: 'b', axis: 'x' }, { content: 'c'.repeat(300), axis: 'y' }, null, 5]).upChoices).toEqual([good]);
    expect(roundTrip('y').upChoices).toBeUndefined();
    expect(parseMeshUpChoices([])).toBeUndefined();
  });
});

describe('what the app says about the axis', () => {
  let s: ReturnType<typeof scan>;
  beforeEach(() => { s = scan('z'); });

  it('offers the choice only where neither the format nor a coordinate system settles it', () => {
    expect(upAxisControlOf(s, null)).toEqual({ reading: 'z', chosen: null });
    expect(upAxisControlOf(s, localCrs())).toEqual({ reading: 'z', chosen: null });
    expect(upAxisControlOf(s, UTM)).toBeNull();
    expect(upAxisControlOf({ ...s, sourceFormat: 'las' }, null)).toBeNull();
    expect(upAxisControlOf({ ...s, sourceFormat: 'glb' }, null)).toBeNull();
  });

  it('names the axis read from the points and offers the other one, and says nothing without a reading or after a choice', () => {
    const picked: Array<string | null> = [];
    const choose = (axis: 'y' | 'z' | null): void => void picked.push(axis);
    for (const reading of ['z', 'y', 'unclear'] as const) upAxisNotice({ reading, chosen: null, choose })!.onClick();
    expect(picked).toEqual(['y', 'z', 'z']);
    expect(upAxisNotice({ reading: 'z', chosen: null, choose })).toMatchObject({ text: 'Up axis read from the points: Z.', label: 'Use Y up' });
    expect(upAxisNotice({ reading: 'y', chosen: null, choose })).toMatchObject({ text: 'Up axis read from the points: Y.', label: 'Use Z up' });
    expect(upAxisNotice({ reading: 'unclear', chosen: null, choose })!.text).toBe('Up axis not clear from the points, read as Y.');
    for (const c of [{ reading: undefined, chosen: null }, { reading: 'y', chosen: 'z' }, { reading: 'z', chosen: 'z' }] as const) {
      expect(upAxisNotice({ ...c, choose })).toBeNull();
    }
  });

  it('names the axis of a file opened from disk: a room stored Y up, and not a file with too few points to read', async () => {
    const notice = async (points: number): Promise<string | undefined> => {
      const rows = SHAPES['a room']!(rng(5)).slice(0, points).map(([x, y, z]) => `${x.toFixed(3)} ${z.toFixed(3)} ${(-y).toFixed(3)}`);
      const text = `ply\nformat ascii 1.0\nelement vertex ${rows.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${rows.join('\n')}\n`;
      const control = upAxisControlOf(await loadPly(new TextEncoder().encode(text).buffer as ArrayBuffer, 'room.ply'), null)!;
      return upAxisNotice({ ...control, choose: () => {} })?.text;
    };
    expect(await notice(12000)).toBe('Up axis read from the points: Y.');
    expect(await notice(150)).toBeUndefined();
  });
});

describe('a point cloud built without a reading', () => {
  it('keeps the format rule', () => {
    const c = new PointCloud({ positions: new Float32Array(9), origin: [0, 0, 0], sourceFormat: 'ply', name: 'x.ply' });
    expect(resolveLayerUpFrame({ format: 'ply', crs: null, ...meshUpOf(c) })).toEqual({ ok: true, axis: 'y', basis: 'explicit' });
  });
});
