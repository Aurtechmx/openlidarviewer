/**
 * The form of "Find surveys for this area", driven on a recording DOM: what it
 * shows before Search, what it asks for, and what happens to the list when the
 * area changes, a search is cancelled or fails, or a tile does not open.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';
import { surveyArea, type SurveyArea } from '../src/io/catalog/surveyAreaSearch';
import type { AreaSearchDeps } from '../src/ui/areaSearch';
import type { DrawnAreas } from '../src/app/drawnSearchAreas';

class Node extends FakeEl {
  value = '';
  validity = { badInput: false };
  files: unknown = null;
  override focus(): void { (document as unknown as { activeElement: unknown }).activeElement = this; }
  click(): void { if (!this.disabled) this.fire('click'); }
  override querySelector(sel: string): FakeEl | null { return sel === 'button' ? this.find((e) => e.tagName === 'button') ?? null : super.querySelector(sel); }
  override contains(n: FakeEl): boolean { return this.find((e) => e === n) !== undefined; }
  get isConnected(): boolean { return true; }
}

const fetched: Array<{ url: string; signal: AbortSignal; answer: (r: Response) => void; fail: (e: Error) => void }> = [];

beforeEach(() => {
  fetched.length = 0;
  const body = new Node('body');
  vi.stubGlobal('document', { createElement: (tag: string) => new Node(tag), body, activeElement: body });
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLAnchorElement', class {});
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => new Promise((answer, fail) => {
    const signal = init.signal!;
    signal.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')));
    fetched.push({ url: String(url), signal, answer: answer as (r: Response) => void, fail });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => { setTimeout(r, 0); }); };

const RING: Array<[number, number]> = [[-105.0312345, 39.0112345], [-104.9612345, 39.0212345], [-104.9912345, 39.0812345]];
const area = (name: string, dx = 0): SurveyArea => surveyArea(name, RING.map(([x, y]) => [x + dx, y] as const)) as SurveyArea;
const geojson = (ring: Array<[number, number]> = RING, name = 'North field'): File =>
  new File([JSON.stringify({ type: 'Feature', properties: { name }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } })], 'field.geojson');
const tile = (id: string, more: object = {}): object => ({
  type: 'Feature', id, collection: '3dep-lidar-copc', bbox: [-105.02, 39.02, -104.98, 39.03],
  properties: { title: `Tile ${id}`, datetime: '2020-05-10T00:00:00Z', created: '2023-02-01T00:00:00Z', 'proj:epsg': 26913 },
  geometry: { type: 'Polygon', coordinates: [[[-105.02, 39.02], [-104.98, 39.02], [-104.98, 39.03], [-105.02, 39.03], [-105.02, 39.02]]] },
  assets: { data: { href: `https://tiles.test/${id}.copc.laz` } }, ...more,
});
const page = (features: object[], next?: string): Response =>
  new Response(JSON.stringify({ type: 'FeatureCollection', features, links: next ? [{ rel: 'next', href: next }] : [] }), { status: 200 });

/** What the open scan offers. `edit()` makes every area out of date, and `frame()` is a drawn frame. */
function drawnFrom(areas: readonly SurveyArea[], refusals: string[] = []) {
  const looks = new Set<() => void>();
  let live = true;
  return {
    areas, refusals: refusals.map((refusal) => ({ code: 'geometry.invalid' as const, refusal })),
    current: () => live,
    watch: (look: () => void) => { looks.add(look); return () => { looks.delete(look); }; },
    edit: () => { live = false; },
    frame: () => { for (const look of [...looks]) look(); },
    watchers: () => looks.size,
  };
}

