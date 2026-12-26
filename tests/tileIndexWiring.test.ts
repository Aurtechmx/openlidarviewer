/**
 * The tile index controller: choosing files, relinking, checking headers and
 * opening one tile through the shell's open route and close guard. The dialog
 * is a stand-in that records what it is shown.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TileIndexDialogDeps, TileIndexView } from '../src/ui/tileIndexDialog';

const shown = vi.hoisted(() => ({ deps: null as unknown, open: 0, closed: 0 }));
vi.mock('../src/ui/tileIndexDialog', () => ({
  openTileIndexDialog: (deps: unknown) => {
    shown.deps = deps;
    shown.open++;
    let live = true;
    return {
      refresh: () => {},
      close: () => {
        if (!live) return;
        live = false;
        shown.closed++;
        (deps as TileIndexDialogDeps).onClose();
      },
    };
  },
}));
const files = vi.hoisted(() => ({ byCloud: new WeakMap<object, File>() }));
vi.mock('../src/io/sourceFiles', () => ({ cloudFileOf: (c: object) => files.byCloud.get(c) }));

import { createTileIndex, type TileIndexShell } from '../src/app/tileIndexWiring';

const fixture = (name: string, as = name.split('/').pop()!, lastModified = 1_700_000_000_000): File =>
  new File([new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))))], as, { lastModified });
const vpc = (hrefs: Record<string, string>, name = 'site.vpc', extra: Record<string, unknown> = {}): File => new File([JSON.stringify({
  type: 'FeatureCollection',
  features: Object.entries(hrefs).map(([id, href]) => ({ type: 'Feature', id, properties: extra, assets: { data: { href } } })),
})], name, { lastModified: 1 });
const inFolder = (file: File, path: string): File => Object.defineProperty(file, 'webkitRelativePath', { value: path });

/** One scan at most, as the shell holds it. */
function makeShell(o: { scan?: boolean; accept?: boolean } = {}) {
  const log: string[] = [];
  const scene = {
    cloud: o.scan ? {} as object : null, loading: false, accept: o.accept ?? true, fails: false,
    /** Runs while the close prompt is on screen. */
    prompt: (): void | Promise<void> => {},
  };
  const shell: TileIndexShell = {
    isLoading: () => scene.loading,
    hasScan: () => scene.cloud !== null,
    closeScan: async (still) => {
      log.push('ask');
      await scene.prompt();
      if (!scene.accept || !(await still())) return false;
      scene.cloud = null;
      return true;
    },
    handleFile: async (f) => {
      log.push(`open ${f.name}`);
      if (scene.fails) return;
      scene.cloud = {};
      files.byCloud.set(scene.cloud, f);
    },
    get viewer() {
      return { streamingCloud: null, clouds: () => (scene.cloud ? ['1'] : []), getCloud: () => scene.cloud } as unknown as TileIndexShell['viewer'];
    },
    toast: (m) => log.push(`toast ${m}`),
  };
  return { shell, log, scene };
}
const deps = () => shown.deps as TileIndexDialogDeps;
const view = (): TileIndexView => deps().view();
const states = (): Record<string, string> => Object.fromEntries(view().report?.rows.map((r) => [r.tile.id, r.status]) ?? []);
const settled = () => vi.waitFor(() => {
  expect(view().checking).toBeNull();
  expect(view().report?.pending ?? 0).toBe(0);
});

