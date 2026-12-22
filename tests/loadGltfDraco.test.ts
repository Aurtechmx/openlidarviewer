/**
 * loadGltfDraco.test.ts: a glTF or GLB whose primitives are Draco-compressed
 * opens with the decoder bundled in the app. The decoded positions equal the
 * source within the quantisation step the encoder was given, no request is
 * made while it loads, and the vertex limits hold before attributes are read
 * out of the decoder.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadGltf } from '../src/io/loadGltf';
import { LoadError, describeLoadError } from '../src/io/loadErrors';
import { DRACO, assembleGlb, dracoDoc, encodeDraco } from './helpers/dracoGlb';
import { floatPoints } from './helpers/meshoptGlb';

const fixture = (name: string): ArrayBuffer => {
  const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** Vertices as sorted "x,y,z" rows: Draco does not keep vertex order. */
const rows = (xyz: ArrayLike<number>, digits = 9): string[] => {
  const out: string[] = [];
  for (let i = 0; i < xyz.length; i += 3) out.push([xyz[i], xyz[i + 1], xyz[i + 2]].map((v) => Number(v).toFixed(digits)).join(','));
  return out.sort();
};

/** Largest distance from each decoded vertex to its nearest source vertex, per axis. */
function worstAxisError(decoded: ArrayLike<number>, source: ArrayLike<number>): number {
  let worst = 0;
  for (let i = 0; i < decoded.length; i += 3) {
    let best = Infinity;
    for (let j = 0; j < source.length; j += 3) {
      const d = Math.max(
        Math.abs(decoded[i] - source[j]), Math.abs(decoded[i + 1] - source[j + 1]), Math.abs(decoded[i + 2] - source[j + 2]),
      );
      if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}

const quad = {
  positions: new Float32Array([0, 0, 0, 1.5, 0, 0.25, 0, 2.25, 0.5, 1.5, 2.25, 3]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadGltf: Draco-compressed primitives', () => {
  test('tiny-draco.glb decodes to the vertices of tiny.glb within its 14-bit quantisation step', async () => {
    const source = await loadGltf(fixture('tiny.glb'), 'glb');
    const cloud = await loadGltf(fixture('tiny-draco.glb'), 'glb');
    expect(cloud.positions.length).toBe(source.positions.length);
    expect(cloud.positions.length / 3).toBe(8);
    // The cube spans 2 on each axis; 14 bits give 16383 steps across it.
    const step = 2 / (2 ** 14 - 1);
    expect(worstAxisError(cloud.positions, source.positions)).toBeLessThanOrEqual(step);
    // Every source corner is matched by exactly one decoded vertex.
    expect(rows(cloud.positions, 3)).toEqual(rows(source.positions, 3));
  });

  test('a coarser quantisation moves the decoded positions, and they stay within its step', async () => {
    const encoded = await encodeDraco({ ...quad, positionBits: 6 });
    const cloud = await loadGltf(assembleGlb(dracoDoc(encoded, 4), encoded.bytes), 'glb');
    const step = 3 / (2 ** 6 - 1);
    const worst = worstAxisError(cloud.positions, quad.positions);
    expect(worst).toBeLessThanOrEqual(step);
    // The viewer shows the decoded values, which are not the source values.
    expect(rows(cloud.positions)).not.toEqual(rows(quad.positions));
  });

  test('normals and byte colours are decoded with the positions', async () => {
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0, 0]);
    const colors = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
    const encoded = await encodeDraco({ ...quad, normals, colors });
    const cloud = await loadGltf(assembleGlb(dracoDoc(encoded, 4), encoded.bytes), 'glb');
    expect(cloud.positions.length).toBe(12);
    expect(cloud.normals?.length).toBe(12);
    expect(cloud.colors?.length).toBe(12);
    // Pair each decoded vertex with its source vertex by position.
    for (let i = 0; i < 4; i++) {
      let j = 0;
      for (let k = 0; k < 4; k++) {
        const near = (n: number): number => Math.abs(cloud.positions[i * 3 + n] - quad.positions[k * 3 + n]);
        if (near(0) < 0.01 && near(1) < 0.01 && near(2) < 0.01) j = k;
      }
      for (let n = 0; n < 3; n++) {
        // 0 and 255 are fixed points of the linear to sRGB encoding.
        expect(cloud.colors![i * 3 + n]).toBe(colors[j * 3 + n]);
        expect(Math.abs(cloud.normals![i * 3 + n] - normals[j * 3 + n])).toBeLessThan(0.02);
      }
    }
  });

  test('a Draco point cloud stream decodes too', async () => {
    const encoded = await encodeDraco({ positions: quad.positions });
    const cloud = await loadGltf(assembleGlb(dracoDoc(encoded, 4), encoded.bytes), 'glb');
    expect(worstAxisError(cloud.positions, quad.positions)).toBeLessThanOrEqual(3 / (2 ** 14 - 1));
  });

  test('a self-contained .gltf with the Draco stream in a data: URI opens', async () => {
    const encoded = await encodeDraco(quad);
    const doc = dracoDoc(encoded, 4, {
      buffers: [{ byteLength: encoded.bytes.length, uri: `data:application/octet-stream;base64,${Buffer.from(encoded.bytes).toString('base64')}` }],
    });
    const text = new TextEncoder().encode(JSON.stringify(doc));
    const cloud = await loadGltf(text.buffer.slice(0) as ArrayBuffer, 'gltf');
    expect(cloud.positions.length).toBe(12);
  });

  test('no request, worker or object URL is made while a Draco file loads', async () => {
    const fetched: unknown[] = [];
    vi.stubGlobal('fetch', (...args: unknown[]) => {
      fetched.push(args[0]);
      return Promise.reject(new Error('fetch is not allowed in this test'));
    });
    const workers: unknown[] = [];
    vi.stubGlobal('Worker', class { constructor(url: unknown) { workers.push(url); } });
    vi.stubGlobal('importScripts', (...urls: unknown[]) => { fetched.push(...urls); throw new Error('importScripts is not allowed in this test'); });
    const objectUrl = vi.spyOn(URL, 'createObjectURL');
    const cloud = await loadGltf(fixture('tiny-draco.glb'), 'glb');
    expect(cloud.positions.length).toBe(24);
    expect(fetched).toEqual([]);
    expect(workers).toEqual([]);
    expect(objectUrl).not.toHaveBeenCalled();
  });

  test('a file that lists the extension but compresses nothing opens as an uncompressed file', async () => {
    const b = Buffer.from(fixture('tiny.glb'));
    const jsonLength = b.readUInt32LE(12);
    const doc = JSON.parse(b.subarray(20, 20 + jsonLength).toString('utf8')) as Record<string, unknown>;
    const bin = new Uint8Array(b.subarray(20 + jsonLength + 8));
    const cloud = await loadGltf(assembleGlb({ ...doc, extensionsUsed: [DRACO] }, bin), 'glb');
    expect(rows(cloud.positions)).toEqual(rows((await loadGltf(fixture('tiny.glb'), 'glb')).positions));
  });
});

