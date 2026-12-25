/**
 * tileIndexDialogRows.test.ts: the table of the tile index dialog after another
 * index is chosen while it is open.
 */
import { expect, it, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { TileHeader, TileReport, TileRow } from '../src/io/vpcTiles';
import type { TileIndexView } from '../src/ui/tileIndexDialog';

installLiveFakeDom();
const dialog: { body: FakeEl | null } = vi.hoisted(() => ({ body: null }));
vi.mock('../src/ui/Modal', () => ({
  openModal: (o: { body: FakeEl }) => { dialog.body = o.body; return { element: new FakeEl('div'), close: () => {} }; },
}));

const header: TileHeader = { count: 1200, min: [0, 0, 0], max: [10, 10, 1], scale: [0.01, 0.01, 0.001], compressed: true, versionMinor: 4, pointFormat: 6, crs: null, size: 1, lastModified: 1 };
const row = (id: string, ready: boolean): TileRow<File> => ({
  tile: { id, title: null, asset: { kind: 'path', path: `${id}.laz` }, declared: { count: null, bounds: null, epsg: null, wkt: null, footprint: null, notes: [] } },
  status: ready ? 'ready' : 'missing', file: null, linkedBy: null, header: ready ? header : null, frame: ready ? 0 : null, notes: [], sameFileAs: null,
});
const view = (indexName: string, ready: boolean): TileIndexView => {
  const report: TileReport<File> = { rows: [row('t1', ready), row('t2', ready)], frames: [], ready: ready ? { tiles: 2, files: 2, points: 2400 } : { tiles: 0, files: 0, points: 0 }, unresolved: ready ? 0 : 2, pending: 0 };
  return { indexName, report, status: '', checking: null, openIds: [], busy: false };
};
const all = (e: FakeEl, tag: string): FakeEl[] => e.children.flatMap((c) => [...(c.tagName.toLowerCase() === tag ? [c] : []), ...all(c, tag)]);
const textOf = (e: FakeEl): string => (e.children.length > 0 ? e.children.map(textOf).join('|') : e.textContent ?? '');

it('shows the rows of the index chosen last when both list the same tile names', async () => {
  (FakeEl.prototype as unknown as { value: string }).value = '';
  (document as unknown as { createElementNS: (ns: string, tag: string) => FakeEl }).createElementNS = (_ns, tag) => new FakeEl(tag);
  const { openTileIndexDialog } = await import('../src/ui/tileIndexDialog');
  let shown = view('a.vpc', false);
  const nothing = async (): Promise<void> => {};
  const handle = openTileIndexDialog({ view: () => shown, choose: nothing, link: () => {}, openTile: nothing, check: () => {}, checkAgain: () => {}, stop: () => {}, onClose: () => {} });
  const table = (): string[] => all(all(dialog.body!, 'tbody')[0]!, 'tr').map(textOf);
  handle.refresh();
  expect(table()).toEqual(['t1|File missing|', 't2|File missing|']);
  shown = view('b.vpc', true);
  handle.refresh();
  expect(table()).toEqual(['t1|Ready|1,200', 't2|Ready|1,200']);
  shown = view('a.vpc', false);
  handle.refresh();
  expect(table()).toEqual(['t1|File missing|', 't2|File missing|']);
});
