/**
 * tileIndexWiring.ts: one local tile index, held for the session.
 *
 * Loaded lazily, on the first index. It reads the manifest, matches it to the
 * files the user chose and reads their headers. A tile is opened through the
 * shell's own file route after its close guard, so one tile is the open scan
 * and its receipts, edits and exports cover that tile only. Nothing is
 * fetched, and no folder is listed beyond the files the picker returned.
 */
import type { Viewer } from '../render/Viewer';
import { cloudFileOf } from '../io/sourceFiles';
import { isTileIndexFile } from '../io/sessionFile';
import { VPC_MAX_BYTES, VPC_MAX_FILES, VpcError, parseVpc, resolveVpcAssets, selectionByPath, type VpcIndex, type VpcLink } from '../io/vpc';
import { HeaderSlots, checkTileFiles, fileFacts, readTileHeader, sameContent, sameTile, tileReport, type TileCheck, type TileReport, type TileRow } from '../io/vpcTiles';
import { displayEntryName } from '../export/safeText';
import { openTileIndexDialog, type TileIndexDialogHandle, type TileIndexView } from '../ui/tileIndexDialog';

export interface TileIndexShell {
  readonly isLoading: () => boolean;
  readonly hasScan: () => boolean;
  /** Ask through the close guard; false keeps the open scan. `still` runs right before the scan closes, and false from it keeps the scan too. */
  readonly closeScan: (still: () => Promise<boolean>) => Promise<boolean>;
  readonly handleFile: (file: File) => Promise<unknown>;
  /** Read only while a scan is open. */
  readonly viewer: Pick<Viewer, 'streamingCloud' | 'clouds' | 'getCloud'>;
  readonly toast: (message: string) => void;
}

export interface TileIndexController {
  /** Show the dialog, and take `files` when given. `folders` counts dropped folders, which cannot be read. */
  readonly open: (files?: readonly File[], folders?: number) => Promise<void>;
}

interface Held {
  readonly manifest: File;
  readonly index: VpcIndex;
  readonly files: Map<string, File[]>;
  readonly links: Map<string, File>;
  readonly checks: Map<File, TileCheck>;
}

/** The file of the last tile opened, kept because the same folder chosen again gives other File objects. */
interface OpenedTile {
  readonly file: File;
  /** Its path below the index, or null for a file linked by hand. */
  readonly path: string | null;
  readonly facts: string;
}

/** How often the dialog is drawn again while headers arrive. */
const REFRESH_MS = 300;

const n = (v: number): string => v.toLocaleString('en-US');
const files = (v: number): string => `${n(v)} ${v === 1 ? 'file' : 'files'}`;
const isTileFile = (name: string): boolean => /\.(?:las|laz)$/i.test(name);
/** Two files can agree in these, so a match is followed by a comparison of the content. */
const alike = (a: File, b: File): boolean => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

