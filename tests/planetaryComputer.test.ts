/**
 * planetaryComputer.test.ts
 *
 * Unit tests for the v0.3.6 Planetary Computer STAC client. Covers:
 *   • `parseFeatureCollection` — normalises a real-shape STAC payload,
 *     drops malformed features without throwing.
 *   • bbox validation — rejects malformed bboxes with a meaningful error.
 *   • EPSG short-circuit — `pcStacItemToCrsHint` returns the EPSG when
 *     present, null when absent.
 *   • `searchByBbox` happy path — encodes the request URL correctly and
 *     returns parsed items.
 *   • `searchByLatLon` — wraps the bbox path with the configured radius.
 *
 * All tests run in Node — the client takes a custom `fetcher` arg so we
 * stub `fetch` without touching the network.
 */

import { describe, it, expect } from 'vitest';
import {
  PLANETARY_COMPUTER_STAC,
  PLANETARY_COMPUTER_SAS,
  PC_COLLECTION_3DEP_COPC,
  PlanetaryComputerError,
  parseFeatureCollection,
  pcStacItemToCrsHint,
  searchByBbox,
  searchByLatLon,
  searchAllByBbox,
  searchCovering,
  searchNearby,
  itemCovers,
  itemCoverage,
  MAX_SEARCH_PAGES,
  type PcStacItem,
  itemDistanceKm,
  signAssetUrl,
  type BboxWGS84,
} from '../src/io/catalog/planetaryComputer';

// Real-shape STAC FeatureCollection abridged from the PC live response —
// two well-formed features + one malformed feature the parser must drop.
const SAMPLE_FC = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'usgs-3dep-co-2019-foothills-001',
      bbox: [-105.30, 40.00, -105.27, 40.03],
      properties: {
        title: 'Colorado Foothills 2019 — Tile 001',
        datetime: '2019-08-15T00:00:00Z',
        'proj:epsg': 26913,
        'pc:count': 12_400_000,
      },
      assets: {
        data: {
          href: 'https://example.org/3dep/co-foothills-2019/tile-001.copc.laz',
          type: 'application/vnd.laszip',
        },
      },
    },
    {
      type: 'Feature',
      id: 'usgs-3dep-or-2020-portland-007',
      bbox: [-122.70, 45.50, -122.55, 45.55],
      properties: {
        // No proj:epsg here — exercise the "epsg may be missing" branch.
        start_datetime: '2020-06-01T00:00:00Z',
        end_datetime: '2020-09-30T00:00:00Z',
        title: 'Portland 2020 — Tile 007',
      },
      assets: {
        copc: {
          href: 'https://example.org/3dep/or-portland-2020/tile-007.copc.laz',
        },
      },
    },
    // Malformed — missing bbox. Parser must drop, not throw.
    {
      type: 'Feature',
      id: 'malformed-no-bbox',
      properties: {},
      assets: { data: { href: 'https://example.org/whatever.copc.laz' } },
    },
    // Malformed — missing data asset. Parser must drop, not throw.
    {
      type: 'Feature',
      id: 'malformed-no-asset',
      bbox: [-100, 40, -99, 41],
      properties: {},
      assets: {},
    },
  ],
};

describe('parseFeatureCollection', () => {
  it('parses a well-formed FeatureCollection into normalised items', () => {
    const items = parseFeatureCollection(SAMPLE_FC);
    expect(items).toHaveLength(2);

    expect(items[0]).toMatchObject({
      id: 'usgs-3dep-co-2019-foothills-001',
      source: 'copc',
      assetUrl: 'https://example.org/3dep/co-foothills-2019/tile-001.copc.laz',
      bbox: [-105.30, 40.00, -105.27, 40.03],
      epsg: 26913,
      title: 'Colorado Foothills 2019 — Tile 001',
      pointCount: 12_400_000,
    });
    expect(items[0].datetime?.start).toBe('2019-08-15T00:00:00Z');

    expect(items[1]).toMatchObject({
      id: 'usgs-3dep-or-2020-portland-007',
      source: 'copc',
      assetUrl: 'https://example.org/3dep/or-portland-2020/tile-007.copc.laz',
    });
    // EPSG missing on the second feature — must be undefined, not 0.
    expect(items[1].epsg).toBeUndefined();
    // datetime range parses from start_datetime / end_datetime.
    expect(items[1].datetime).toEqual({
      start: '2020-06-01T00:00:00Z',
      end: '2020-09-30T00:00:00Z',
    });
  });

  it('returns an empty array for non-FeatureCollection payloads', () => {
    expect(parseFeatureCollection(null)).toEqual([]);
    expect(parseFeatureCollection({ type: 'Feature' })).toEqual([]);
    expect(parseFeatureCollection({ type: 'FeatureCollection' })).toEqual([]);
    expect(parseFeatureCollection('not-an-object')).toEqual([]);
  });

  it('drops malformed features (missing bbox, missing asset) without throwing', () => {
    const items = parseFeatureCollection(SAMPLE_FC);
    expect(items.find((i) => i.id === 'malformed-no-bbox')).toBeUndefined();
    expect(items.find((i) => i.id === 'malformed-no-asset')).toBeUndefined();
  });

  it('accepts 6-tuple bboxes (with elevation) and ignores the z extent', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'three-d-bbox',
          bbox: [-105.30, 40.00, 0, -105.27, 40.03, 100],
          properties: { 'proj:epsg': 26913 },
          assets: { data: { href: 'https://example.org/a.copc.laz' } },
        },
      ],
    };
    const items = parseFeatureCollection(fc);
    expect(items).toHaveLength(1);
    expect(items[0].bbox).toEqual([-105.30, 40.00, -105.27, 40.03]);
  });
});