let network: ReturnType<typeof vi.fn>;
beforeEach(() => {
  shown.deps = null;
  shown.open = 0;
  shown.closed = 0;
  network = vi.fn(() => Promise.reject(new Error('no network')));
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('XMLHttpRequest', network);
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('choosing an index and its files', () => {
  it('opens empty, then links a flat selection', async () => {
    const { shell } = makeShell();
    const t = createTileIndex(shell);
    await t.open();
    expect(view().report).toBeNull();
    await deps().choose([vpc({ a: './a.las', b: 'b.las', deep: 't/a.las' }), fixture('tiny.las', 'a.las'), new File(['x'], 'notes.txt')], false);
    await settled();
    expect(states()).toEqual({ a: 'ready', b: 'missing', deep: 'missing' });
    expect(view().indexName).toBe('site.vpc');
    expect(view().status).toMatch(/1 other file was not used/);
  });

  it('adds files to the open index, and a later file replaces the one at its path', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 'a.las', b: 'b.las' }), fixture('tiny.las', 'a.las')]);
    await settled();
    await deps().choose([fixture('las-pdal/utm15.las', 'a.las'), fixture('tiny.las', 'b.las')], false);
    await settled();
    expect(states()).toEqual({ a: 'ready', b: 'ready' });
    expect(view().report!.rows[0]!.header!.count).toBe(1);
  });

  it('refuses files with no index, several indexes and a bad index, and keeps what was open', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([fixture('tiny.las', 'a.las')]);
    expect(view().report).toBeNull();
    expect(view().status).toMatch(/\.vpc/);
    await deps().choose([vpc({ a: 'a.las' }), fixture('tiny.las', 'a.las')], false);
    await settled();
    await deps().choose([vpc({ x: 'x.las' }, 'one.vpc'), vpc({ y: 'y.las' }, 'two.vpc')], false);
    expect(view().status).toMatch(/one \.vpc/i);
    await deps().choose([new File(['{"type":"FeatureCollection","features":[]}'], 'bad.vpc')], false);
    expect(view().status).toMatch(/lists no tiles/);
    await deps().choose([new File([new Uint8Array(8 * 1024 * 1024 + 5)], 'big.vpc')], false);
    expect(view().status).toMatch(/8 MiB/);
    expect([view().indexName, states()]).toEqual(['site.vpc', { a: 'ready' }]);
  });

  it('refuses more than 10,000 tile files', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 'a.las' }), ...Array.from({ length: 10_001 }, (_, i) => new File([], `f${i}.las`))]);
    expect(view().status).toMatch(/10,000/);
    expect(view().report).toBeNull();
  });

  it('roots a folder at the directory of its index', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open();
    await deps().choose([
      inFolder(vpc({ a: 't/a.las', up: 'b.las' }), 'survey/idx/site.vpc'),
      inFolder(fixture('tiny.las', 'a.las'), 'survey/idx/t/a.las'),
      inFolder(fixture('tiny.las', 'b.las'), 'survey/b.las'),
      // A folder beside the index, with a name as long as its own.
      inFolder(fixture('tiny.las', 'b.las'), 'survey/old/b.las'),
    ], true);
    await settled();
    expect(states()).toEqual({ a: 'ready', up: 'missing' });
  });

  it('resolves nested references of an open index from its folder, and refuses a folder without the index', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 't/a.las' })]);
    expect(states()).toEqual({ a: 'missing' });
    await deps().choose([inFolder(fixture('tiny.las', 'a.las'), 'survey/t/a.las')], true);
    expect(view().status).toMatch(/does not hold/);
    expect(states()).toEqual({ a: 'missing' });
    await deps().choose([inFolder(vpc({ a: 't/a.las' }), 'survey/site.vpc'), inFolder(fixture('tiny.las', 'a.las'), 'survey/t/a.las')], true);
    await settled();
    expect(states()).toEqual({ a: 'ready' });
  });

  it('shows the last index chosen when two are read at once', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open();
    const slow = vpc({ slow: 's.las' }, 'slow.vpc');
    let release = (): void => {};
    Object.defineProperty(slow, 'slice', { value: () => ({ arrayBuffer: () => new Promise<ArrayBuffer>((r) => { release = () => void vpc({ slow: 's.las' }).arrayBuffer().then(r); }) }) });
    const first = deps().choose([slow], false);
    await deps().choose([vpc({ quick: 'q.las' }, 'quick.vpc')], false);
    release();
    await first;
    expect(view().indexName).toBe('quick.vpc');
  });

  it('takes an index with other content although its name, size and time are the same', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 'a.las' }), fixture('tiny.las', 'a.las')]);
    await settled();
    await deps().choose([vpc({ b: 'b.las' }), fixture('tiny.las', 'b.las')], false);
    await settled();
    expect(states()).toEqual({ b: 'ready' });
  });

  it('keeps the index for the session and shows it again', async () => {
    const { shell } = makeShell();
    const t = createTileIndex(shell);
    await t.open([vpc({ a: 'a.las' }), fixture('tiny.las', 'a.las')]);
    await settled();
    deps().onClose();
    await t.open();
    expect(shown.open).toBe(2);
    expect(states()).toEqual({ a: 'ready' });
    expect(view().status).toBe('1 of 1 tiles ready.');
  });

  it('forgets a refusal from before the dialog closed', async () => {
    const { shell } = makeShell();
    const t = createTileIndex(shell);
    await t.open([fixture('tiny.las', 'a.las')]);
    expect(view().status).toMatch(/\.vpc/);
    deps().onClose();
    await t.open();
    expect(view().status).toBe('');
  });
});

