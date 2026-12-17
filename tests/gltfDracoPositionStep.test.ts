/**
 * gltfDracoPositionStep.test.ts: a Draco-compressed glTF states the position
 * quantisation step its decoder reports, in the scan's units after the node
 * transform. Under a node scale that differs by axis, the largest axis step is
 * stated and named as the largest. A stream whose positions are not quantised
 * states nothing.
 */
import { describe, expect, test } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { scanReport } from '../src/analysis/modules/scanReport';
import { dracoPositionStepText } from '../src/io/draco/dracoPositionStepText';
import { decodeGltfDraco, type ParsedGltf } from '../src/io/draco/gltfDracoDecode';
import { planGltfDraco } from '../src/io/draco/gltfDracoPlan';
import { getDracoDecoder } from '../src/io/draco/dracoDecoderModule';
import { assembleGlb, dracoDoc, encodeDraco } from './helpers/dracoGlb';

// Extents 1.5, 2.25 and 3: the encoder quantises over the largest, 3.
const quad = {
  positions: new Float32Array([0, 0, 0, 1.5, 0, 0.25, 0, 2.25, 0.5, 1.5, 2.25, 3]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};

async function open(bits: number, node: Record<string, unknown> = {}) {
  const encoded = await encodeDraco({ ...quad, positionBits: bits });
  return loadGltf(assembleGlb(dracoDoc(encoded, 4, { nodes: [{ mesh: 0, ...node }] }), encoded.bytes), 'glb');
}

describe('Draco position quantisation step', () => {
  test('a 10-bit stream states range / (2^10 - 1)', async () => {
    const cloud = await open(10);
    const step = cloud.metadata?.dracoPositionStep;
    expect(step).toBeDefined();
    expect(step!.step).toBeCloseTo(3 / 1023, 12);
    expect(step!.largestAxis).toBe(false);
  });

  test('a uniform node scale multiplies the step', async () => {
    const cloud = await open(8, { scale: [2, 2, 2] });
    expect(cloud.metadata?.dracoPositionStep?.step).toBeCloseTo((2 * 3) / 255, 12);
    expect(cloud.metadata?.dracoPositionStep?.largestAxis).toBe(false);
  });

  test('a scale that differs by axis states the largest axis step', async () => {
    const cloud = await open(6, { scale: [0.5, 4, 1] });
    expect(cloud.metadata?.dracoPositionStep?.step).toBeCloseTo((4 * 3) / 63, 12);
    expect(cloud.metadata?.dracoPositionStep?.largestAxis).toBe(true);
  });

  test('a stream whose positions are not quantised states nothing', async () => {
    const cloud = await open(0);
    expect(cloud.positions.length).toBe(12);
    expect(cloud.metadata?.dracoPositionStep).toBeUndefined();
    expect(scanReport.run(cloud).rows.find((r) => r.label === 'Draco position step')).toBeUndefined();
  });

  test('the scan report states the step as a decoding fact', async () => {
    const plain = await open(6);
    const row = scanReport.run(plain).rows.find((r) => r.label === 'Draco position step');
    expect(row?.value).toBe('0.0476 m');
    expect(row?.status).toBe('info');
    const scaled = await open(6, { scale: [0.5, 4, 1] });
    expect(scanReport.run(scaled).rows.find((r) => r.label === 'Draco position step')?.value).toBe('0.190 m (largest axis)');
  });

  test('the text keeps three significant figures', () => {
    expect(dracoPositionStepText({ step: 3 / 16383, largestAxis: false })).toBe('0.000183 m');
    expect(dracoPositionStepText({ step: 0.25, largestAxis: true })).toBe('0.250 m (largest axis)');
  });

  test('decoded positions equal the decoder\'s own dequantised values, bit for bit', async () => {
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const n = 64;
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < positions.length; i++) positions[i] = (i % 3 === 0 ? 512345.5 : 0) + random() * 97.3 - 20;
    const indices = new Uint32Array((n - 2) * 3);
    for (let i = 0; i < n - 2; i++) indices.set([i, i + 1, i + 2], i * 3);
    // A mesh and a point cloud stream: their encoders store positions differently.
    for (const [bits, mesh] of [[6, true], [14, true], [20, true], [11, false]] as const) {
      const encoded = await encodeDraco({ positions, ...(mesh ? { indices } : {}), positionBits: bits });

      // The stream through the decoder's own dequantisation.
      const draco = await getDracoDecoder() as unknown as Record<string, any>;
      const decoder = new draco.Decoder();
      const geometry = mesh ? new draco.Mesh() : new draco.PointCloud();
      const stream = new Int8Array(encoded.bytes.buffer, encoded.bytes.byteOffset, encoded.bytes.byteLength);
      const status = mesh ? decoder.DecodeArrayToMesh(stream, stream.byteLength, geometry) : decoder.DecodeArrayToPointCloud(stream, stream.byteLength, geometry);
      expect(status.ok()).toBe(true);
      const count: number = geometry.num_points();
      const values = new draco.DracoFloat32Array();
      decoder.GetAttributeFloatForAllPoints(geometry, decoder.GetAttributeByUniqueId(geometry, encoded.ids.POSITION), values);
      const theirs = Float32Array.from({ length: count * 3 }, (_, i) => values.GetValue(i) as number);
      draco.destroy(values);
      draco.destroy(geometry);
      draco.destroy(decoder);

      const doc = dracoDoc(encoded, count);
      const bytes = encoded.bytes.slice().buffer;
      const gltf = { json: structuredClone(doc), buffers: [{ arrayBuffer: bytes, byteOffset: 0, byteLength: bytes.byteLength }] };
      const steps = await decodeGltfDraco(gltf as unknown as ParsedGltf, planGltfDraco(doc, 1000)!, 1000);
      const accessor = (gltf.json as { accessors: { bufferView: number }[] }).accessors[0];
      const ours = new Float32Array(gltf.buffers[accessor.bufferView].arrayBuffer);

      expect(Array.from(ours)).toEqual(Array.from(theirs));
      expect(steps.get(0)).toBeCloseTo(Math.fround(Math.max(...[0, 1, 2].map((a) => {
        let lo = Infinity, hi = -Infinity;
        for (let i = a; i < positions.length; i += 3) { lo = Math.min(lo, positions[i]); hi = Math.max(hi, positions[i]); }
        return hi - lo;
      }))) / (2 ** bits - 1), 6);
    }
  });
});