async function form(over: Partial<AreaSearchDeps> = {}) {
  const { createAreaSearch } = await import('../src/ui/areaSearch');
  const open = vi.fn<AreaSearchDeps['open']>();
  const release = vi.fn();
  const s = createAreaSearch({ open, release, explain: (raw) => `Plain: ${raw}`, drawnAreas: async () => drawnFrom([area('Pad')]), ...over });
  const root = s.element as unknown as Node;
  const button = (text: string): Node => root.find((e) => e.tagName === 'button' && e.ownText === text) as Node;
  const file = root.find((e) => e.attrs['aria-label']?.startsWith('Boundary file') ?? false) as Node;
  const [from, to] = root.findAll((e) => e.hasClass('olv-area-day')) as Node[];
  const [areaLine, dateLine, status] = root.findAll((e) => e.attrs.role === 'status' && e.hasClass('olv-area-line')) as Node[];
  const [sent, counts] = root.findAll((e) => e.hasClass('olv-area-facts')) as Node[];
  const facts = (dl: Node): Record<string, string> => Object.fromEntries(dl.children.flatMap((c, i) => (c.tagName === 'dt' ? [[c.ownText, dl.children[i + 1]!.ownText]] : [])));
  const found = root.find((e) => e.hasClass('olv-area-found')) as Node;
  const partial = root.find((e) => e.hasClass('olv-area-partial')) as Node;
  const rows = (): Node[] => root.findAll((e) => e.hasClass('olv-area-row')) as Node[];
  const choose = async (f: File): Promise<void> => { file.files = [f]; file.fire('change'); await settle(); };
  const setDay = (input: Node, value: string): void => { input.value = value; input.fire('input'); };
  return { s, root, open, release, button, file, from: from!, to: to!, areaLine: areaLine!, dateLine: dateLine!, status: status!, sent: () => facts(sent!), counts: () => facts(counts!), found, partial, rows, choose, setDay };
}
type Form = Awaited<ReturnType<typeof form>>;
const search = (f: Form): Node => f.button('Search');
async function searched(f: Form, features: object[]): Promise<void> {
  search(f).click();
  fetched.at(-1)!.answer(page(features));
  await settle();
}

describe('before Search', () => {
  test('lists the provider, the box and the dates, says what is shared, and asks for nothing', async () => {
    const f = await form();
    expect(search(f).disabled).toBe(true);
    expect(search(f).title).toBe('Choose an area first.');
    await f.choose(geojson());
    f.setDay(f.from, '2020-05-01');
    f.setDay(f.to, '2020-05-31');
    expect(f.areaLine.ownText).toBe('North field: 3 vertices, kept on this device.');
    expect(f.sent()).toEqual({
      Provider: 'Microsoft Planetary Computer (planetarycomputer.microsoft.com), collection 3dep-lidar-copc',
      'Bounding box': 'west -105.03124, south 39.01123, east -104.96123, north 39.08124 (degrees, WGS 84)',
      Dates: '2020-05-01T00:00:00Z/2020-06-01T00:00:00Z',
    });
    expect(f.root.textContent).toContain('The outline, the file, its name and your scan are not sent.');
    expect(f.root.textContent).toContain('Nothing is sent before Search.');
    expect(search(f).disabled).toBe(false);
    expect(fetched).toHaveLength(0);
  });

  test('the request holds the values listed and nothing of the outline', async () => {
    const f = await form();
    await f.choose(geojson());
    f.setDay(f.from, '2020-05-01');
    f.setDay(f.to, '2020-05-31');
    search(f).click();
    expect(fetched).toHaveLength(1);
    const q = new URL(fetched[0]!.url).searchParams;
    expect(q.get('bbox')).toBe('-105.03124,39.01123,-104.96123,39.08124');
    expect(q.get('datetime')).toBe(f.sent().Dates);
    for (const v of RING.flat()) expect(fetched[0]!.url).not.toContain(String(Math.abs(v)));
    expect(fetched[0]!.url).not.toContain('field');
    f.s.cancel();
  });

  test('a file that cannot be used is refused with its reason', async () => {
    const f = await form();
    await f.choose(new File(['{}'], 'empty.geojson'));
    expect(f.areaLine.ownText).toMatch(/^empty\.geojson was not used\. /);
    await f.choose(geojson([[-105, 39], [-104, 40], [-104, 39], [-105, 39.7]]));
    expect(f.areaLine.ownText).toMatch(/crosses or touches itself/);
    expect(search(f).disabled).toBe(true);
    expect(fetched).toHaveLength(0);
  });

  test('bad dates stop the search and say why', async () => {
    const f = await form();
    await f.choose(geojson());
    f.setDay(f.from, '2020-06-01');
    f.setDay(f.to, '2020-05-01');
    expect(f.dateLine.ownText).toBe('The last day, 2020-05-01, is before the first day, 2020-06-01.');
    expect(search(f).title).toBe(f.dateLine.ownText);
    f.to.value = '';
    f.to.validity.badInput = true;
    f.to.fire('blur');
    expect(f.dateLine.ownText).toBe('The last day is not complete, or is not a day of the calendar.');
    search(f).click();
    expect(fetched).toHaveLength(0);
    f.to.validity.badInput = false;
    f.setDay(f.to, '');
    expect(search(f).disabled).toBe(false);
  });

  test('a drawn area is offered, several in a list, none with the reason', async () => {
    let answer: DrawnAreas = drawnFrom([area('Pad'), area('Yard', 1)], ['Bow cannot be searched for: an outline crosses or touches itself.']);
    const f = await form({ drawnAreas: async () => answer });
    f.button('Use a drawn area').click();
    await settle();
    const which = f.root.find((e) => e.tagName === 'select') as Node;
    expect(which.hidden).toBe(false);
    expect(which.children.map((o) => o.ownText)).toEqual(['Pad', 'Yard']);
    expect(f.areaLine.ownText).toMatch(/^Yard: 3 vertices, .* Bow cannot be searched for/);
    which.value = '0';
    which.fire('change');
    expect(f.areaLine.ownText).toMatch(/^Pad: /);
    answer = drawnFrom([], ['This scan has no closed area.']);
    f.button('Use a drawn area').click();
    await settle();
    expect(which.hidden).toBe(true);
    expect(f.areaLine.ownText).toBe('This scan has no closed area.');
    expect(search(f).disabled).toBe(true);
    const failing = await form({ drawnAreas: async () => { throw new Error('chunk'); } });
    failing.button('Use a drawn area').click();
    await settle();
    expect(failing.areaLine.ownText).toMatch(/could not be read/);
  });

  test('a conversion that ends after a file was chosen is dropped', async () => {
    let give!: (a: DrawnAreas) => void;
    const f = await form({ drawnAreas: () => new Promise((r) => { give = r; }) });
    f.button('Use a drawn area').click();
    await f.choose(geojson());
    give(drawnFrom([area('Pad')]));
    await settle();
    expect(f.areaLine.ownText).toMatch(/^North field: /);
  });
});

