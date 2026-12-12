/**
 * Colour wider than 8 bits from PLY and E57 sources: kept at 16 bits and
 * written to LAS where it fits, otherwise named before anything is written.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPly } from '../src/io/loadPly';
import { loadE57 } from '../src/io/loadE57';
import { parseE57, type E57ParseResult, type E57ScanData } from '../src/io/e57/parseE57';
import type { E57ColorLimits } from '../src/io/e57/schema';
import type { E57DecodePlan } from '../src/io/loadPlan';
import { convertCloud } from '../src/convert/convertCloud';
import { readSpectralLas } from './helpers/spectralLas';

vi.mock('../src/io/e57/parseE57', () => ({ parseE57: vi.fn() }));
const mockedParse = vi.mocked(parseE57);
beforeEach(() => mockedParse.mockReset());

const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';

/** A binary little-endian PLY of float x/y/z and red/green/blue of `type`. */
function ply(type: 'ushort' | 'float', rgb: number[][]): ArrayBuffer {
  const head = ['ply', 'format binary_little_endian 1.0', `element vertex ${rgb.length}`,
    'property float x', 'property float y', 'property float z',
    `property ${type} red`, `property ${type} green`, `property ${type} blue`, 'end_header', ''].join('\n');
  const w = type === 'ushort' ? 2 : 4;
  const stride = 12 + 3 * w;
  const h = new TextEncoder().encode(head);
  const out = new Uint8Array(h.length + rgb.length * stride);
  out.set(h);
  const dv = new DataView(out.buffer);
  rgb.forEach((c, i) => {
    const o = h.length + i * stride;
    dv.setFloat32(o, 1000 + i, true);
    dv.setFloat32(o + 4, 2000, true);
    dv.setFloat32(o + 8, 5, true);
    c.forEach((v, k) => (type === 'ushort' ? dv.setUint16(o + 12 + k * 2, v, true) : dv.setFloat32(o + 12 + k * 4, v, true)));
  });
  return out.buffer;
}

const WIDE = [[1000, 20001, 65535], [1, 2, 3], [40000, 300, 7]];

describe('PLY colour wider than a byte', () => {
  it('keeps 16-bit values and writes them to LAS 1.4 unchanged', async () => {
    const cloud = await loadPly(ply('ushort', WIDE), 'c.ply');
    expect(cloud.metadata?.spectral).toEqual({ rgb: 'full' });
    const out = readSpectralLas(convertCloud(cloud, { format: 'las14' }).file!.bytes);
    expect(out.points.map((p) => p.rgb)).toEqual(WIDE);
  });

  it('names the reduction for an 8-bit output before writing', async () => {
    const cloud = await loadPly(ply('ushort', WIDE), 'c.ply');
    const refused = convertCloud(cloud, { format: 'xyz' });
    expect(refused.file).toBeNull();
    expect(errorOf(refused)).toContain('16-bit RGB is reduced to 8 bits');
  });

  it('records nothing for 16-bit values the 8-bit colours restore', async () => {
    const cloud = await loadPly(ply('ushort', [[257, 514, 65535]]), 'c.ply');
    expect(cloud.metadata?.spectral).toBeUndefined();
    expect(cloud.rgb16).toBeUndefined();
  });

  it('names floating-point colour as reduced, even for LAS', async () => {
    const cloud = await loadPly(ply('float', [[0.1234, 0.5, 1]]), 'c.ply');
    expect(cloud.metadata?.spectral).toEqual({ rgb: 'full', rgbStored: 'floating-point' });
    expect(errorOf(convertCloud(cloud, { format: 'las14' }))).toContain('Floating-point RGB is reduced to 8 bits');
  });

  it('treats float colour written from 8-bit values as 8-bit', async () => {
    const levels = Array.from({ length: 256 }, (_, k) => [k / 255, (255 - k) / 255, Math.fround(k / 255)]);
    const cloud = await loadPly(ply('float', levels), 'c.ply');
    expect(cloud.metadata?.spectral).toBeUndefined();
    expect(errorOf(convertCloud(cloud, { format: 'las14' }))).toBe('');
  });
});

const PLAN: E57DecodePlan = {
  mode: 'all', stride: 1, sourceCount: 0, decodedCount: 0, memoryEstimateBytes: 0,
  fullDecodeEstimateBytes: 0, ceilingBytes: 0, fits: true,
};

function e57(rgb: number[][], limits: E57ColorLimits): E57ParseResult {
  const scan: E57ScanData = {
    name: 'scan', guid: 'guid', recordCount: rgb.length, declaredRecordCount: rgb.length,
    columns: {
      cartesianX: Float64Array.from(rgb.map((_, i) => i)),
      cartesianY: Float64Array.from(rgb.map(() => 0)),
      cartesianZ: Float64Array.from(rgb.map(() => 0)),
      colorRed: Float64Array.from(rgb.map((c) => c[0])),
      colorGreen: Float64Array.from(rgb.map((c) => c[1])),
      colorBlue: Float64Array.from(rgb.map((c) => c[2])),
    },
    fields: [], pose: null, colorLimits: limits, intensityLimits: null,
  };
  return { scans: [scan], metadata: { formatName: 'ASTM E57 3D Imaging Data File', guid: 'g', library: 't', creationDateTime: null }, sourceMetadata: null, warnings: [] };
}
const range = (maximum: number): E57ColorLimits => ({ red: { minimum: 0, maximum }, green: { minimum: 0, maximum }, blue: { minimum: 0, maximum } });

describe('E57 colour wider than a byte', () => {
  it('keeps 16-bit values and writes them to LAS 1.4 unchanged', async () => {
    mockedParse.mockReturnValue(e57(WIDE, range(65535)));
    const cloud = await loadE57(new ArrayBuffer(0), 'c.e57', { plan: PLAN });
    expect(cloud.metadata?.spectral).toEqual({ rgb: 'full' });
    expect(readSpectralLas(convertCloud(cloud, { format: 'las14' }).file!.bytes).points.map((p) => p.rgb)).toEqual(WIDE);
    expect(errorOf(convertCloud(cloud, { format: 'xyz' }))).toContain('16-bit RGB is reduced to 8 bits');
  });

  it('keeps every 12-bit level distinct in LAS', async () => {
    mockedParse.mockReturnValue(e57([[0, 1, 2], [4093, 4094, 4095]], range(4095)));
    const cloud = await loadE57(new ArrayBuffer(0), 'c.e57', { plan: PLAN });
    const rgb = readSpectralLas(convertCloud(cloud, { format: 'las14' }).file!.bytes).points.map((p) => p.rgb!);
    expect(rgb).toEqual([[0, 16, 32], [65503, 65519, 65535]]);
  });

  it('names colour wider than 16 bits even for LAS', async () => {
    mockedParse.mockReturnValue(e57([[1, 2, 3], [100000, 5, 6]], range(2 ** 20 - 1)));
    const cloud = await loadE57(new ArrayBuffer(0), 'c.e57', { plan: PLAN });
    expect(cloud.rgb16).toBeUndefined();
    expect(errorOf(convertCloud(cloud, { format: 'las14' }))).toContain('20-bit RGB is reduced to 8 bits');
  });

  it('records nothing for 8-bit colour', async () => {
    mockedParse.mockReturnValue(e57([[1, 2, 3]], range(255)));
    const cloud = await loadE57(new ArrayBuffer(0), 'c.e57', { plan: PLAN });
    expect(cloud.metadata?.spectral).toBeUndefined();
    expect(cloud.rgb16).toBeUndefined();
  });
});