export function createTileIndex(shell: TileIndexShell): TileIndexController {
  let held: Held | null = null;
  let resolved = new Map<string, VpcLink<File>>();
  let report: TileReport<File> | null = null;
  let status = '';
  let dialog: TileIndexDialogHandle | null = null;
  let checking: { done: number; total: number; stop: AbortController } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by every choice of files, so an index read later than a newer choice is dropped. */
  let choice = 0;
  /** Bumped to drop an opening that has not reached the close guard. */
  let opening = 0;
  let busy = false;
  let opened: OpenedTile | null = null;
  const slots = new HeaderSlots();
  /** Whether two files hold the same bytes; null when that could not be decided. */
  let compared = new WeakMap<File, WeakMap<File, boolean | null>>();
  const answer = (a: File, b: File): boolean | null | undefined => compared.get(a)?.get(b);
  const keepAnswer = (a: File, b: File, same: boolean | null): void => {
    for (const [x, y] of [[a, b], [b, a]] as const) compared.set(x, (compared.get(x) ?? new WeakMap<File, boolean | null>()).set(y, same));
  };

  /** Draw the report. The pairs of files it needs compared are given back. */
  const redraw = (): [File, File][] => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const ask: [File, File][] = [];
    const same = (a: File, b: File): boolean | null => {
      const known = answer(a, b);
      if (known === undefined) ask.push([a, b]);
      return known ?? null;
    };
    report = held ? tileReport(held.index, resolved, held.checks, same) : null;
    for (const r of likeOpened()) same(opened!.file, r.file!);
    dialog?.refresh();
    return ask;
  };
  const say = (text: string): void => {
    status = text;
    redraw();
  };
  /** The files of the open scan. */
  const openFiles = (): Set<File | undefined> => {
    if (!shell.hasScan()) return new Set();
    const v = shell.viewer;
    return new Set([v.streamingCloud, ...v.clouds().map((id) => v.getCloud(id))].map((c) => (c ? cloudFileOf(c) : undefined)));
  };
  /** The tiles whose file can be the opened one, chosen again: at its path or linked by hand, with its facts. */
  const likeOpened = (): readonly TileRow<File>[] => {
    const o = opened;
    if (!o || !report || !openFiles().has(o.file)) return [];
    return report.rows.filter((r) => r.file && r.header && r.file !== o.file && fileFacts(r.file, r.header) === o.facts
      && (o.path === null || r.linkedBy === 'user' || (r.tile.asset.kind === 'path' && r.tile.asset.path === o.path)));
  };
  /** Every tile that names an open file, also through another File object for it. */
  const openIds = (): string[] => {
    const open = openFiles();
    const first = (r: TileRow<File>): string => r.sameFileAs ?? r.tile.id;
    const found = new Set([
      ...(report?.rows ?? []).filter((r) => r.file && open.has(r.file)),
      ...likeOpened().filter((r) => answer(opened!.file, r.file!) === true),
    ].map(first));
    return found.size === 0 ? [] : report!.rows.filter((r) => found.has(first(r))).map((r) => r.tile.id);
  };

  /** The files of the linked tiles, each once. */
  const linkedFiles = (): Set<File> => new Set([...resolved.values()].flatMap((l) => (l.state === 'linked' ? [l.file] : [])));

  const stopChecks = (): void => {
    checking?.stop.abort();
    checking = null;
  };
  const summary = (): string => {
    const r = report!;
    const parts = [`${n(r.ready.tiles)} of ${n(r.rows.length)} tiles ready.`];
    if (r.unresolved > 0) parts.push(`${n(r.unresolved)} not ready.`);
    if (r.pending > 0) parts.push(`${n(r.pending)} ${r.pending === 1 ? 'header' : 'headers'} not read.`);
    if (openIds().length === 0) {
      const maybe = likeOpened().find((t) => answer(opened!.file, t.file!) !== false);
      if (maybe) parts.push(`${displayEntryName(maybe.tile.id)} may be the open scan: the name, size, time, point count and bounds agree, and the whole content was not compared.`);
    }
    return parts.join(' ');
  };

  /** Match the index again, then read the headers that are not read yet. `lead` comes before the summary. */
  const check = (lead = ''): void => {
    stopChecks();
    if (!held) return;
    const h = held;
    resolved = resolveVpcAssets(h.index, h.files, h.links);
    const wanted = linkedFiles();
    for (const f of h.checks.keys()) if (!wanted.has(f)) h.checks.delete(f);
    const todo = [...wanted].filter((f) => !h.checks.has(f));
    const finish = (): void => say([lead, summary()].filter(Boolean).join(' '));
    let ask = redraw();
    if (todo.length === 0 && ask.length === 0) {
      finish();
      return;
    }
    const run = { done: 0, total: todo.length, stop: new AbortController() };
    checking = run;
    /** Compare the files the report asks about, until it asks about none. */
    const compare = async (): Promise<void> => {
      for (ask = redraw(); ask.length > 0; ask = redraw()) {
        say([lead, 'Comparing files with the same name, size, time, point count and bounds.'].filter(Boolean).join(' '));
        for (const [a, b] of ask) {
          // Two tiles that name one file ask about the same pair.
          if (answer(a, b) !== undefined) continue;
          const same = await sameContent(a, b, run.stop.signal);
          if (checking !== run) return;
          keepAnswer(a, b, same);
        }
      }
    };
    if (todo.length > 0) say([lead, `Reading ${n(todo.length)} ${todo.length === 1 ? 'header' : 'headers'}.`].filter(Boolean).join(' '));
    void checkTileFiles(todo, {
      slots,
      signal: run.stop.signal,
      onChecked: (f, c) => {
        run.done++;
        h.checks.set(f, c);
        timer ??= setTimeout(redraw, REFRESH_MS);
      },
    }).then(() => (checking === run ? compare() : undefined)).then(() => {
      if (checking !== run) return;
      checking = null;
      finish();
    });
  };

  const refuse = (text: string): void => say(held ? `${text} The index shown is unchanged.` : text);

  const choose = async (chosen: readonly File[], folder: boolean, note = ''): Promise<void> => {
    if (chosen.length === 0) return;
    if (busy) {
      refuse('A tile is being opened. Choose files after it opens.');
      return;
    }
    const mine = ++choice;
    let manifests = chosen.filter((f) => isTileIndexFile(f.name));
    const again: File[] = [];
    for (const f of held ? manifests.filter((m) => alike(m, held!.manifest)) : []) {
      const same = await sameContent(f, held!.manifest);
      if (mine !== choice) return;
      if (same) again.push(f);
    }
    if (again.length > 0) manifests = again;
    if (manifests.length > 1) {
      refuse(folder ? 'The folder holds more than one .vpc file. Choose the .vpc file first, then its folder.' : 'Choose one .vpc file at a time.');
      return;
    }
    const manifest = manifests[0];
    if (!manifest && (folder || !held)) {
      refuse(folder
        ? 'The folder does not hold the .vpc file, so its relative paths cannot be followed. Choose the folder that holds the index.'
        : 'Choose the .vpc file, with or without its tiles.');
      return;
    }

    // Paths are taken from the folder that holds the index; a flat choice has names only.
    const from = folder && manifest ? manifest.webkitRelativePath.slice(0, manifest.webkitRelativePath.lastIndexOf('/') + 1) : '';
    const tiles: { path: string; file: File }[] = [];
    let unused = 0;
    for (const file of chosen) {
      if (isTileIndexFile(file.name)) continue;
      const path = folder ? file.webkitRelativePath : file.name;
      if (isTileFile(file.name) && path.startsWith(from)) tiles.push({ path: path.slice(from.length), file });
      else unused++;
    }
    const added = selectionByPath(tiles);

    const keep = held && (!manifest || again.length > 0) ? held : null;
    let index: VpcIndex;
    if (keep) index = keep.index;
    else {
      const name = displayEntryName(manifest!.name);
      let bytes: ArrayBuffer;
      try {
        // One byte past the limit is enough for the parser to refuse a larger file.
        bytes = await manifest!.slice(0, VPC_MAX_BYTES + 1).arrayBuffer();
      } catch {
        if (mine === choice) refuse(`${name} could not be read. Choose it again.`);
        return;
      }
      if (mine !== choice) return;
      try {
        index = parseVpc(new Uint8Array(bytes));
      } catch (e) {
        refuse(e instanceof VpcError ? `${name}: ${e.message} ${e.action}` : `${name} could not be read as an index.`);
        return;
      }
    }
    const merged = new Map(keep?.files);
    for (const [path, list] of added) merged.set(path, list);
    let total = keep?.links.size ?? 0;
    for (const list of merged.values()) total += list.length;
    if (total > VPC_MAX_FILES) {
      refuse(`${files(total)} were chosen. An index takes at most 10,000 LAS or LAZ files; choose only the tiles it lists.`);
      return;
    }
    if (!keep) stopChecks();
    held = keep ? { ...keep, files: merged } : { manifest: manifest!, index, files: merged, links: new Map(), checks: new Map() };
    const others = unused === 1 ? '1 other file was' : `${n(unused)} other files were`;
    if (unused > 0) note = `${others} not used. ${note}`.trim();
    check(note);
  };

  const link = (id: string, file: File): void => {
    const now = resolved.get(id);
    if (!held || busy || !now || now.state === 'rejected') return;
    if (!isTileFile(file.name)) {
      say(`${displayEntryName(file.name)} is not linked. Choose a LAS or LAZ file.`);
      return;
    }
    held.links.set(id, file);
    check();
  };

  const openTile = async (id: string): Promise<void> => {
    const row = report?.rows.find((r) => r.tile.id === id);
    if (!held || busy || row?.status !== 'ready' || !row.file || openIds().includes(id)) return;
    const { file } = row;
    const { checks } = held;
    const known = checks.get(file);
    const path = row.linkedBy === 'path' && row.tile.asset.kind === 'path' ? row.tile.asset.path : null;
    const facts = fileFacts(file, row.header!);
    const name = displayEntryName(id);
    const mine = ++opening;
    /** Why the tile cannot open at this moment, or ''. A file that changed gets its new header, or the reason it has none. */
    const obstacle = async (): Promise<string> => {
      if (shell.isLoading()) return 'Another file is loading. Open the tile when it has finished, or cancel it.';
      const fresh = await slots.run(() => readTileHeader(file));
      if (sameTile(known, fresh)) return '';
      checks.set(file, fresh);
      return fresh.ok
        ? `${name} changed after its header was read. The tile shows the new header; check it, then open it.`
        : `${name} was not opened. ${fresh.detail}`;
    };
    /** A dialog that is shown again gives the state of the index, so nothing is said to a closed one. */
    const stop = (why: string): void => {
      if (mine === opening) say(shell.hasScan() ? `${why} The open scan was kept.` : why);
    };
    busy = true;
    try {
      say(`Reading the header of ${name} again.`);
      let why = await obstacle();
      if (mine !== opening) return;
      if (why) {
        stop(why);
        return;
      }
      if (shell.hasScan()) {
        const still = async (): Promise<boolean> => {
          why = await obstacle();
          return why === '' && mine === opening;
        };
        let closed: boolean;
        try {
          closed = await shell.closeScan(still);
        } catch {
          if (mine === opening) say(`The open scan could not be closed, so ${name} was not opened. Try again. If that fails too, save your session and reload the page.`);
          return;
        }
        if (!closed) {
          stop(why || `${name} was not opened.`);
          return;
        }
      }
      status = `Opening ${name}.`;
      dialog?.close();
      await shell.handleFile(file);
      if (openFiles().has(file)) opened = { file, path, facts };
      if (openFiles().has(file)) shell.toast(`Tile ${name} is open. Measurements, reports and exports cover this tile only.`);
    } finally {
      busy = false;
      redraw();
      // The dialog closed on the way and can be on screen again.
      if (mine !== opening && !checking) say(summary());
    }
  };

  const view = (): TileIndexView => ({
    indexName: held ? held.manifest.name : null,
    report,
    status,
    checking: checking ? { done: checking.done, total: checking.total } : null,
    openIds: openIds(),
    busy,
  });

  return {
    open: async (chosen = [], folders = 0) => {
      if (!dialog) {
        redraw();
        // What was said before the dialog closed can be out of date.
        if (!busy) status = report ? summary() : '';
        dialog = openTileIndexDialog({
          view,
          choose,
          link,
          openTile,
          check: () => check(),
          checkAgain: () => {
            held?.checks.clear();
            compared = new WeakMap();
            check();
          },
          stop: () => {
            stopChecks();
            redraw();
            if (report) say(`Stopped. ${summary()}`);
          },
          onClose: () => {
            // A running opening past its guard goes on; before it, it is dropped.
            opening++;
            choice++;
            dialog = null;
            if (checking) {
              stopChecks();
              redraw();
            }
          },
        });
      }
      redraw();
      const dropped = folders === 1 ? 'A dropped folder was' : `${n(folders)} dropped folders were`;
      await choose(chosen, false, folders > 0 ? `${dropped} not read. Use Choose folder for tiles in folders.` : '');
    },
  };
}

let session: TileIndexController | null = null;

/** The session's tile index, made on first use. */
export function tileIndex(shell: TileIndexShell): TileIndexController {
  session ??= createTileIndex(shell);
  return session;
}
