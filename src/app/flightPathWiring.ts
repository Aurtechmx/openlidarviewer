/**
 * flightPathWiring.ts: one flight path drawn over the active scan.
 *
 * Loaded lazily, so a session that never opens a flight path pays nothing.
 * It registers with `lazyChunks.ts` so the terrain runner's scan-close and
 * CRS-change teardown places the path again, or hides it with the reason.
 */
import { splitNumberNote } from '../validation/checkpointCsv';
import type { Viewer } from '../render/Viewer';
import type { CrsService } from '../geo/CrsService';
import { registerFlightPathReplacer } from '../lazyChunks';
import { readFlightPath, type FlightPath } from '../io/flightPathCsv';
import type { SessionFlightPath } from '../io/session';
import { placeFlightPath } from './flightPathPlacement';
import { activeScanFrame } from './activeScanFrame';
import { FlightPathOverlay } from '../render/FlightPathOverlay';
import { openFlightPathDialog } from '../ui/flightPathDialog';
import { flightPathChanged, flightPathHeldBack, ownFlightPath } from './packagePictureHold';

export interface FlightPathShell {
  readonly viewer: Viewer;
  readonly activeScanId: () => string | null;
  readonly crsService: CrsService;
  readonly toast: (message: string) => void;
}

/** Marks a path placed over the streamed scan, which has no layer id. */
const STREAMED = 'streamed-scan';

interface Held {
  readonly name: string;
  readonly path: FlightPath;
  readonly overlay: FlightPathOverlay;
  /** The loaded scan it was placed over, {@link STREAMED} for a streamed one; null while no scan is open. */
  over: string | null;
  status: string;
}

let held: Held | null = null;
function setHeld(next: Held | null): void {
  if (held !== next) flightPathChanged();
  held = next;
}
// A pending CSV must never replace a newer path, a restored session, or a removal.
let readVersion = 0;
let shellRef: FlightPathShell | null = null;

const count = (n: number): string => n.toLocaleString('en-US');

/** Place the held path against the active scan and return its status line. */
function place(shell: FlightPathShell, h: Held): string {
  h.over ??= shell.activeScanId() ?? (shell.viewer.streamingCloud ? STREAMED : null);
  const at = activeScanFrame(shell);
  const p = placeFlightPath(h.path, at?.frame ?? null, at?.worldBounds ?? null);
  if (!p.ok) {
    h.overlay.hide();
    h.status = `${h.name}: not drawn. ${p.reason}`;
    return h.status;
  }
  if (flightPathHeldBack()) h.overlay.hide();
  else h.overlay.show(p.verts);
  const runs = h.path.runs.length;
  const parts = [`${h.name}: ${count(h.path.points)} positions in ${count(runs)} ${runs === 1 ? 'part' : 'parts'}, drawn in file order.`];
  if (h.path.skipped > 0) {
    parts.push(`${count(h.path.skipped)} ${h.path.skipped === 1 ? 'row was' : 'rows were'} skipped (line ${h.path.skippedLines.join(', ')}${h.path.skipped > h.path.skippedLines.length ? ', …' : ''}), with an X, Y or Z that cannot be read or more fields than the header names. The path breaks there.`);
  }
  if (h.path.check) parts.push(splitNumberNote(h.path.check));
  if (p.apart) parts.push('The path lies outside the scan’s extent; check that it uses the scan’s coordinate system.');
  h.status = parts.join(' ');
  return h.status;
}

ownFlightPath(() => { if (held && shellRef) place(shellRef, held); });

/** Take the held path off the view. A CSV that is being read still opens. */
function dropHeld(): void {
  held?.overlay.dispose();
  setHeld(null);
}

/** Take the held path off the view, and leave out a CSV that is being read. */
export function removeFlightPath(): void {
  readVersion++;
  dropHeld();
}

/**
 * One of several open scans was removed, or the streamed scan beside loaded
 * ones was closed. A path placed over that scan stays when it meets the scan
 * that is active now, such as the next tile or the same file opened again.
 * Otherwise it goes, so the next save does not carry it. When a stream closes
 * with no scan left, the scene closes or the same file is attached again, and
 * the path is left to that step.
 */