describe('pcStacItemToCrsHint', () => {
  it('extracts the EPSG when present', () => {
    const items = parseFeatureCollection(SAMPLE_FC);
    const hint = pcStacItemToCrsHint(items[0]);
    expect(hint).toEqual({ epsg: 26913, source: 'planetary-computer-stac' });
  });

  it('returns null when the item carries no EPSG', () => {
    const items = parseFeatureCollection(SAMPLE_FC);
    expect(pcStacItemToCrsHint(items[1])).toBeNull();
  });
});

describe('searchByBbox', () => {
  const bbox: BboxWGS84 = [-105.30, 40.00, -105.27, 40.03];

  it('builds the correct STAC URL and returns parsed items', async () => {
    let receivedUrl = '';
    const stub: typeof fetch = async (input) => {
      receivedUrl = typeof input === 'string' ? input : (input as Request).url ?? '';
      return new Response(JSON.stringify(SAMPLE_FC), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const items = await searchByBbox({ bbox, limit: 5 }, stub);
    expect(items).toHaveLength(2);
    expect(receivedUrl).toContain(`${PLANETARY_COMPUTER_STAC}/search?`);
    expect(receivedUrl).toContain(`collections=${PC_COLLECTION_3DEP_COPC}`);
    expect(receivedUrl).toContain('bbox=-105.3%2C40%2C-105.27%2C40.03');
    expect(receivedUrl).toContain('limit=5');
  });

  it('clamps limit to the 1..50 range', async () => {
    let receivedUrl = '';
    const stub: typeof fetch = async (input) => {
      receivedUrl = typeof input === 'string' ? input : (input as Request).url ?? '';
      return new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    await searchByBbox({ bbox, limit: 999 }, stub);
    expect(receivedUrl).toContain('limit=50');
    await searchByBbox({ bbox, limit: 0 }, stub);
    expect(receivedUrl).toContain('limit=1');
  });

  it('throws PlanetaryComputerError on non-2xx response, with status code', async () => {
    const stub: typeof fetch = async () =>
      new Response('not found', { status: 404 });
    await expect(searchByBbox({ bbox }, stub)).rejects.toMatchObject({
      name: 'PlanetaryComputerError',
      status: 404,
    });
  });

  it('throws PlanetaryComputerError on invalid JSON', async () => {
    const stub: typeof fetch = async () =>
      new Response('not-json-at-all', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    await expect(searchByBbox({ bbox }, stub)).rejects.toBeInstanceOf(
      PlanetaryComputerError,
    );
  });

  it('rejects malformed bboxes with a descriptive error', async () => {
    const stub: typeof fetch = async () => new Response('', { status: 200 });
    await expect(
      searchByBbox({ bbox: [10, 10, 5, 5] as BboxWGS84 }, stub),
    ).rejects.toThrow(/west.*east/i);
    await expect(
      searchByBbox({ bbox: [-200, 0, 200, 1] as BboxWGS84 }, stub),
    ).rejects.toThrow(/WGS84/);
  });

  it('propagates AbortError when the signal aborts', async () => {
    const controller = new AbortController();
    const stub: typeof fetch = async (_input, init) => {
      // Mimic real fetch behaviour — throw AbortError when the signal fires.
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    };
    const promise = searchByBbox({ bbox, signal: controller.signal }, stub);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('signAssetUrl', () => {
  const rawHref = 'https://pceo.blob.core.windows.net/3dep/tile.copc.laz';
  const signedHref = 'https://pceo.blob.core.windows.net/3dep/tile.copc.laz?sv=2024-08-04&sig=abc123';

  it('hits the SAS /sign endpoint with the href query param', async () => {
    let receivedUrl = '';
    const stub: typeof fetch = async (input) => {
      receivedUrl = typeof input === 'string' ? input : (input as Request).url ?? '';
      return new Response(
        JSON.stringify({ href: signedHref, 'msft:expiry': '2026-12-31T23:59:59Z' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const result = await signAssetUrl(rawHref, stub);
    expect(result).toBe(signedHref);
    expect(receivedUrl).toContain(`${PLANETARY_COMPUTER_SAS}/sign?`);
    // The raw href travels URL-encoded; both `:` and `/` are encoded.
    expect(receivedUrl).toContain('href=https%3A%2F%2Fpceo.blob.core.windows.net');
  });

  it('throws PlanetaryComputerError when the SAS endpoint returns a non-2xx', async () => {
    const stub: typeof fetch = async () =>
      new Response('upstream failure', { status: 503 });
    await expect(signAssetUrl(rawHref, stub)).rejects.toMatchObject({
      name: 'PlanetaryComputerError',
      status: 503,
    });
  });

  it('throws when the response is missing the href field', async () => {
    const stub: typeof fetch = async () =>
      new Response(JSON.stringify({ 'msft:expiry': '2026-12-31T23:59:59Z' }), {
        status: 200,
      });
    await expect(signAssetUrl(rawHref, stub)).rejects.toThrow(/href/i);
  });

  it('throws on empty input rather than hitting the network', async () => {
    let called = false;
    const stub: typeof fetch = async () => {
      called = true;
      return new Response('', { status: 200 });
    };
    await expect(signAssetUrl('', stub)).rejects.toThrow(/empty/i);
    expect(called).toBe(false);
  });

  it('propagates AbortError when the signal aborts', async () => {
    const controller = new AbortController();
    const stub: typeof fetch = async (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    const promise = signAssetUrl(rawHref, stub, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('searchByLatLon', () => {
  it('expands the point to a default 0.05° square bbox', async () => {
    let receivedUrl = '';
    const stub: typeof fetch = async (input) => {
      receivedUrl = typeof input === 'string' ? input : (input as Request).url ?? '';
      return new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
      });
    };
    await searchByLatLon({ lat: 40.0, lon: -105.27 }, stub);
    // bbox=lon-r,lat-r,lon+r,lat+r  with r=0.05
    expect(receivedUrl).toMatch(/bbox=-105\.32%2C39\.95%2C-105\.22%2C40\.05/);
  });

  it('honours a custom radius', async () => {
    let receivedUrl = '';
    const stub: typeof fetch = async (input) => {
      receivedUrl = typeof input === 'string' ? input : (input as Request).url ?? '';
      return new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
      });
    };
    await searchByLatLon({ lat: 0, lon: 0, radiusDeg: 1.0 }, stub);
    expect(receivedUrl).toMatch(/bbox=-1%2C-1%2C1%2C1/);
  });
});

describe('tiles for one point', () => {
  const LAT = 39.74, LON = -104.99;
  const feature = (id: string, box: [number, number, number, number], date: string, ring?: number[][]) => ({
    type: 'Feature', id, bbox: box, properties: { datetime: `${date}T00:00:00Z` }, assets: { data: { href: `https://x.test/${id}.copc.laz` } },
    geometry: { type: 'Polygon', coordinates: [ring ?? [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]], [box[0], box[1]]]] },
  });
  const over = (id: string, date: string) => feature(id, [-105, 39.73, -104.98, 39.75], date);
  // A tile whose bbox holds the point and whose flown triangle does not.
  const strip = feature('strip', [-105, 39.73, -104.98, 39.75], '2021-01-01', [[-105, 39.73], [-104.98, 39.73], [-105, 39.7301], [-105, 39.73]]);
  const away = feature('away', [-105.06, 39.69, -105.05, 39.7], '2020-01-01'), farther = feature('farther', [-105.1, 39.6, -105.09, 39.61], '2020-01-01');
  const asked: string[] = [];
  const serve = (features: unknown[]): typeof fetch => async (u) => { asked.push(String(u)); return new Response(JSON.stringify({ type: 'FeatureCollection', features }), { status: 200 }); };

  it('asks for the point itself and lists the tiles that cover it, newest first', async () => {
    asked.length = 0;
    const { items } = await searchCovering({ lat: LAT, lon: LON }, serve([away, over('old', '2008-03-25'), strip, over('new', '2013-10-25')]));
    expect(items.map((i) => i.id)).toEqual(['new', 'old']);
    const [w, s, e, n] = new URL(asked[0]!).searchParams.get('bbox')!.split(',').map(Number);
    expect(e! - w!).toBeLessThan(1e-5);
    expect(n! - s!).toBeLessThan(1e-5);
    expect(w! < LON && LON < e! && s! < LAT && LAT < n!).toBe(true);
  });

  it('opens nothing unrelated in a gap', async () => {
    expect(await searchCovering({ lat: LAT, lon: LON }, serve([away, strip]))).toEqual({ items: [], complete: true, problem: null });
  });

  it('gives nearby tiles with their distance, nearest first, only from their own search', async () => {
    const { items } = await searchNearby({ lat: LAT, lon: LON }, serve([farther, over('here', '2013-01-01'), away]));
    expect(items.map((i) => i.id)).toEqual(['away', 'farther']);
    expect(itemDistanceKm(items[0]!, LAT, LON)).toBeGreaterThan(5);
    expect(itemCovers(items[0]!, LAT, LON)).toBe(false);
  });
});

describe('coverage and distance on the stated geometry', () => {
  const ring = (w: number, s: number, e: number, n: number): number[][] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  const parsed = (geometry: unknown, bbox = [-105, 39, -104, 40]): PcStacItem => parseFeatureCollection({
    type: 'FeatureCollection', features: [{ id: 'a', bbox, geometry, properties: {}, assets: { data: { href: 'https://x.test/a.copc.laz' } } }],
  })[0]!;

  it('includes all four sides and the corners, so a shared edge lists both tiles', () => {
    const west = parsed({ type: 'Polygon', coordinates: [ring(-105, 39, -104.5, 40)] });
    const east = parsed({ type: 'Polygon', coordinates: [ring(-104.5, 39, -104, 40)] });
    for (const [lat, lon] of [[39.5, -105], [39.5, -104.5], [39, -104.7], [40, -104.7], [39, -105], [40, -104.5]] as const) {
      expect(itemCoverage(west, lat, lon)).toBe('geometry');
      expect(itemDistanceKm(west, lat, lon)).toBe(0);
    }
    expect(itemCovers(east, 39.5, -104.5)).toBe(true);
    expect(itemCovers(west, 39.5, -104.4999)).toBe(false);
    const diagonal = parsed({ type: 'Polygon', coordinates: [[[-105, 39], [-104, 39.3], [-105, 39.7], [-105, 39]]] });
    expect(itemCovers(diagonal, 39.1, -105 + 1 / 3)).toBe(true);
  });

  it('keeps holes out, holds the hole edge, and measures from inside a hole to its edge', () => {
    const holed = parsed({ type: 'Polygon', coordinates: [ring(-105, 39, -104, 40), ring(-104.6, 39.4, -104.4, 39.6)] });
    expect(itemCoverage(holed, 39.5, -104.5)).toBe('none');
    expect(itemDistanceKm(holed, 39.5, -104.5)).toBeCloseTo(0.1 * 111.32 * Math.cos((39.5 * Math.PI) / 180), 1);
    expect(itemCovers(holed, 39.5, -104.6)).toBe(true);
    expect(itemCovers(holed, 39.2, -104.5)).toBe(true);
  });

  it('keeps the parts of a multipart survey apart, overlapping or not', () => {
    const multi = parsed({ type: 'MultiPolygon', coordinates: [[ring(-105, 39, -104.8, 40), ring(-104.95, 39.4, -104.9, 39.6)], [ring(-104.2, 39, -104, 40)], [ring(-104.1, 39, -104, 40)]] });
    expect(itemCovers(multi, 39.5, -104.1)).toBe(true);
    expect(itemCovers(multi, 39.5, -104.05)).toBe(true); // two overlapping parts
    expect(itemCovers(multi, 39.5, -104.92)).toBe(false); // hole of the first part
    expect(itemCovers(multi, 39.5, -104.5)).toBe(false);
    expect(itemDistanceKm(multi, 39.5, -104.5)).toBeGreaterThan(20);
  });

  it('gives a point outside a triangle but inside its box its own distance', () => {
    const t = parsed({ type: 'Polygon', coordinates: [[[-105, 39], [-104, 39], [-105, 40], [-105, 39]]] });
    expect(itemCoverage(t, 39.9, -104.1)).toBe('none');
    expect(itemDistanceKm(t, 39.9, -104.1)).toBeGreaterThan(40);
  });

  it('confirms nothing from an extent alone, missing or unreadable geometry alike', async () => {
    for (const g of [undefined, null, { type: 'Polygon', coordinates: [[[-105, 39], ['x', 39], [-104, 40], [-105, 39]]] }, { type: 'Polygon', coordinates: [[[-105, 39], null, [-104, 40], [-105, 39]]] }]) {
      const item = parsed(g);
      expect(itemCoverage(item, 39.5, -104.5)).toBe('extent');
      expect(itemCovers(item, 39.5, -104.5)).toBe(false);
    }
  });
});

describe('survey dates and point counts', () => {
  const read = (properties: Record<string, unknown>, id = 'a'): PcStacItem => parseFeatureCollection({
    type: 'FeatureCollection', features: [{ id, bbox: [-105, 39, -104, 40], properties, assets: { data: { href: `https://x.test/${id}.copc.laz` } } }],
  })[0]!;
  const DAY = '2020-05-01T00:00:00Z', LATER = '2020-06-01T00:00:00Z';

  it.each([
    ['one instant', { datetime: DAY }, { start: DAY }],
    ['a period', { datetime: null, start_datetime: DAY, end_datetime: LATER }, { start: DAY, end: LATER }],
    ['an offset, as its UTC day', { datetime: '2020-05-01T23:00:00-05:00' }, { start: '2020-05-02T04:00:00Z' }],
    ['a leap day', { datetime: '2020-02-29T12:00:00Z' }, { start: '2020-02-29T12:00:00Z' }],
  ])('reads %s', (_name, props, want) => {
    expect(read(props).datetime).toEqual(want);
  });

  it.each([
    ['no date', {}],
    ['a text that is no date', { datetime: 'not-a-date' }],
    ['a day the calendar lacks', { datetime: '2021-02-29T00:00:00Z' }],
    ['a time the clock lacks', { datetime: '2020-05-01T25:00:00Z' }],
    ['a day without a time', { datetime: '2020-05-01' }],
    ['a time without a zone', { datetime: '2020-05-01T00:00:00' }],
    ['a number', { datetime: 20200501 }],
    ['a start that is no date', { start_datetime: 'not-a-date', end_datetime: LATER }],
    ['an end that is no date', { start_datetime: DAY, end_datetime: 'not-a-date' }],
    ['an end before the start', { start_datetime: LATER, end_datetime: DAY }],
    ['a start without an end', { start_datetime: DAY }],
  ])('states no survey date for %s', (_name, props) => {
    const item = read(props);
    expect(item.datetime).toBeUndefined();
    expect(item.id).toBe('a');
  });

  it('keeps a whole count and leaves any other out', () => {
    expect(read({ 'pc:count': 12_400_000 }).pointCount).toBe(12_400_000);
    for (const n of [1.9, 0, -5, 2 ** 53, '12', null, undefined]) expect(read({ 'pc:count': n }).pointCount, String(n)).toBeUndefined();
  });

  it('sorts by instant, with a tile whose date cannot be read after the dated ones', async () => {
    const features = [['bad', 'not-a-date'], ['early', '2020-05-02T01:00:00+09:00'], ['late', '2020-05-01T23:00:00-05:00']].map(([id, datetime]) => ({
      id, bbox: [-105, 39, -104, 40], properties: { datetime }, assets: { data: { href: `https://x.test/${id}.copc.laz` } },
    }));
    const { items } = await searchCovering({ lat: 39.5, lon: -104.5 }, async () => new Response(JSON.stringify({ type: 'FeatureCollection', features })));
    expect(items.map((i) => i.id)).toEqual(['late', 'early', 'bad']);
  });
});

describe('every page of a search', () => {
  const LAT = 39.5, LON = -104.5;
  const f = (id: string, year: string) => ({
    id, bbox: [-105, 39, -104, 40], properties: { start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: '2022-01-01T00:00:00Z' }, assets: { data: { href: `https://x.test/${id}.copc.laz` } },
    geometry: { type: 'Polygon', coordinates: [[[-105, 39], [-104, 39], [-104, 40], [-105, 40], [-105, 39]]] },
  });
  const page = (features: unknown[], next?: object): Response =>
    new Response(JSON.stringify({ type: 'FeatureCollection', features, links: [{ rel: 'self', href: 'x' }, ...(next ? [{ rel: 'next', ...next }] : [])] }), { status: 200 });
  const NEXT = `${PLANETARY_COMPUTER_STAC}/search?token=next:2`;
  type Call = { url: string; init: RequestInit };
  const serve = (answers: Array<() => Response>) => {
    const calls: Call[] = [];
    const fetcher: typeof fetch = async (u, init) => { calls.push({ url: String(u), init: init! }); return answers[calls.length - 1]!(); };
    return { calls, fetcher };
  };
  const at = { lat: LAT, lon: LON };

  it('finds a hit on page two, once, sorted over both pages', async () => {
    const { calls, fetcher } = serve([() => page([f('old', '2010')], { href: NEXT }), () => page([f('old', '2010'), f('new', '2020')])]);
    const r = await searchCovering(at, fetcher);
    expect(r.items.map((i) => i.id)).toEqual(['new', 'old']);
    expect(r.items[0]!.datetime).toEqual({ start: '2020-01-01T00:00:00Z', end: '2022-01-01T00:00:00Z' });
    expect(r.complete).toBe(true);
    expect(calls[1]).toMatchObject({ url: NEXT, init: { method: 'GET', credentials: 'omit' } });
  });

  it('follows the POST form, merged with the search or on its own', async () => {
    const { calls, fetcher } = serve([
      () => page([], { href: `${PLANETARY_COMPUTER_STAC}/search`, method: 'POST', merge: true, body: { token: 'a' } }),
      () => page([], { href: `${PLANETARY_COMPUTER_STAC}/search`, method: 'POST', body: { token: 'b' } }),
      () => page([f('x', '2020')]),
    ]);
    expect((await searchCovering(at, fetcher)).items).toHaveLength(1);
    expect(JSON.parse(String(calls[1]!.init.body))).toMatchObject({ collections: [PC_COLLECTION_3DEP_COPC], limit: 50, token: 'a' });
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ token: 'b' });
  });

  it('keeps what it read when the second page is offline, fails or is malformed', async () => {
    for (const second of [() => { throw new TypeError('Failed to fetch'); }, () => new Response('', { status: 503 }), () => new Response('{"type":"Feature"}', { status: 200 })]) {
      const r = await searchCovering(at, serve([() => page([f('a', '2020')], { href: NEXT }), second]).fetcher);
      expect(r.items.map((i) => i.id)).toEqual(['a']);
      expect(r.complete).toBe(false);
      expect(r.problem).toMatch(/page 2 could not be read/);
    }
  });

  it('asks no other server, and stops on a repeated link and at the page limit', async () => {
    for (const href of ['https://elsewhere.test/search?token=2', 'http://planetarycomputer.microsoft.com/api/stac/v1/search', '//elsewhere.test/x']) {
      const { calls, fetcher } = serve([() => page([f('a', '2020')], { href })]);
      expect(await searchCovering(at, fetcher)).toMatchObject({ complete: false, problem: 'the next-page link points to another server' });
      expect(calls).toHaveLength(1);
    }
    const loop = serve([() => page([], { href: NEXT }), () => page([], { href: NEXT })]);
    expect((await searchCovering(at, loop.fetcher)).problem).toMatch(/repeats a page/);
    let n = 0;
    const endless: typeof fetch = async () => page([f(`t${n}`, '2020')], { href: `${NEXT}${n++}` });
    const capped = await searchCovering(at, endless);
    expect(n).toBe(MAX_SEARCH_PAGES);
    expect(capped).toMatchObject({ complete: false, problem: `the search stopped after ${MAX_SEARCH_PAGES} pages` });
    expect(capped.items).toHaveLength(MAX_SEARCH_PAGES);
  });

  it('cancels between pages and while a page is on its way', async () => {
    const c = new AbortController();
    const { calls, fetcher } = serve([() => { c.abort(); return page([], { href: NEXT }); }]);
    await expect(searchCovering({ ...at, signal: c.signal }, fetcher)).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(1);
    const abort: typeof fetch = async (u) => { if (String(u) !== NEXT) return page([], { href: NEXT }); throw new DOMException('x', 'AbortError'); };
    await expect(searchCovering(at, abort)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('tells a malformed first page from a valid empty one', async () => {
    for (const body of ['{}', '[]', 'null', '{"type":"FeatureCollection"}', '{"type":"FeatureCollection","features":{}}']) {
      await expect(searchCovering(at, async () => new Response(body, { status: 200 }))).rejects.toThrow(/malformed collection/);
    }
    expect(await searchCovering(at, serve([() => page([])]).fetcher)).toEqual({ items: [], complete: true, problem: null });
  });

  it('does not call a search finished when a record on it could not be read', async () => {
    expect(await searchCovering(at, serve([() => page([{ id: 'x' }])]).fetcher)).toMatchObject({ items: [], complete: false, problem: '1 record could not be read' });
  });

  it('sends the dates with every search page, by GET link and by merged POST', async () => {
    const datetime = '2020-05-01T00:00:00Z/2020-06-01T00:00:00Z';
    const { calls, fetcher } = serve([
      () => page([], { href: `${PLANETARY_COMPUTER_STAC}/search`, method: 'POST', merge: true, body: { token: 'a' } }),
      () => page([]),
    ]);
    await searchAllByBbox({ bbox: [-105, 39, -104, 40], limit: 50, datetime }, fetcher);
    expect(new URL(calls[0]!.url).searchParams.get('datetime')).toBe(datetime);
    expect(JSON.parse(String(calls[1]!.init.body))).toMatchObject({ datetime, token: 'a' });
  });

  it('counts one item per collection and id, and the records it could not read', async () => {
    const { fetcher } = serve([
      () => page([f('a', '2020'), { ...f('a', '2020'), collection: PC_COLLECTION_3DEP_COPC }, { ...f('a', '2020'), collection: 'other' }], { href: NEXT }),
      () => page([f('a', '2020'), { id: 'x' }, { id: 'y' }]),
    ]);
    const pages: Array<[number, number]> = [];
    const r = await searchAllByBbox({ bbox: [-105, 39, -104, 40], limit: 50 }, fetcher, (n, items) => pages.push([n, items]));
    expect(r.items.map((i) => i.collection)).toEqual([undefined, 'other']);
    expect(r).toMatchObject({ unreadable: 2, complete: false });
    expect(pages).toEqual([[1, 2], [2, 2]]);
  });

  it('keeps every date as the provider wrote it, with the entry dates apart', () => {
    const [item] = parseFeatureCollection({ type: 'FeatureCollection', features: [{
      ...f('a', '2020'), properties: { datetime: null, start_datetime: '2020-05-01', end_datetime: 20200601, created: '2023-02-01T00:00:00Z', updated: '2024-01-01T00:00:00Z' },
    }] });
    expect(item!.dates).toEqual({ start: '2020-05-01', end: '20200601', created: '2023-02-01T00:00:00Z', updated: '2024-01-01T00:00:00Z' });
  });

  it('sorts the nearby tiles of every page before cutting the list', async () => {
    const near = (id: string, d: number) => ({ ...f(id, '2020'), bbox: [-104.5 + d, 39.5, -104.49 + d, 39.51], geometry: { type: 'Polygon', coordinates: [[[-104.5 + d, 39.5], [-104.49 + d, 39.5], [-104.49 + d, 39.51], [-104.5 + d, 39.51], [-104.5 + d, 39.5]]] } });
    const far = Array.from({ length: 12 }, (_, i) => near(`far${i}`, 0.03));
    const r = await searchNearby(at, serve([() => page(far, { href: NEXT }), () => page([near('close', 0.001)])]).fetcher);
    expect(r.items[0]!.id).toBe('close');
    expect(r.items).toHaveLength(12);
    expect(r.total).toBe(13);
  });
});

describe('STAC projection: the selected Asset decides the CRS', () => {
  function one(props: Record<string, unknown>, asset: Record<string, unknown> = {}): PcStacItem | undefined {
    return parseFeatureCollection({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        id: 'proj-case',
        bbox: [-105.3, 40.0, -105.27, 40.03],
        properties: props,
        assets: { data: { href: 'https://example.org/a.copc.laz', ...asset } },
      }],
    })[0];
  }

  it('uses the Asset code over the Item code', () => {
    expect(one({ 'proj:epsg': 26912 }, { 'proj:epsg': 26913 })?.epsg).toBe(26913);
    expect(one({ 'proj:code': 'EPSG:26912' }, { 'proj:code': 'EPSG:26913' })?.epsg).toBe(26913);
  });

  it('falls back to the Item when the Asset declares nothing', () => {
    expect(one({ 'proj:epsg': 26912 })?.epsg).toBe(26912);
  });

  it('reads proj:code', () => {
    expect(one({ 'proj:code': 'EPSG:26913' })?.epsg).toBe(26913);
  });

  it('accepts matching proj:code and proj:epsg', () => {
    expect(one({ 'proj:code': 'EPSG:26913', 'proj:epsg': 26913 })?.epsg).toBe(26913);
  });

  it('leaves a malformed code unresolved', () => {
    expect(one({ 'proj:epsg': '26912junk' })?.epsg).toBeUndefined();
    expect(one({ 'proj:epsg': 26912.5 })?.epsg).toBeUndefined();
    expect(one({ 'proj:code': 'EPSG:26913x' })?.epsg).toBeUndefined();
    expect(one({ 'proj:code': 'IAU_2015:30100' })?.epsg).toBeUndefined();
  });

  it('leaves conflicting fields unresolved', () => {
    expect(one({ 'proj:code': 'EPSG:26913', 'proj:epsg': 26912 })?.epsg).toBeUndefined();
    // A contradictory Asset does not fall back to the Item.
    expect(one({ 'proj:epsg': 26913 }, { 'proj:code': 'EPSG:26912', 'proj:epsg': 26913 })?.epsg).toBeUndefined();
  });
});

describe('a footprint that cannot be trusted', () => {
  const ring = (w: number, s: number, e: number, n: number): unknown[][] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  const parsed = (geometry: unknown, bbox: number[] = [-105, 39, -104, 40]): PcStacItem | undefined => parseFeatureCollection({
    type: 'FeatureCollection', features: [{ id: 'a', bbox, geometry, properties: {}, assets: { data: { href: 'https://x.test/a.copc.laz' } } }],
  })[0];

  it('falls back to the extent when a vertex is null, so a point far outside is not covered', () => {
    const item = parsed({ type: 'Polygon', coordinates: [[[-105, 39], [-104, 39], [null, 39.5], [-104, 40], [-105, 40], [-105, 39]]] })!;
    expect(item.footprint).toBeUndefined();
    expect(itemCoverage(item, 39.5, -104.5)).toBe('extent');
    expect(itemCoverage(item, 39.5, -80)).toBe('none');
  });

  it('rejects text, open, flat and out-of-extent rings', () => {
    for (const g of [
      { type: 'Polygon', coordinates: [[['-105', 39], [-104, 39], [-104, 40], [-105, 40], ['-105', 39]]] },
      { type: 'Polygon', coordinates: [[[-105, 39], [-104, 39], [-104, 40], [-105, 40], [-105, 39.5]]] },
      { type: 'Polygon', coordinates: [[[-105, 39], [-104.5, 39.5], [-104, 40], [-105, 39]]] },
      { type: 'Polygon', coordinates: [ring(-81, 39, -80, 40)] },
    ]) {
      const item = parsed(g)!;
      expect(item.footprint).toBeUndefined();
      expect(itemCoverage(item, 39.5, -80.5)).toBe('none');
    }
  });

  it('keeps a real zero coordinate', () => {
    const item = parsed({ type: 'Polygon', coordinates: [ring(-0.5, 0, 0, 0.5)] }, [-0.5, 0, 0, 0.5])!;
    expect(item.footprint).toBeDefined();
    expect(itemCoverage(item, 0, 0)).toBe('geometry');
    expect(itemCoverage(item, 0.25, -0.25)).toBe('geometry');
    expect(itemCoverage(item, 0.25, 0.25)).toBe('none');
  });
});

describe('surveys that cross 180° longitude', () => {
  const ring = (w: number, s: number, e: number, n: number): number[][] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  const split = { type: 'MultiPolygon', coordinates: [[ring(179, -17, 180, -16)], [ring(-180, -17, -179, -16)]] };
  const feature = (geometry?: unknown) => ({ id: 'fiji', bbox: [179, -17, -179, -16], geometry, properties: {}, assets: { data: { href: 'https://x.test/fiji.copc.laz' } } });
  const one = (geometry?: unknown): PcStacItem => parseFeatureCollection({ type: 'FeatureCollection', features: [feature(geometry)] })[0]!;

  it('keeps an item whose extent has west greater than east, and its split footprint', () => {
    const item = one(split);
    expect(item).toBeDefined();
    expect(item.bbox).toEqual([179, -17, -179, -16]);
    expect(item.footprint).toHaveLength(2);
  });

  it('finds both sides and leaves Greenwich out, by geometry and by extent', () => {
    for (const [item, how] of [[one(split), 'geometry'], [one(), 'extent']] as const) {
      expect(itemCoverage(item, -16.5, 179.5)).toBe(how);
      expect(itemCoverage(item, -16.5, -179.5)).toBe(how);
      expect(itemCoverage(item, -16.5, 180)).toBe(how);
      expect(itemCoverage(item, -16.5, 0)).toBe('none');
      expect(itemCoverage(item, -16.5, 178.5)).toBe('none');
    }
  });

  it('measures distance across the boundary', () => {
    const kx = 111.32 * Math.cos((-16.5 * Math.PI) / 180);
    for (const item of [one(split), one()]) {
      expect(itemDistanceKm(item, -16.5, -178.9)).toBeCloseTo(0.1 * kx, 1);
      expect(itemDistanceKm(item, -16.5, 178.9)).toBeCloseTo(0.1 * kx, 1);
    }
  });

  it('wraps a location search at 180° and finds the survey from either side', async () => {
    const asked: string[] = [];
    const fetcher: typeof fetch = async (u) => { asked.push(String(u)); return new Response(JSON.stringify({ type: 'FeatureCollection', features: [feature(split)] }), { status: 200 }); };
    const covering = await searchCovering({ lat: -16.5, lon: 180 }, fetcher);
    expect(covering.items.map((i) => i.id)).toEqual(['fiji']);
    const [w, , e] = new URL(asked[0]!).searchParams.get('bbox')!.split(',').map(Number);
    expect(w).toBeGreaterThan(179.99);
    expect(e).toBeLessThan(-179.99);
    asked.length = 0;
    const near = await searchNearby({ lat: -16.5, lon: 178.98 }, fetcher);
    expect(near.items.map((i) => i.id)).toEqual(['fiji']);
    asked.length = 0;
    await searchNearby({ lat: -16.5, lon: -179.98 }, fetcher);
    const [w2, , e2] = new URL(asked[0]!).searchParams.get('bbox')!.split(',').map(Number);
    expect(w2).toBeCloseTo(179.97, 6);
    expect(e2).toBeCloseTo(-179.93, 6);
  });

  it('accepts a crossing search box and still rejects a flat one', async () => {
    const stub: typeof fetch = async () => new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), { status: 200 });
    await expect(searchByBbox({ bbox: [179, 0, -179, 1] }, stub)).resolves.toEqual([]);
    await expect(searchByBbox({ bbox: [5, 0, 5, 1] }, stub)).rejects.toThrow(/west.*east/i);
    await searchByLatLon({ lat: 0, lon: 179.99, radiusDeg: 0.05 }, async (u) => {
      const [w, , e] = new URL(String(u)).searchParams.get('bbox')!.split(',').map(Number);
      expect(w).toBeCloseTo(179.94, 6);
      expect(e).toBeCloseTo(-179.96, 6);
      return stub(u);
    });
  });
});
