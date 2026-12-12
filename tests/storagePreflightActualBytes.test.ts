/**
 * The disk demand against the bytes a synthetic build actually writes: every
 * tile, the hierarchy and the manifest. Browsers account an OPFS file at its
 * byte length plus a small per-file cost, so the sum of lengths is what the
 * quota is charged.
 */
import { describe, expect, it } from 'vitest';
import { writeLas14 } from '../src/convert/writeLas';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { buildTileStoreFromLas } from '../src/io/heavy/tileStoreBuilder';
import { estimateIndexDiskDemand } from '../src/io/heavy/storagePreflight';
import type { SpillStore } from '../src/io/heavy/oocIndexer';

type Shape = 'surface' | 'volume';

async function build(n: number, pointsPerLeaf: number, shape: Shape): Promise<{ bytes: number; nodes: number }> {
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n);
  const side = Math.ceil(Math.sqrt(n));
  let seed = 7;
  const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    if (shape === 'surface') {
      x[i] = 400000 + (i % side) * 0.5; y[i] = 5200000 + Math.floor(i / side) * 0.5; z[i] = 50 + Math.sin(i) * 3;
    } else {
      x[i] = 400000 + rand() * 500; y[i] = 5200000 + rand() * 500; z[i] = rand() * 500;
    }
  }
  const las = writeLas14({ count: n, x, y, z, gpsTime: new Float64Array(n), colors: new Uint8Array(n * 3), intensity: new Uint16Array(n), classification: new Uint8Array(n) });
  const sizes = new Map<string, number>();
  const spill: SpillStore = {
    async append(k, b) { sizes.set(k, (sizes.get(k) ?? 0) + b.byteLength); },
    async read() { return new Uint8Array(0); },
    async keys() { return [...sizes.keys()]; },
  };
  let artifacts = 0;
  await buildTileStoreFromLas(new ArrayBufferRangeSource(las.slice().buffer as ArrayBuffer), spill, {
    pointsPerLeaf,
    sink: { write: async (_n, text) => { artifacts += new TextEncoder().encode(text).byteLength; } },
  });
  let tiles = 0;
  for (const s of sizes.values()) tiles += s;
  return { bytes: tiles + artifacts, nodes: sizes.size };
}

describe('disk demand against a real build', () => {
  it.each([['surface', 1000], ['volume', 1000], ['volume', 300]] as const)('%s cloud, %i points per leaf: bounds the nodes and the bytes written', async (shape, ppl) => {
    const n = 120_000;
    const actual = await build(n, ppl, shape);
    const est = estimateIndexDiskDemand({ pointCount: n, schema: { hasGps: true, hasRgb: true }, pointsPerLeaf: ppl });
    expect(est.recordBytes).toBe(30);
    expect(est.nodeCount).toBeGreaterThanOrEqual(actual.nodes);
    expect(est.bytes).toBeGreaterThanOrEqual(actual.bytes);
    // Not padded past use: the tile payload is exact, the rest is per-node allowance.
    expect(est.tileBytes).toBe(n * 30);
    expect(est.bytes - actual.bytes).toBeLessThanOrEqual(est.nodeOverheadBytes + est.hierarchyBytes + est.manifestBytes);
  });
});