describe('loadGltf: Draco refusals', () => {
  const refusal = async (buffer: ArrayBuffer, options?: { maxVertices?: number }): Promise<LoadError> => {
    const err = await loadGltf(buffer, 'glb', 'x.glb', options).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoadError);
    return err as LoadError;
  };

  test('more declared Draco vertices than the vertex limit is refused before the decoder runs', async () => {
    const encoded = await encodeDraco(quad);
    // The stream is garbage: reaching the decoder would report it as unreadable instead.
    const junk = new Uint8Array(encoded.bytes.length).fill(7);
    const err = await refusal(assembleGlb(dracoDoc(encoded, 4), junk), { maxVertices: 3 });
    expect(err.category).toBe('memory-constraint');
    expect(err.message).toMatch(/more than 3 vertices/);
  });

  test('a stream holding more vertices than the file declares is refused', async () => {
    const encoded = await encodeDraco(quad);
    const err = await refusal(assembleGlb(dracoDoc(encoded, 2), encoded.bytes));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(/holds 4 vertices where the file declares 2/);
  });

  test('a stream the decoder cannot read is refused as malformed', async () => {
    const encoded = await encodeDraco(quad);
    const broken = encoded.bytes.slice();
    broken.fill(0xff, 12);
    const err = await refusal(assembleGlb(dracoDoc(encoded, 4), broken));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(/Draco data that cannot be decoded/);
  });

  test('bytes that are not a Draco stream are refused as malformed', async () => {
    const encoded = await encodeDraco(quad);
    const err = await refusal(assembleGlb(dracoDoc(encoded, 4), new Uint8Array(encoded.bytes.length).fill(7)));
    expect(err.category).toBe('malformed-file');
  });

  test('a Draco buffer view that does not exist is refused', async () => {
    const encoded = await encodeDraco(quad);
    const doc = dracoDoc(encoded, 4);
    (doc.meshes as { primitives: { extensions: Record<string, { bufferView: number }> }[] }[])[0].primitives[0].extensions[DRACO].bufferView = 9;
    const err = await refusal(assembleGlb(doc, encoded.bytes));
    expect(err.category).toBe('malformed-file');
  });

  test('a Draco attribute id the stream does not hold is refused', async () => {
    const encoded = await encodeDraco(quad);
    const err = await refusal(assembleGlb(dracoDoc({ ...encoded, ids: { POSITION: 7 } }, 4), encoded.bytes));
    expect(err.category).toBe('malformed-file');
  });

  test('an accessor only the Draco stream backs is not allocated when the viewer does not read it', async () => {
    const encoded = await encodeDraco(quad);
    const doc = dracoDoc(encoded, 4);
    // Indices declared at 300 million entries: 1.2 GB if zero-filled.
    (doc.accessors as object[]).push({ componentType: 5125, type: 'SCALAR', count: 300_000_000 });
    (doc.meshes as { primitives: { indices?: number }[] }[])[0].primitives[0].indices = 1;
    const before = process.memoryUsage().arrayBuffers;
    const cloud = await loadGltf(assembleGlb(doc, encoded.bytes), 'glb');
    expect(cloud.positions.length).toBe(12);
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(64 * 1024 * 1024);
  });

  test('an unbacked accessor no Draco primitive owns still counts against the allocation limit', async () => {
    const encoded = await encodeDraco(quad);
    const doc = dracoDoc(encoded, 4);
    (doc.accessors as object[]).push({ componentType: 5126, type: 'VEC3', count: 300_000_000 });
    const err = await refusal(assembleGlb(doc, encoded.bytes));
    expect(err.category).toBe('memory-constraint');
  });

  test('a damaged Draco stream inside a meshopt file is refused with the Draco reason', async () => {
    const { file, rest } = await floatPoints(quad.positions);
    const encoded = await encodeDraco(quad);
    const bufferView = file.plainView(encoded.bytes.slice().fill(0xff, 12));
    file.accessors.push({ componentType: 5126, type: 'VEC3', count: 4 });
    (rest.meshes as { primitives: object[] }[])[0].primitives.push({
      attributes: { POSITION: 1 }, extensions: { [DRACO]: { bufferView, attributes: encoded.ids } },
    });
    const err = await refusal(file.build(rest));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(/Draco data that cannot be decoded/);
  });
});
