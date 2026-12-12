/**
 * Where a resolved CRS came from is named for the file that declared it: an
 * E57 `coordinateMetadata` declaration is `e57-header`, never a LAS VLR. A LAS
 * file stays `las-vlr`, a point list header comment `text-header`, and an E57
 * that declares nothing keeps the format specification's local metres. A
 * session keeps the new source and still reads records written before it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadE57 } from '../src/io/loadE57';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { convertCloud } from '../src/convert/convertCloud';
import { resolvedFromCrsInfo, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { parseResolvedCrs } from '../src/io/sessionCrs';
import { crsOriginOf } from '../src/science/crsOrigin';
import type { PointCloud } from '../src/model/PointCloud';
import { buildE57 } from './helpers/e57Writer';
import type { E57ScanSpec } from './helpers/e57Writer';

const station = (): E57ScanSpec => ({
  name: 'station',
  fields: [
    { name: 'cartesianX', type: 'float', values: [500100.25, 500102.5, 500104.75] },
    { name: 'cartesianY', type: 'float', values: [4400100.5, 4400101, 4400103.25] },
    { name: 'cartesianZ', type: 'float', values: [1500.5, 1501.25, 1502] },
  ],
});

const toBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** The resolution every cloud gets in the app: detected CRS with the default source. */
function resolve(cloud: PointCloud): ResolvedCrs | null {
  return resolvedFromCrsInfo(cloud.metadata?.crs ?? undefined, 'las-vlr');
}

describe('E57 declared CRS source', () => {
  for (const zone of [12, 13] as const) {
    const epsg = 32600 + zone;
    it(`UTM ${zone}N: resolves as EPSG:${epsg} from the E57 file header`, async () => {
      const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: `EPSG:${epsg}` }), `zone${zone}.e57`);
      const r = resolve(cloud)!;
      expect(r.epsg).toBe(epsg);
      expect(r.kind).toBe('projected');
      expect(r.source).toBe('e57-header');
      expect(crsOriginOf(r).source).toBe('e57-header');
      const service = new CrsService();
      expect(service.resolveFor({ name: cloud.name, detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' }).source).toBe('e57-header');
    });

    it(`UTM ${zone}N: a LAS export of it reopens as a LAS VLR, a point list as its header comment`, async () => {
      const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: `EPSG:${epsg}` }), `zone${zone}.e57`);
      const las = convertCloud(cloud, { format: 'las' });
      expect(las.report.ok).toBe(true);
      const back = await loadLas(toBuffer(las.file!.bytes as Uint8Array), 'las', 'out.las');
      expect(resolve(back)?.epsg).toBe(epsg);
      expect(resolve(back)?.source).toBe('las-vlr');
      const xyz = convertCloud(cloud, { format: 'xyz' });
      expect(xyz.report.ok).toBe(true);
      const text = await loadXyz(toBuffer(xyz.file!.bytes as Uint8Array), 'out.xyz');
      expect(resolve(text)?.epsg).toBe(epsg);
      expect(resolve(text)?.source).toBe('text-header');
    });
  }

  it('an E57 that declares nothing keeps the format specification', async () => {
    const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: '' }), 'blank.e57');
    const r = resolve(cloud)!;
    expect(r.source).toBe('format-specification');
    expect(r.kind).toBe('local');
  });

  it('a native LAS file stays las-vlr', async () => {
    const b = readFileSync(new URL('./fixtures/terrain-access-utm.las', import.meta.url));
    const cloud = await loadLas(toBuffer(b), 'las', 'terrain-access-utm.las');
    expect(resolve(cloud)?.source).toBe('las-vlr');
  });
});

describe('session CRS with the E57 header source', () => {
  const E57: ResolvedCrs = {
    kind: 'projected',
    name: 'WGS 84 / UTM zone 12N',
    epsg: 32612,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    source: 'e57-header',
    confidence: 'medium',
    userConfirmed: false,
  };

  it('round-trips e57-header', () => {
    const back = parseResolvedCrs(JSON.parse(JSON.stringify(E57)));
    expect(back?.source).toBe('e57-header');
    expect(back?.epsg).toBe(32612);
  });

  it('still reads a session written before the source existed', () => {
    for (const source of ['las-vlr', 'text-header', 'format-specification']) {
      expect(parseResolvedCrs(JSON.parse(JSON.stringify({ ...E57, source })))?.source).toBe(source);
    }
  });

  it('round-trips tileset-region (a 3D Tiles region bounding volume)', () => {
    const region: ResolvedCrs = { ...E57, kind: 'geographic', name: 'WGS 84 (3D)', epsg: 4979, linearUnit: 'unknown', source: 'tileset-region' };
    const back = parseResolvedCrs(JSON.parse(JSON.stringify(region)));
    expect(back?.source).toBe('tileset-region');
    expect(back?.epsg).toBe(4979);
  });

  it('refuses a source it does not know', () => {
    expect(parseResolvedCrs({ ...E57, source: 'e57-vlr' })).toBeNull();
  });
});