describe('linking a file by hand', () => {
  it('links a missing tile, and not one whose reference is refused', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 't/a.las', bad: '../b.las' })]);
    deps().link('a', fixture('tiny.las', 'elsewhere.las'));
    deps().link('bad', fixture('tiny.las', 'b.las'));
    await settled();
    expect(states()).toEqual({ a: 'ready', bad: 'rejected' });
    expect(view().report!.rows[0]!.linkedBy).toBe('user');
    deps().link('a', new File(['x'], 'photo.jpg'));
    expect(view().status).toMatch(/LAS or LAZ/);
    expect(states()['a']).toBe('ready');
  });
});

describe('checking headers', () => {
  it('stops, and reads the rest on request', async () => {
    const { shell } = makeShell();
    const hrefs = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`t${i}`, `t${i}.las`]));
    await createTileIndex(shell).open([vpc(hrefs), ...Object.values(hrefs).map((n, i) => fixture('tiny.las', n, i + 1))]);
    expect(view().checking).toEqual({ done: 0, total: 6 });
    deps().stop();
    expect(view().checking).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(view().report!.pending).toBe(6);
    expect(view().status).toMatch(/6 .*not read/);
    deps().check();
    await settled();
    expect(view().report!.ready).toEqual({ tiles: 6, files: 6, points: 72 });
  });

  it('reads at most two headers at a time across links made during a check', async () => {
    const { shell } = makeShell();
    let running = 0;
    let most = 0;
    const slow = (name: string, lastModified: number): File => {
      const f = fixture('tiny.las', name, lastModified);
      const slice = f.slice.bind(f);
      return Object.defineProperty(f, 'slice', { value: (a: number, b: number) => ({ arrayBuffer: async () => {
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 15));
        running--;
        return slice(a, b).arrayBuffer();
      } }) });
    };
    const names = Array.from({ length: 8 }, (_, i) => `t${i}`);
    await createTileIndex(shell).open([vpc(Object.fromEntries([...names, 'x', 'y', 'z'].map((id) => [id, `${id}.las`]))), ...names.map((id, i) => slow(`${id}.las`, i + 1))]);
    for (const id of ['x', 'y', 'z']) {
      await new Promise((r) => setTimeout(r, 2));
      deps().link(id, slow('q.las', 50));
    }
    await settled();
    expect(view().report!.ready.tiles).toBe(11);
    expect(most).toBe(2);
  });

  it('stops when the dialog closes', async () => {
    const { shell } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 'a.las' }), fixture('tiny.las', 'a.las')]);
    deps().onClose();
    await new Promise((r) => setTimeout(r, 20));
    expect(view().report!.pending).toBe(1);
  });
});

