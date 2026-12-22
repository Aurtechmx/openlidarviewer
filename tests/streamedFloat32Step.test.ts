/**
 * A streamed source that stores its coordinates as 32-bit floats limits what
 * can be measured on it, and says so in the Scan Report, as a file opened
 * whole does. Scaled-integer tiles and tiles stored about a centre are read as
 * before.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EptStreamingPointCloud, type EptTransport } from '../src/render/streaming/EptStreamingPointCloud';
import { parseEptMetadata } from '../src/io/ept/eptDetect';
import type { EptMetadata } from '../src/io/ept/eptTypes';
import { PntsChunkDecoder, type PntsDecodeMetadata } from '../src/io/tiles3d/pntsDecode';
import { runStreamingModules } from '../src/app/streamingScanReport';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { SourceFloat32Step } from '../src/model/PointCloud';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const DIR = join(__dirname, 'fixtures', 'ept-tiny');
const transport: EptTransport = {
  fetchText: async (url) => readFileSync(join(DIR, url.replace(/^fixture:\/\/ept-tiny\//, '')), 'utf8'),
  fetchBytes: async () => { throw new Error('no tile is read here'); },
};

/** The fixture dataset (easting and northing 500000 to 500100) with X, Y and Z stored as `field`; an offset is of X and Y alone. */
async function ept(field: { type: 'float' | 'signed'; size: number; scale?: number; offset?: number }): Promise<EptStreamingPointCloud> {
  const parsed = parseEptMetadata(readFileSync(join(DIR, 'ept.json'), 'utf8'));
  if (!parsed.isEpt) throw new Error('fixture failed to parse');
  const metadata: EptMetadata = {
    ...parsed.metadata, dataType: 'binary',
    schema: parsed.metadata.schema.map((f) => (['X', 'Y', 'Z'].includes(f.name) ? { name: f.name, ...field, ...(f.name === 'Z' ? { offset: 0 } : {}) } : f)),
  };
  return EptStreamingPointCloud.open(metadata, 'fixture://ept-tiny/', 'ept', transport);
}

/** The panel's figure for a 10 mm distance on the streamed source, taken with no static layer open. */
async function liveDistance(source: { renderOrigin: [number, number, number]; sourceFloat32?: SourceFloat32Step }): Promise<string> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {}, getPickRay: () => null, getPointAt: () => null } as never);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  const crs = new CrsService({ get: () => undefined as never, set: () => {}, clear: () => {} });
  bindMeasureUnitFrames(measure, {
    activeId: () => null, clouds: () => [], cloud: () => undefined, stableIdFor: () => null, crs,
    projectOffset: () => null, streaming: () => source,
  }).onCrsChange();
  measure.loadMeasurements([{ id: 'd', kind: 'distance', name: 'd', closed: false, points: [[1, 1, 1], [1.01, 1, 1]] as Vec3[] } as Measurement]);
  return measure.getSummaries()[0]?.value ?? '';
}

const row = (sourceFloat32: SourceFloat32Step | undefined) =>
  runStreamingModules({ kind: 'ept', name: 'x', sourcePointCount: 1, sourceFloat32 }, spatialContextFrom(null)).find((r) => r.label === 'Stored position step');

describe('EPT', () => {
  it('scaled integers and 64-bit floats are measured as before', async () => {
    for (const field of [{ type: 'signed', size: 4, scale: 0.001, offset: 0 }, { type: 'float', size: 8 }] as const) {
      const cloud = await ept(field);
      expect(cloud.sourceFloat32).toBeUndefined();
      expect(await liveDistance(cloud)).not.toMatch(/not resolved/);
      expect(row(cloud.sourceFloat32)).toBeUndefined();
    }
  });

  it('32-bit floats stored about a survey offset are measured as before', async () => {
    const cloud = await ept({ type: 'float', size: 4, offset: 500000 });
    expect(cloud.sourceFloat32?.step[0]).toBe(2 ** -17);
    expect(await liveDistance(cloud)).not.toMatch(/not resolved/);
    expect(row({ step: [2 ** -17, 2 ** -17, 2 ** -17] })).toBeUndefined();
  });

  it('absolute 32-bit floats withhold a figure below their step', async () => {
    const cloud = await ept({ type: 'float', size: 4 });
    expect(cloud.sourceFloat32?.step.slice(0, 2)).toEqual([0.03125, 0.03125]);
    expect(await liveDistance(cloud)).toMatch(/^not resolved: this file stores 32-bit coordinates about 31\.25 mm apart/);
    expect(row(cloud.sourceFloat32)).toMatchObject({ value: '0.0313 source units (largest)', status: 'warn' });
  });

  it('a declared scale scales the step', async () => {
    const cloud = await ept({ type: 'float', size: 4, scale: 0.5 });
    // Stored as 1000000 and up, where the step is 0.0625.
    expect(cloud.sourceFloat32?.step[0]).toBe(0.03125);
    expect(cloud.sourceFloat32?.zero).toBeUndefined();
  });
});

describe('point tiles', () => {
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const meta = (tileTransform: number[] = IDENTITY): PntsDecodeMetadata => ({ format: 'pnts', tileTransform, renderOrigin: [500000, 4000000, 0] });

  function tile(points: readonly number[][], rtc?: number[]): ArrayBuffer {
    let json = JSON.stringify({ POINTS_LENGTH: points.length, POSITION: { byteOffset: 0 }, ...(rtc ? { RTC_CENTER: rtc } : {}) });
    while ((28 + json.length) % 8 !== 0) json += ' ';
    const head = new TextEncoder().encode(json);
    const buf = new ArrayBuffer(28 + head.length + points.length * 12);
    const v = new DataView(buf);
    [0x73746e70, 1, buf.byteLength, head.length, points.length * 12, 0, 0].forEach((n, i) => v.setUint32(i * 4, n, true));
    new Uint8Array(buf, 28).set(head);
    points.flat().forEach((c, i) => v.setFloat32(28 + head.length + i * 4, c, true));
    return buf;
  }

  it('stored about a centre keep the fine step of their local values', async () => {
    const decoder = new PntsChunkDecoder();
    await decoder.decode(tile([[10, 20, 3], [100, 100, 9]], [500000, 4000000, 0]), meta());
    expect(Math.max(...decoder.float32Step!.step)).toBe(2 ** -17);
    expect(await liveDistance({ renderOrigin: [500000, 4000000, 0], sourceFloat32: decoder.float32Step })).not.toMatch(/not resolved/);
  });

  it('stored at absolute coordinates withhold a figure below their step', async () => {
    const seen: SourceFloat32Step[] = [];
    const decoder = new PntsChunkDecoder({ onFloat32Step: (s) => seen.push(s) });
    const absolute = tile([[500000, 4000000, 3], [500100, 4000100, 9]]);
    await decoder.decode(absolute, meta());
    await decoder.decode(absolute, meta());
    expect(seen).toHaveLength(1);
    expect(decoder.float32Step?.step.slice(0, 2)).toEqual([0.03125, 0.25]);
    expect(await liveDistance({ renderOrigin: [500000, 4000000, 0], sourceFloat32: decoder.float32Step })).toMatch(/250\.00 mm apart/);
  });

  it('a tile transform that scales the stored values scales the step', async () => {
    const decoder = new PntsChunkDecoder();
    await decoder.decode(tile([[4000, 4000, 0]]), meta([100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 1]));
    expect(decoder.float32Step?.step[0]).toBe(100 * 2 ** -12);
  });
});