describe('a drawn area whose drawing, scan or coordinate system changes', () => {
  const OUT_OF_DATE = 'Pad is out of date: the drawing, its scan or the scan\'s coordinate system changed. Press Use a drawn area to read it again.';
  async function drawnForm() {
    const from = drawnFrom([area('Pad')]);
    const f = await form({ drawnAreas: async () => from });
    f.button('Use a drawn area').click();
    await settle();
    expect(f.areaLine.ownText).toMatch(/^Pad: 3 vertices/);
    return { f, from };
  }

  test('is dropped at the next frame, with its box, its list and its search', async () => {
    const { f, from } = await drawnForm();
    await searched(f, [tile('A')]);
    from.frame();
    expect(f.rows()).toHaveLength(1);
    search(f).click();
    from.edit();
    from.frame();
    expect(f.areaLine.ownText).toBe(OUT_OF_DATE);
    expect(f.sent()['Bounding box']).toBe('Choose an area first.');
    expect(search(f).disabled).toBe(true);
    expect(f.rows()).toHaveLength(0);
    expect(fetched[1]!.signal.aborted).toBe(true);
    expect(document.activeElement).toBe(f.button('Use a drawn area'));
    expect(from.watchers()).toBe(0);
  });

  test('is not searched for when no frame was drawn in between', async () => {
    const { f, from } = await drawnForm();
    from.edit();
    search(f).click();
    expect(fetched).toHaveLength(0);
    expect(f.areaLine.ownText).toBe(OUT_OF_DATE);
  });

  test('an answer that arrives after the change is not listed', async () => {
    const { f, from } = await drawnForm();
    search(f).click();
    from.edit();
    fetched[0]!.answer(page([tile('A')]));
    await settle();
    expect(f.rows()).toHaveLength(0);
    expect(f.areaLine.ownText).toBe(OUT_OF_DATE);
  });

  test('cannot be chosen from the list of areas offered before', async () => {
    const from = drawnFrom([area('Pad'), area('Yard', 1)]);
    const f = await form({ drawnAreas: async () => from });
    f.button('Use a drawn area').click();
    await settle();
    const which = f.root.find((e) => e.tagName === 'select') as Node;
    from.edit();
    which.value = '0';
    which.fire('change');
    expect(f.areaLine.ownText).toBe(OUT_OF_DATE);
    expect(which.hidden).toBe(true);
    expect(search(f).disabled).toBe(true);
  });

  test('is not followed after a file takes its place, or after the form is disposed', async () => {
    const { f, from } = await drawnForm();
    expect(from.watchers()).toBe(1);
    await f.choose(geojson());
    expect(from.watchers()).toBe(0);
    from.edit();
    search(f).click();
    expect(fetched).toHaveLength(1);
    const other = await drawnForm();
    other.f.s.dispose();
    expect(other.from.watchers()).toBe(0);
  });
});

