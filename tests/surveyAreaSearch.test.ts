/**
 * The survey search by outline and dates: what is sent, what is listed under
 * which heading, and what a search that could not read everything says.
 * Every answer is served by the test.
 */
import { describe, expect, test } from 'vitest';
import { outgoing, searchSurveys, surveyArea, type SurveyArea, type SurveySearchResult } from '../src/io/catalog/surveyAreaSearch';
import { dayRange, type DayRange } from '../src/io/catalog/surveyDates';
import { PLANETARY_COMPUTER_STAC } from '../src/io/catalog/planetaryComputer';
import type { PlaneRing } from '../src/geo/polygonRelation';

/** A U open to the north, in degrees near Denver. Its notch is x 3 to 7, y above 3, in hundredths. */
const at = (x: number, y: number): [number, number] => [-105 + x / 100, 39 + y / 100];
const ring = (...points: Array<[number, number]>): Array<[number, number]> => points.map(([x, y]) => at(x, y));
const box = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => ring([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
const U = ring([0, 0], [10, 0], [10, 10], [7, 10], [7, 3], [3, 3], [3, 10], [0, 10]);

const areaOf = (r: PlaneRing, caveat: string | null = null): SurveyArea => {
  const a = surveyArea('Plot', r, caveat);
  if ('refusal' in a) throw new Error(a.refusal);
  return a;
};
const refusalOf = (r: PlaneRing): string => { const a = surveyArea('Plot', r); return 'refusal' in a ? a.refusal : ''; };
const ALL = dayRange('', '') as DayRange;

interface FeatureOptions { readonly holes?: Array<Array<[number, number]>>; readonly props?: object; readonly geometry?: unknown; readonly collection?: string; readonly bbox?: number[] }
function feature(id: string, outline: Array<[number, number]>, o: FeatureOptions = {}): object {
  const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
  const close = (r: Array<[number, number]>) => [...r, r[0]!];
  return {
    type: 'Feature', id, collection: o.collection ?? '3dep-lidar-copc',
    bbox: o.bbox ?? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    properties: o.props ?? { datetime: '2020-05-10T00:00:00Z' },
    geometry: o.geometry === undefined ? { type: 'Polygon', coordinates: [outline, ...(o.holes ?? [])].map(close) } : o.geometry,
    assets: { data: { href: `https://tiles.test/${id}.copc.laz` } },
  };
}
const page = (features: object[], next?: string): Response =>
  new Response(JSON.stringify({ type: 'FeatureCollection', features, links: next ? [{ rel: 'next', href: next }] : [] }), { status: 200 });
const NEXT = (n: number): string => `${PLANETARY_COMPUTER_STAC}/search?token=${n}`;

function serve(...pages: Array<() => Response | Promise<Response>>) {
  const asked: string[] = [];
  const fetcher = (async (url: string) => { asked.push(String(url)); return pages[asked.length - 1]!(); }) as unknown as typeof fetch;
  return { asked, fetcher };
}
const run = (area: SurveyArea, fetcher: typeof fetch, dates: DayRange = ALL): Promise<SurveySearchResult> =>
  searchSurveys({ area, dates }, { signal: new AbortController().signal }, fetcher);
const names = (r: SurveySearchResult): string[] => r.matches.map((m) => `${m.item.id} ${m.relation}`);

describe('surveyArea', () => {
  test('widens the box outward to five decimals', () => {
    const a = areaOf([[-105.1234567, 39.1234567], [-105.0000001, 39.1234567], [-105.0000001, 39.2000009]]);
    expect(a.bbox).toEqual([-105.12346, 39.12345, -105, 39.20001]);
    expect(a.vertices).toBe(3);
  });

  test('keeps a side that already has five decimals, and stops at the edge of the world', () => {
    expect(areaOf([[-105.1, 39.7], [-104.9, 39.7], [-104.9, 39.8]]).bbox).toEqual([-105.1, 39.7, -104.9, 39.8]);
    expect(areaOf([[-180, 89.9], [-179, 89.9], [-179, 90]]).bbox).toEqual([-180, 89.9, -179, 90]);
    expect(Object.is(areaOf([[0, 0], [1, 0], [1, 1]]).bbox[0], 0)).toBe(true);
  });

  test('refuses an outline it cannot search with, and says why', () => {
    expect(refusalOf([[179, 0], [-179, 0], [-179, 1], [179, 1]])).toMatch(/crosses 180 degrees/);
    expect(refusalOf([[181, 0], [182, 0], [182, 1]])).toMatch(/leaves longitude/);
    expect(refusalOf([[0, 89], [1, 89], [1, 91]])).toMatch(/leaves longitude/);
    expect(refusalOf([[0, NaN], [1, 0], [1, 1]])).toMatch(/leaves longitude/);
    expect(refusalOf([[0, 0], [4, 4], [4, 0], [0, 3]])).toMatch(/crosses or touches itself/);
    expect(refusalOf([[0, 0], [1, 1], [2, 2]])).toMatch(/encloses no area/);
    const codeOf = (r: PlaneRing): string => { const a = surveyArea('Plot', r); return 'refusal' in a ? a.code : ''; };
    expect(codeOf([[179, 0], [-179, 0], [-179, 1], [179, 1]])).toBe('frame.unsupported');
    expect(codeOf([[0, NaN], [1, 0], [1, 1]])).toBe('geometry.invalid');
    expect(codeOf([[0, 0], [4, 4], [4, 0], [0, 3]])).toBe('geometry.invalid');
  });
});

describe('searchSurveys', () => {
  test('sends the box and the dates it states, and no vertex of the outline', async () => {
    const outline: PlaneRing = [[-105.0312345, 39.0112345], [-104.9612345, 39.0212345], [-104.9912345, 39.0812345]];
    const q = { area: areaOf(outline), dates: dayRange('2020-05-01', '2020-05-31') as DayRange };
    const { asked, fetcher } = serve(() => page([], NEXT(2)), () => page([]));
    await searchSurveys(q, { signal: new AbortController().signal }, fetcher);
    const first = new URL(asked[0]!);
    const said = outgoing(q);
    expect([...first.searchParams.keys()].sort()).toEqual(['bbox', 'collections', 'datetime', 'limit']);
    expect(first.searchParams.get('bbox')).toBe(said.bbox);
    expect(first.searchParams.get('datetime')).toBe(said.datetime);
    expect(first.searchParams.get('collections')).toBe(said.collection);
    expect(first.searchParams.get('limit')).toBe('50');
    for (const v of outline.flat()) for (const url of asked) expect(url).not.toContain(String(Math.abs(v)));
  });

  test('sends no datetime when no day was given', async () => {
    const { asked, fetcher } = serve(() => page([]));
    await run(areaOf(U), fetcher);
    expect(new URL(asked[0]!).searchParams.has('datetime')).toBe(false);
  });

  test('two pages: duplicates, a false box hit, containment, a hole, a crossing, a shared edge and an unknown outline', async () => {
    const { asked, fetcher } = serve(
      () => page([
        feature('inside', box(1, 1, 2, 2)),
        feature('notch', box(4, 4, 6, 9)),
        feature('across', box(-2, 1, 12, 2)),
        feature('east', box(10, 0, 20, 10)),
      ], NEXT(2)),
      () => page([
        feature('inside', box(1, 1, 2, 2)),
        feature('round', box(-5, -5, 15, 15)),
        feature('holed', box(-5, -5, 15, 15), { holes: [box(-1, -1, 11, 11)] }),
        feature('unknown', box(1, 1, 2, 2), { geometry: null }),
        feature('unknown-notch', box(4, 4, 6, 9), { geometry: null }),
      ]),
    );
    const r = await run(areaOf(U), fetcher);
    expect(asked).toHaveLength(2);
    expect(names(r)).toEqual(['inside meets', 'across meets', 'round meets', 'east touches', 'unknown unconfirmed']);
    expect(r.counts).toEqual({ meets: 3, touches: 1, unconfirmed: 1, unreadable: 0, outsideArea: 3, outsideDates: 0, undated: 0 });
    expect(r).toMatchObject({ complete: true, problem: null });
    expect(r.matches[4]!.why).toBe('it states no usable outline');
  });

  test('an outline that is no simple polygon, or crosses 180 degrees, is unconfirmed with its reason', async () => {
    const bow = ring([1, 1], [4, 4], [4, 1], [1, 3]);
    const r = await run(areaOf(U), serve(() => page([
      feature('bow', bow),
      feature('wide', box(1, 1, 2, 2), { bbox: [170, 38, -100, 41] }),
    ])).fetcher);
    expect(names(r)).toEqual(['bow unconfirmed', 'wide unconfirmed']);
    expect(r.matches[0]!.why).toMatch(/crosses or touches itself/);
    expect(r.matches[1]!.why).toMatch(/crosses 180 degrees/);
  });

  test('a tile in two parts meets the area when one part does', async () => {
    const parts = (a: Array<[number, number]>, b: Array<[number, number]>) => ({ type: 'MultiPolygon', coordinates: [[[...a, a[0]]], [[...b, b[0]]]] });
    const r = await run(areaOf(U), serve(() => page([
      feature('two', box(4, 4, 12, 9), { geometry: parts(box(4, 4, 6, 9), box(9, 4, 12, 9)) }),
      feature('clear', box(4, 4, 20, 9), { geometry: parts(box(4, 4, 6, 9), box(12, 4, 20, 9)) }),
    ])).fetcher);
    expect(names(r)).toEqual(['two meets']);
    expect(r.counts.outsideArea).toBe(1);
  });

  test('keeps the closing midnight out, and lists absent and unclear dates apart', async () => {
    const tile = (id: string, props: object): object => feature(id, box(1, 1, 2, 2), { props });
    const r = await run(areaOf(U), serve(() => page([
      tile('last', { datetime: '2020-05-31T23:59:59Z' }),
      tile('next', { datetime: '2020-06-01T00:00:00Z' }),
      tile('first', { datetime: '2020-05-01T00:00:00Z' }),
      tile('none', { datetime: null, created: '2020-05-10T00:00:00Z' }),
      tile('year', { datetime: '2020' }),
    ])).fetcher, dayRange('2020-05-01', '2020-05-31') as DayRange);
    expect(names(r)).toEqual(['last meets', 'first meets', 'none meets', 'year meets']);
    expect(r.counts).toMatchObject({ meets: 4, outsideDates: 1, undated: 2 });
    expect(r.matches.map((m) => m.acquired.kind)).toEqual(['stated', 'stated', 'absent', 'unclear']);
    expect(r.matches[2]!.item.dates).toEqual({ created: '2020-05-10T00:00:00Z' });
  });

  test('an unreadable record or one from another collection makes the answer partial', async () => {
    const r = await run(areaOf(U), serve(() => page([{ id: 'broken' }, feature('other', box(1, 1, 2, 2), { collection: 'naip' })])).fetcher);
    expect(r.matches).toEqual([]);
    expect(r).toMatchObject({ complete: false, counts: { unreadable: 2 } });
    expect(r.problem).toMatch(/could not be read/);
    const foreign = await run(areaOf(U), serve(() => page([feature('other', box(1, 1, 2, 2), { collection: 'naip' })])).fetcher);
    expect(foreign).toMatchObject({ complete: false, problem: '1 record from another collection' });
  });

  test('a next link to another server is not followed, and what was read is kept as partial', async () => {
    const { asked, fetcher } = serve(() => page([feature('inside', box(1, 1, 2, 2))], 'https://elsewhere.test/search?token=2'));
    const r = await run(areaOf(U), fetcher);
    expect(asked).toHaveLength(1);
    expect(names(r)).toEqual(['inside meets']);
    expect(r).toMatchObject({ complete: false, problem: 'the next-page link points to another server' });
  });

  test('stops at the page limit and says the answer is partial', async () => {
    let n = 0;
    const r = await run(areaOf(U), (async () => page([feature(`t${++n}`, box(1, 1, 2, 2))], NEXT(n + 1))) as unknown as typeof fetch);
    expect(n).toBe(20);
    expect(r.matches).toHaveLength(20);
    expect(r.complete).toBe(false);
  });

  test('a first page that fails offline throws; a later one keeps the first', async () => {
    const offline = (): never => { throw new TypeError('Failed to fetch'); };
    await expect(run(areaOf(U), serve(offline).fetcher)).rejects.toThrow('Failed to fetch');
    const r = await run(areaOf(U), serve(() => page([feature('inside', box(1, 1, 2, 2))], NEXT(2)), offline).fetcher);
    expect(names(r)).toEqual(['inside meets']);
    expect(r.complete).toBe(false);
  });

  test('an abort between pages asks for nothing more and gives no answer', async () => {
    const c = new AbortController();
    const seen: number[] = [];
    const { asked, fetcher } = serve(() => page([feature('inside', box(1, 1, 2, 2))], NEXT(2)), () => page([]));
    const p = searchSurveys({ area: areaOf(U), dates: ALL }, { signal: c.signal, onPage: (pages) => { seen.push(pages); c.abort(); } }, fetcher);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(asked).toHaveLength(1);
    expect(seen).toEqual([1]);
  });

  test('an abort while tiles are compared gives no answer', async () => {
    const c = new AbortController();
    const many = Array.from({ length: 50 }, (_, i) => feature(`t${i}`, box(1, 1, 2, 2)));
    const p = searchSurveys({ area: areaOf(U), dates: ALL }, { signal: c.signal, onPage: () => { setTimeout(() => c.abort(), 0); } }, serve(() => page(many)).fetcher);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});
