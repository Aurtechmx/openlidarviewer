/**
 * flightPathWiring.ts: one flight path drawn over the active scan.
 *
 * Loaded lazily, so a session that never opens a flight path pays nothing.
 * It registers with `lazyChunks.ts` so the terrain runner's scan-close and
 * CRS-change teardown places the path again, or hides it with the reason.
 */
import type { Viewer } from '../render/Viewer';
import type { CrsService } from '../geo/CrsService';
import { resolveLayerCrs } from '../geo/CrsService';
import { cloudUpAxisIndex } from '../render/layerUpRegistry';
import { registerFlightPathReplacer } from '../lazyChunks';
import { readFlightPath, type FlightPath } from '../io/flightPathCsv';
import type { SessionFlightPath } from '../io/session';
import { placeFlightPath } from './flightPathPlacement';
import type { ScanFrame } from './imageLayerPlacement';
import { FlightPathOverlay } from '../render/FlightPathOverlay';
import { openFlightPathDialog } from '../ui/flightPathDialog';

export interface FlightPathShell {
  readonly viewer: Viewer;
  readonly activeScanId: () => string | null;
  readonly crsService: CrsService;
  readonly toast: (message: string) => void;
}

interface Held {
  readonly name: string;
  readonly path: FlightPath;
  readonly overlay: FlightPathOverlay;
  status: string;
}

let held: Held | null = null;
let shellRef: FlightPathShell | null = null;

const count = (n: number): string => n.toLocaleString('en-US');

function frameOf(shell: FlightPathShell): { frame: ScanFrame | null; worldBounds: [number, number, number, number] | null } {
  const id = shell.activeScanId();
  const cloud = id ? shell.viewer.getCloud(id) : undefined;
  if (!id || !cloud) return { frame: null, worldBounds: null };
  const offset = shell.viewer.layerProjectOffset(id) ?? [0, 0, 0];
  const b = cloud.bounds();
  const o = cloud.sourceOrigin;
  return {
    frame: {
      crs: resolveLayerCrs(shell.crsService, cloud),
      sourceOrigin: o,
      layerOffset: offset,
      upAxis: cloudUpAxisIndex(cloud) === 2 ? 'z' : 'y',
      sceneMinZ: b.min[2] + offset[2],
      sceneMaxZ: b.max[2] + offset[2],
    },
    worldBounds: [b.min[0] + o[0], b.min[1] + o[1], b.max[0] + o[0], b.max[1] + o[1]],
  };
}

/** Place the held path against the active scan and return its status line. */
function place(shell: FlightPathShell, h: Held): string {
  const { frame, worldBounds } = frameOf(shell);
  const p = placeFlightPath(h.path, frame, worldBounds);
  if (!p.ok) {
    h.overlay.hide();
    h.status = `${h.name}: not drawn. ${p.reason}`;
    return h.status;
  }
  h.overlay.show(p.verts);
  const runs = h.path.runs.length;
  const parts = [`${h.name}: ${count(h.path.points)} positions in ${count(runs)} ${runs === 1 ? 'part' : 'parts'}, drawn in file order.`];
  if (h.path.skipped > 0) {
    parts.push(`${count(h.path.skipped)} ${h.path.skipped === 1 ? 'row was' : 'rows were'} skipped (line ${h.path.skippedLines.join(', ')}${h.path.skipped > h.path.skippedLines.length ? ', …' : ''}); the path breaks there.`);
  }
  if (p.apart) parts.push('The path lies outside the scan’s extent; check that it uses the scan’s coordinate system.');
  h.status = parts.join(' ');
  return h.status;
}

export function removeFlightPath(): void {
  held?.overlay.dispose();
  held = null;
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

/** The shown path, in the shape a session keeps. Null with none shown. */
export function flightPathForSession(): SessionFlightPath | null {
  if (!held) return null;
  return {
    name: held.name,
    runs: held.path.runs.map((r) => Array.from(r)),
    skipped: held.path.skipped,
    skippedLines: [...held.path.skippedLines],
  };
}

/** Rebuild the parsed path a session recorded, with no CSV file to re-read. */
function flightPathFromSession(data: SessionFlightPath): FlightPath {
  const runs = data.runs.map((r) => Float64Array.from(r));
  const points = runs.reduce((n, r) => n + r.length / 3, 0);
  return { runs, points, skipped: data.skipped, skippedLines: data.skippedLines, bounds: boundsOfRuns(runs) };
}

/** Draw the flight path a session saved, over whichever scan `shell` names. */
export function restoreFlightPathFromSession(shell: FlightPathShell, data: SessionFlightPath): string {
  if (!shellRef) {
    registerFlightPathReplacer(() => { if (held && shellRef) place(shellRef, held); });
  }
  shellRef = shell;
  removeFlightPath();
  const h: Held = { name: data.name, path: flightPathFromSession(data), overlay: new FlightPathOverlay(shell.viewer.derivedLayerHost()), status: '' };
  held = h;
  const line = place(shell, h);
  shell.toast(line);
  return line;
}

async function openFile(shell: FlightPathShell, file: File): Promise<string> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    return `${file.name}: the file could not be read.`;
  }
  const path = readFlightPath(text);
  if ('refusal' in path) return `${file.name}: ${path.refusal}`;
  removeFlightPath();
  const h: Held = { name: file.name, path, overlay: new FlightPathOverlay(shell.viewer.derivedLayerHost()), status: '' };
  held = h;
  return place(shell, h);
}

/** Open the flight path dialog. */
export function openFlightPath(shell: FlightPathShell): void {
  if (!shellRef) {
    registerFlightPathReplacer(() => { if (held && shellRef) place(shellRef, held); });
  }
  shellRef = shell;
  openFlightPathDialog({
    open: (f) => openFile(shell, f),
    current: () => held?.status ?? null,
    remove: removeFlightPath,
  });
}