describe('results', () => {
  test('shows the counts, each tile with its relation and dates, and the credit', async () => {
    const f = await form();
    await f.choose(geojson());
    await searched(f, [tile('A'), tile('B', { geometry: null }), tile('C', { properties: { title: 'Tile C' } })]);
    expect(f.found.hidden).toBe(false);
    expect(f.partial.hidden).toBe(true);
    expect(f.counts()).toMatchObject({ 'Meet the area': '2', 'Touch its boundary only': '0', Unconfirmed: '1', 'Records not readable': '0', 'Listed without a clear survey date': '1' });
    expect(f.status.ownText).toBe('2 survey tiles meet the area. 1 tile is unconfirmed: only the bounding box meets the area.');
    expect(f.rows().map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Tile A Meets the area Surveyed 2020-05-10 \(UTC\) · Catalogue entry added 2023-02-01 · EPSG:26913/),
      expect.stringMatching(/Tile C Meets the area Survey date not stated/),
      expect.stringMatching(/Tile B Unconfirmed: it states no usable outline/),
    ]);
    expect(f.found.textContent).toContain('U.S. Geological Survey');
    expect(f.root.textContent).not.toMatch(/\d%/);
  });

  test('a partial answer with nothing in it does not say there is no survey', async () => {
    const f = await form();
    await f.choose(geojson());
    search(f).click();
    fetched[0]!.answer(page([], 'https://elsewhere.test/next'));
    await settle();
    expect(f.partial.hidden).toBe(false);
    expect(f.partial.ownText).toMatch(/^Partial results\. The search did not finish: the next-page link points to another server\..*does not show that an area has no survey\.$/);
    expect(f.status.ownText).toBe('Partial results. No survey tile that meets the area is in the records that were read.');
    expect(fetched).toHaveLength(1);
  });

  test('a finished empty answer speaks for the collection only', async () => {
    const f = await form();
    await f.choose(geojson());
    await searched(f, []);
    expect(f.status.ownText).toBe('No survey tile in this collection is known to meet the area.');
  });

  test('an empty answer to a range of days names the days', async () => {
    const f = await form();
    await f.choose(geojson());
    const said = async (from: string, to: string, features: object[] = []): Promise<string> => {
      f.setDay(f.from, from);
      f.setDay(f.to, to);
      await searched(f, features);
      return f.status.ownText;
    };
    const none = (days: string): string => `No tile surveyed ${days} (UTC) in this collection is known to meet the area. Other days were not searched.`;
    expect(await said('2024-01-01', '')).toBe(none('on or after 2024-01-01'));
    expect(await said('', '2019-12-31')).toBe(none('on or before 2019-12-31'));
    expect(await said('2020-05-01', '2020-05-31', [tile('A', { properties: { datetime: '2020-06-01T00:00:00Z' } })])).toBe(none('from 2020-05-01 to 2020-05-31'));
    expect(f.counts()['Returned, but outside the dates']).toBe('1');
    expect(await said('2024-01-01', '2024-01-01')).toBe(none('on 2024-01-01'));
    search(f).click();
    fetched.at(-1)!.answer(page([], 'https://elsewhere.test/next'));
    await settle();
    expect(f.status.ownText).toBe('Partial results. No tile surveyed on 2024-01-01 (UTC) that meets the area is in the records that were read. Other days were not searched.');
  });

  test('lists fifty and shows the rest on request, with the focus on the first new one', async () => {
    const f = await form();
    await f.choose(geojson());
    search(f).click();
    fetched[0]!.answer(page(Array.from({ length: 50 }, (_, i) => tile(`p${i}`)), 'https://planetarycomputer.microsoft.com/api/stac/v1/search?token=2'));
    await settle();
    expect(f.status.ownText).toBe('Searching: 1 page read, 50 records.');
    fetched[1]!.answer(page([tile('last')]));
    await settle();
    expect(f.rows()).toHaveLength(50);
    const more = f.button('Show 50 more');
    more.click();
    expect(f.rows()).toHaveLength(51);
    expect(more.hidden).toBe(true);
    expect((document.activeElement as unknown as Node).attrs['aria-label']).toBe('Open Tile last');
  });
});

