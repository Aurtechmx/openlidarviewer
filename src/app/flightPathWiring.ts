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