describe('opening a tile', () => {
  const start = async (o: Parameters<typeof makeShell>[0] = {}) => {
    const s = makeShell(o);
    const tile = fixture('tiny.las', 'a.las');
    const other = fixture('las-pdal/utm15.las', 'b.las');
    const t = createTileIndex(s.shell);
    await t.open([vpc({ a: 'a.las', b: 'b.las', gone: 'c.las' }), tile, other]);
    await settled();
    return { ...s, t, tile, other };
  };

  it('opens one ready tile with nothing to close', async () => {
    const { log } = await start();
    await deps().openTile('a');
    expect(log).toEqual(['open a.las', expect.stringMatching(/^toast .*a/)]);
    expect(shown.closed).toBe(1);
    expect(view().openIds).toEqual(['a']);
  });

  it('asks through the close guard, then has one active source', async () => {
    const { log, t, scene } = await start({ scan: true });
    await deps().openTile('a');
    expect(log.slice(0, 2)).toEqual(['ask', 'open a.las']);
    await t.open();
    await deps().openTile('b');
    expect(log.filter((l) => !l.startsWith('toast'))).toEqual(['ask', 'open a.las', 'ask', 'open b.las']);
    expect(files.byCloud.get(scene.cloud!)?.name).toBe('b.las');
    expect(view().openIds).toEqual(['b']);
  });

  it('keeps the open scan and the dialog when the switch is declined', async () => {
    const { log, scene } = await start({ scan: true, accept: false });
    const before = scene.cloud;
    await deps().openTile('a');
    expect(log).toEqual(['ask']);
    expect(scene.cloud).toBe(before);
    expect(shown.closed).toBe(0);
    expect(view().status).toBe('a was not opened. The open scan was kept.');
  });

  it('gives the state of the index when the dialog is shown again after a tile opened', async () => {
    const { t } = await start();
    await deps().openTile('a');
    await t.open();
    expect(view().status).toBe('2 of 3 tiles ready. 1 not ready.');
  });

  it('marks every tile that names the open file', async () => {
    const { shell, log } = makeShell();
    await createTileIndex(shell).open([vpc({ a: 'a.las', twin: './a.las', copy: 'x/a.las', b: 'b.las' }), fixture('tiny.las', 'a.las'), fixture('las-pdal/utm15.las', 'b.las')]);
    // Another handle on the same file.
    deps().link('copy', fixture('tiny.las', 'a.las'));
    await settled();
    await deps().openTile('twin');
    expect(view().openIds).toEqual(['a', 'twin', 'copy']);
    await deps().openTile('a');
    await deps().openTile('copy');
    expect(log.filter((l) => l.startsWith('open'))).toEqual(['open a.las']);
  });

  /** The same bytes but the last, under the same name, size and time. */
  const altered = (file: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
    const b = file.slice();
    b[b.length - 1] = b[b.length - 1]! ^ 1;
    return b;
  };
  const TINY = new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/tiny.las', import.meta.url))));
  const tileAt = (path: string, bytes: Uint8Array<ArrayBuffer>): File => inFolder(new File([bytes], path.split('/').pop()!, { lastModified: 1_700_000_000_000 }), path);
  /** The survey folder as a picker gives it: new File objects each time. */
  const folder = (one = TINY, two = altered(TINY)): File[] => [inFolder(vpc({ a: 'a/tile.las', b: 'b/tile.las' }), 'survey/site.vpc'), tileAt('survey/a/tile.las', one), tileAt('survey/b/tile.las', two)];

  it('opens each of two tiles that share a name, size, time and header', async () => {
    const { shell, log, scene } = makeShell();
    const t = createTileIndex(shell);
    await t.open();
    const chosen = folder();
    await deps().choose(chosen, true);
    await settled();
    expect(view().report!.ready).toEqual({ tiles: 2, files: 2, points: 24 });
    await deps().openTile('a');
    expect(view().openIds).toEqual(['a']);
    await t.open();
    await deps().openTile('b');
    expect(log.filter((l) => l.startsWith('open'))).toHaveLength(2);
    expect(files.byCloud.get(scene.cloud!)).toBe(chosen[2]);
    expect(view().openIds).toEqual(['b']);
  });

  it('keeps the open mark on the opened tile when the folder is chosen again', async () => {
    const { shell } = makeShell();
    const t = createTileIndex(shell);
    await t.open();
    await deps().choose(folder(), true);
    await settled();
    await deps().openTile('b');
    await t.open();
    await deps().choose(folder(), true);
    await settled();
    expect(view().openIds).toEqual(['b']);
    expect(view().status).toBe('2 of 2 tiles ready.');
    // Byte for byte the opened file, at another path: that is another file.
    await deps().choose(folder(altered(TINY), altered(TINY)), true);
    await settled();
    expect(view().openIds).toEqual(['b']);
    // Another file is at the path of the opened one.
    await deps().choose(folder(altered(TINY), TINY), true);
    await settled();
    expect(view().openIds).toEqual([]);
    expect(view().status).toBe('2 of 2 tiles ready.');
  });

  it('reads two files once to compare them, also when two tiles name one of them', async () => {
    const { shell } = makeShell();
    const t = createTileIndex(shell);
    await t.open();
    const pick = (): File[] => [inFolder(vpc({ a: 'a/tile.las', again: './a/tile.las' }), 'survey/site.vpc'), tileAt('survey/a/tile.las', TINY)];
    const first = pick();
    await deps().choose(first, true);
    await settled();
    await deps().openTile('again');
    await t.open();
    const whole = vi.spyOn(first[1]!, 'slice');
    await deps().choose(pick(), true);
    await settled();
    expect(view().openIds).toEqual(['a', 'again']);
    expect(whole).toHaveBeenCalledTimes(1);
  });

  it('says that a tile may be the open scan when the opened file cannot be compared', async () => {
    const { shell } = makeShell();
    const t = createTileIndex(shell);
    await t.open();
    const first = folder();
    await deps().choose(first, true);
    await settled();
    await deps().openTile('b');
    Object.defineProperty(first[2]!, 'slice', { value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) });
    await t.open();
    await deps().choose(folder(), true);
    await settled();
    expect(view().openIds).toEqual([]);
    expect(view().status).toBe('2 of 2 tiles ready. b may be the open scan: the name, size, time, point count and bounds agree, and the whole content was not compared.');
  });

  it('says when the open scan could not be closed, and opens on a second request', async () => {
    const { log, scene, shell } = await start({ scan: true });
    const before = scene.cloud;
    const { closeScan } = shell;
    Object.assign(shell, { closeScan: () => Promise.reject(new Error('no chunk')) });
    await deps().openTile('a');
    expect(view().status).toBe('The open scan could not be closed, so a was not opened. Try again. If that fails too, save your session and reload the page.');
    expect([scene.cloud, log, view().busy, shown.closed]).toEqual([before, [], false, 0]);
    Object.assign(shell, { closeScan });
    await deps().openTile('a');
    expect(log.slice(0, 2)).toEqual(['ask', 'open a.las']);
  });

  it('reads the file again after the prompt, and keeps the scan when it changed meanwhile', async () => {
    const { log, scene, tile } = await start({ scan: true });
    const before = scene.cloud;
    const changed = await fixture('las-pdal/utm15.las').arrayBuffer();
    scene.prompt = () => { Object.defineProperty(tile, 'slice', { value: (a: number, b: number) => new Blob([changed]).slice(a, b) }); };
    await deps().openTile('a');
    expect(log).toEqual(['ask']);
    expect(scene.cloud).toBe(before);
    expect(shown.closed).toBe(0);
    expect(view().status).toBe('a changed after its header was read. The tile shows the new header; check it, then open it. The open scan was kept.');
    expect(view().report!.rows[0]!.header!.count).toBe(1);
  });

  it('keeps the scan when another file starts to load while the prompt is open', async () => {
    const { log, scene } = await start({ scan: true });
    scene.prompt = () => { scene.loading = true; };
    await deps().openTile('a');
    expect(log).toEqual(['ask']);
    expect(scene.cloud).not.toBeNull();
    expect(view().status).toMatch(/^Another file is loading\..* The open scan was kept\.$/);
  });

  it('refuses a tile that is not ready, and any tile while a file loads', async () => {
    const { log, scene } = await start({ scan: true });
    await deps().openTile('gone');
    scene.loading = true;
    await deps().openTile('a');
    expect(log).toEqual([]);
    expect(view().status).toMatch(/loading/);
  });

  it('reads the header again and refuses a file that changed', async () => {
    const { log, tile } = await start({ scan: true });
    const changed = await fixture('las-pdal/utm15.las').arrayBuffer();
    Object.defineProperty(tile, 'slice', { value: (a: number, b: number) => new Blob([changed]).slice(a, b) });
    await deps().openTile('a');
    expect(log).toEqual([]);
    expect(view().status).toMatch(/changed/);
    expect(view().report!.rows[0]!.header!.count).toBe(1);
    // The new header is on show, so a second request opens the file.
    await deps().openTile('a');
    expect(log.slice(0, 2)).toEqual(['ask', 'open a.las']);
  });

  it('refuses a file that stopped being readable', async () => {
    const { log, tile } = await start({ scan: true });
    Object.defineProperty(tile, 'slice', { value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) });
    await deps().openTile('a');
    expect(log).toEqual([]);
    expect(states()['a']).toBe('unreadable');
    expect(view().status).toBe('a was not opened. The file could not be read. It may have moved or changed; choose it again. The open scan was kept.');
  });

  it('drops the request when the dialog closes during the second reading', async () => {
    const { log, t } = await start({ scan: true });
    const going = deps().openTile('a');
    deps().onClose();
    await going;
    expect(log).toEqual([]);
    await t.open();
    expect(view().status).toBe('2 of 3 tiles ready. 1 not ready.');
  });

  it('gives the state of the index in a dialog shown again while a tile loads or a dropped request ends', async () => {
    const { shell, t, other } = await start();
    let loaded = (): void => {};
    const { handleFile } = shell;
    Object.assign(shell, { handleFile: (f: File) => new Promise<void>((r) => { loaded = () => { void handleFile(f); r(); }; }) });
    const loading = deps().openTile('a');
    await vi.waitFor(() => expect(shown.closed).toBe(1));
    await t.open();
    expect([view().status, view().busy]).toEqual(['Opening a.', true]);
    await deps().openTile('b');
    loaded();
    await loading;
    expect([view().status, view().busy, view().openIds]).toEqual(['2 of 3 tiles ready. 1 not ready.', false, ['a']]);

    // The request is dropped, and its reading still finds the file changed.
    Object.defineProperty(other, 'slice', { value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) });
    const dropped = deps().openTile('b');
    deps().onClose();
    await t.open();
    await dropped;
    expect([view().status, view().busy, view().openIds]).toEqual(['1 of 3 tiles ready. 2 not ready.', false, ['a']]);
  });

  it('starts one opening for two requests, and takes no other index meanwhile', async () => {
    const { log } = await start();
    const both = [deps().openTile('a'), deps().openTile('b')];
    await deps().choose([vpc({ z: 'z.las' }, 'other.vpc')], false);
    expect(view().indexName).toBe('site.vpc');
    await Promise.all(both);
    expect(log.filter((l) => l.startsWith('open'))).toEqual(['open a.las']);
  });

  it('does not claim a tile is open when the open route did not open it', async () => {
    const { log, scene } = await start();
    scene.fails = true;
    await deps().openTile('a');
    expect(log).toEqual(['open a.las']);
    expect(view().openIds).toEqual([]);
  });
});