describe('a search that is overtaken, cancelled or fails', () => {
  test('a change of area stops it, and its late pages are not shown', async () => {
    const f = await form();
    await f.choose(geojson());
    search(f).click();
    const first = fetched[0]!;
    await f.choose(geojson(RING.map(([x, y]) => [x + 1, y]), 'South field'));
    expect(first.signal.aborted).toBe(true);
    first.answer(page([tile('A')]));
    await settle();
    expect(f.rows()).toHaveLength(0);
    expect(f.found.hidden).toBe(true);
    await searched(f, []);
    expect(f.status.ownText).toMatch(/^No survey tile/);
  });

  test('a change of date drops the list', async () => {
    const f = await form();
    await f.choose(geojson());
    await searched(f, [tile('A')]);
    expect(f.rows()).toHaveLength(1);
    f.setDay(f.from, '2021-01-01');
    expect(f.rows()).toHaveLength(0);
    expect(f.found.hidden).toBe(true);
  });

  test('Cancel stops it, returns the focus and keeps the list from before', async () => {
    const f = await form();
    await f.choose(geojson());
    await searched(f, [tile('A')]);
    search(f).click();
    expect(document.activeElement).toBe(f.button('Cancel search'));
    f.button('Cancel search').click();
    expect(fetched[1]!.signal.aborted).toBe(true);
    expect(f.status.ownText).toBe('The search was cancelled. The list below is from the search before.');
    expect(document.activeElement).toBe(search(f));
    await settle();
    expect(f.rows()).toHaveLength(1);
    expect(f.status.ownText).toMatch(/^The search was cancelled/);
  });

  test('a failure offline is explained, keeps the list and can be tried again', async () => {
    const f = await form();
    await f.choose(geojson());
    await searched(f, [tile('A')]);
    search(f).click();
    fetched[1]!.fail(new TypeError('Failed to fetch'));
    await settle();
    expect(f.status.ownText).toBe('Plain: STAC request failed: Failed to fetch The list below is from the search before.');
    expect(f.rows()).toHaveLength(1);
    expect(search(f).disabled).toBe(false);
    await searched(f, [tile('A'), tile('B')]);
    expect(f.rows()).toHaveLength(2);
  });
});

describe('opening', () => {
  test('hands over only the tile whose Open is pressed, and keeps the list when it fails', async () => {
    const f = await form();
    await f.choose(geojson());
    await searched(f, [tile('A'), tile('B')]);
    expect(f.open).not.toHaveBeenCalled();
    const button = f.rows()[1]!.querySelector('button') as Node;
    button.click();
    expect(f.open).toHaveBeenCalledTimes(1);
    const [, item, title, line, mark] = f.open.mock.calls[0]!;
    expect(item.id).toBe('B');
    expect(title).toBe('Tile B');
    mark(true);
    expect(button.ownText).toBe('Opening…');
    line.textContent = 'The host did not answer.';
    mark(false, true);
    expect(button.ownText).toBe('Try again');
    expect(button.attrs['aria-label']).toBe('Try again Tile B');
    expect(line.textContent).toBe('The host did not answer.');
    expect(f.rows()).toHaveLength(2);
    button.click();
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(fetched).toHaveLength(1);
  });
});

describe('a dropped file', () => {
  const drop = (files: File[]) => ({ preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { files } });

  test('is read as the area and does not reach the page', async () => {
    const f = await form();
    const e = drop([geojson()]);
    f.root.fire('drop', e);
    await settle();
    expect(e.stopPropagation).toHaveBeenCalled();
    expect(f.areaLine.ownText).toMatch(/^North field/);
  });

  test('several at once are refused', async () => {
    const f = await form();
    f.root.fire('drop', drop([geojson(), geojson()]));
    expect(f.areaLine.ownText).toBe('2 files were dropped and one is read at a time. Drop one.');
  });
});