export function flightPathScanRemoved(): void {
  if (!held || !shellRef || held.over === null) return;
  const { viewer } = shellRef;
  if (held.over === STREAMED ? viewer.streamingCloud : viewer.getCloud(held.over)) return;
  const at = activeScanFrame(shellRef);
  if (!at && held.over === STREAMED) return;
  const p = placeFlightPath(held.path, at?.frame ?? null, at?.worldBounds ?? null);
  if (p.ok && !p.apart) {
    held.over = null;
    place(shellRef, held);
    return;
  }
  shellRef.toast(`${held.name}: the flight path was removed with the scan it was opened over.`);
  dropHeld();
}

/** The world bounds of `runs`, recomputed rather than carried, since a session need not store them. */
function boundsOfRuns(runs: readonly Float64Array[]): FlightPath['bounds'] {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const run of runs) {
    for (let i = 0; i < run.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        b[k] = Math.min(b[k]!, run[i + k]!);
        b[k + 3] = Math.max(b[k + 3]!, run[i + k]!);
      }
    }
  }
  return b as unknown as FlightPath['bounds'];
}

/** The name of the held path. */
export const shownFlightPathName = (): string | undefined => held?.name;

/** The held path, in the shape a session keeps. Null with none held. It is removed with the scene it was opened over. */
export function flightPathForSession(): SessionFlightPath | null {
  if (!held) return null;
  return {
    name: held.name,
    runs: held.path.runs.map((r) => Array.from(r)),
    skipped: held.path.skipped,
    skippedLines: [...held.path.skippedLines],
    ...(held.path.check ? { check: held.path.check } : {}),
  };
}

/** Rebuild the parsed path a session recorded, with no CSV file to re-read. */
function flightPathFromSession(data: SessionFlightPath): FlightPath {
  const runs = data.runs.map((r) => Float64Array.from(r));
  const points = runs.reduce((n, r) => n + r.length / 3, 0);
  return { runs, points, skipped: data.skipped, skippedLines: data.skippedLines, ...(data.check ? { check: data.check } : {}), bounds: boundsOfRuns(runs) };
}

/** Draw the flight path a session saved, over whichever scan `shell` names. Returns its status line, which the restore notice carries. */
export function restoreFlightPathFromSession(shell: FlightPathShell, data: SessionFlightPath): string {
  if (!shellRef) {
    registerFlightPathReplacer(() => { if (held && shellRef) place(shellRef, held); });
  }
  shellRef = shell;
  removeFlightPath();
  const h: Held = { name: data.name, path: flightPathFromSession(data), overlay: new FlightPathOverlay(shell.viewer.derivedLayerHost()), over: null, status: '' };
  setHeld(h);
  return place(shell, h);
}

async function openFile(shell: FlightPathShell, file: File, signal?: AbortSignal): Promise<string> {
  const version = ++readVersion;
  const id = shell.activeScanId();
  const target = () => (id ? shell.viewer.getCloud(id) : null) ?? shell.viewer.streamingCloud;
  const initial = target();
  /** The status when this file must not be opened, else null. */
  const stopped = (): string | null => {
    const status = held?.status ?? 'No flight path shown.';
    if (signal?.aborted) return status;
    if (shell.activeScanId() !== id || target() !== initial) return 'The active scan changed. Choose the CSV again for the current scan.';
    return version === readVersion ? null : status;
  };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return stopped() ?? `${file.name}: the file could not be read.`;
  }
  const stop = stopped();
  if (stop !== null) return stop;
  const path = readFlightPath(text);
  if ('refusal' in path) return `${file.name}: ${path.refusal}`;
  removeFlightPath();
  const h: Held = { name: file.name, path, overlay: new FlightPathOverlay(shell.viewer.derivedLayerHost()), over: null, status: '' };
  setHeld(h);
  return place(shell, h);
}

/** Open the flight path dialog. */
export function openFlightPath(shell: FlightPathShell): void {
  if (!shellRef) {
    registerFlightPathReplacer(() => { if (held && shellRef) place(shellRef, held); });
  }
  shellRef = shell;
  openFlightPathDialog({
    open: (f, signal) => openFile(shell, f, signal),
    current: () => held?.status ?? null,
    remove: removeFlightPath,
    notOpened: (name) => shell.toast(`${name} was not opened: the dialog was closed while the file was read.`),
  });
}
