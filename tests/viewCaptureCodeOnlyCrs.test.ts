/**
 * viewCaptureCodeOnlyCrs.test.ts
 *
 * A LAS with GeoTIFF keys names an EPSG code and carries no WKT. Its view
 * capture takes the stored definition of the code and is placed like a scan
 * with a WKT record. When there is no placement, the result says why.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/export/BaseExportMode', async (orig) => ({
  ...(await orig<typeof import('../src/export/BaseExportMode')>()),
  runStudioExport: vi.fn(async (_c, mode) => ({ blob: new Blob(['view']), mode, width: 1, height: 1, mimeType: 'image/png' })),
}));

import { orthographicRgbExporter } from '../src/export/OrthographicRgbExporter';
import { buildExportAdapter, type ExportAdapterCloud, type ExportAdapterHost } from '../src/render/exportAdapter';
import { resolvedExportCrs } from '../src/app/exportCrsResolver';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { wktForEpsg } from '../src/io/epsgWkt';
import type { CrsInfo } from '../src/io/crs';

const UTM_13N: CrsInfo = {
  source: 'epsg', name: 'WGS 84 / UTM zone 13N', epsg: 32613,
  linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false,
};

const framed = vi.fn();
beforeEach(() => { framed.mockClear(); });

function capture(crs: CrsInfo | null, opts: { streaming?: boolean; filter?: string; framedFails?: boolean } = {}) {
  const resolved = resolvedExportCrs(crs ? resolvedFromCrsInfo(crs, 'las-geotiff' as never) : null);
  const cloud = { name: 'siteA', pointCount: 10, sourceOrigin: [500000, 4000000, 0], bounds: () => ({ min: [0, 0, 0], max: [10, 10, 5] }) };
  const adapter = buildExportAdapter({
    clouds: () => new Map(opts.streaming ? [] : [['a', { mode: 'rgb', visible: true, placement: null, cloud } as unknown as ExportAdapterCloud]]),
    streaming: () => (opts.streaming
      ? { mode: 'rgb', cloud: { renderOrigin: [500000, 4000000, 0], crs: () => crs, localBounds: () => [0, 0, 0, 10, 10, 5] } }
      : null) as never,
    resolveCloudCrs: () => resolved,
    resolvedActiveCrs: () => resolved,
    renderFramedTopDown: async () => {
      framed();
      return opts.framedFails ? null : { blob: new Blob(['png']), widthPx: 200, heightPx: 200, extent: { minX: 0, minY: 0, maxX: 10, maxY: 10 } };
    },
  } as unknown as ExportAdapterHost);
  return orthographicRgbExporter.render({ adapter, classScopeStamp: opts.filter ?? '' } as never, {} as never);
}

describe('view capture of a scan that names an EPSG code and carries no WKT', () => {
  it.each([false, true])('is placed with the stored definition of the code (streaming: %s)', async (streaming) => {
    const result = await capture(UTM_13N, { streaming });
    expect(result.worldFile?.wkt).toBe(wktForEpsg(32613));
    expect(result.worldFile?.worldOrigin).toEqual({ x: 500000, y: 4000000 });
    expect(result.notPlaced).toBeUndefined();
  });

  it('keeps the WKT of the scan when it has one', async () => {
    const result = await capture({ ...UTM_13N, wkt: ' PROJCS["own"] ' });
    expect(result.worldFile?.wkt).toBe('PROJCS["own"]');
  });

  it('is not placed when the scan states another unit than the code', async () => {
    const result = await capture({ ...UTM_13N, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 });
    expect(result.worldFile).toBeUndefined();
    expect(result.notPlaced).toBe('EPSG:32613 is defined in metres, but the source gives its coordinates in US survey feet');
    expect(framed).not.toHaveBeenCalled();
  });

  it('is not placed when no definition is stored for the code', async () => {
    const result = await capture({ ...UTM_13N, epsg: 99999, name: 'EPSG:99999' });
    expect(result.worldFile).toBeUndefined();
    expect(result.notPlaced).toBe('no projection definition is available for EPSG:99999');
  });
});

describe('view capture with no placement for another reason', () => {
  it.each([
    ['no coordinate system', null, {}, 'the scan has no projected or geographic coordinate system'],
    ['a class filter', UTM_13N, { filter: 'Ground · 1 of 5 classes' }, 'a class filter is on. Show every class to export a placed image'],
    ['a top-down render that failed', UTM_13N, { framedFails: true }, 'the top-down render did not complete'],
  ] as const)('names the reason: %s', async (_name, crs, opts, reason) => {
    const result = await capture(crs, opts);
    expect(result.worldFile).toBeUndefined();
    expect(result.notPlaced).toBe(reason);
  });
});
