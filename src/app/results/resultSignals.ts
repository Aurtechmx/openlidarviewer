/**
 * resultSignals.ts
 *
 * A tiny, dependency-free meeting point between owners that live in lazy
 * chunks (the Observatory runner, the Flow Pulse and Terrain Access labs) and
 * the Results shelf. An owner announces itself or its latest run by
 * reference; the shelf reads it. Importing this module never loads an owner's
 * chunk, and nothing here copies a result.
 */

/** The read side of the Observatory runner the shelf needs. */
export interface ObservatoryRunnerView {
  getState(): { readonly phase: string; readonly outcome?: { readonly status: string; readonly record?: { readonly id: string }; readonly domain?: ObservatoryDomain } };
  subscribe(fn: () => void): () => void;
}

/** World-frame bounds of an Observatory run. */
export interface ObservatoryDomain {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** World to scene, as the Observatory overlay places itself. */
export type SceneTransform = (p: readonly [number, number, number]) => readonly [number, number, number];

/** A lab run kept by reference: the outcome object, the layer it ran on and the ground surface it read. */
export interface LabRunRef {
  readonly outcome: object;
  readonly layerId: string | null;
  readonly filename: string | null;
  /** The terrain result's DTM grid the run was built on, by reference; absent counts as none. */
  readonly surface?: object | null;
}

/**
 * A lab run's surface against the terrain result held now: `current` when it
 * is the held result and that result is fresh on the active scan, `held`
 * while the held result is out of date or on another scan, `gone` once the
 * panel holds another result or none.
 */
export type LabSurfaceStanding = 'current' | 'held' | 'gone';

/** The DTM grid the Analyse panel holds, and the same grid only while it is current. */
export interface TerrainSurfaces {
  readonly held: object | null;
  readonly current: object | null;
}

export type LabKind = 'flow-pulse' | 'terrain-access';

let observatory: ObservatoryRunnerView | null = null;
let observatoryToScene: () => SceneTransform | null = () => null;
const labRuns = new Map<LabKind, LabRunRef>();
const listeners = new Set<() => void>();
let surfaces: (() => TerrainSurfaces) | null = null;
let lastSurfaces: TerrainSurfaces = { held: null, current: null };
// Kept across a test reset: the lab chunks register once, at module load.
const surfaceListeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) {
    try { fn(); } catch { /* a reader never breaks an owner */ }
  }
}

/**
 * Called once by the Observatory entry when it builds the session's runner.
 * `toScene` returns the world-to-scene transform the overlay used for the
 * committed run, or null when nothing is committed.
 */
export function announceObservatoryRunner(r: ObservatoryRunnerView, toScene: () => SceneTransform | null = () => null): void {
  observatory = r;
  observatoryToScene = toScene;
  r.subscribe(notify);
  notify();
}

export function observatoryRunnerView(): ObservatoryRunnerView | null {
  return observatory;
}

export function observatorySceneTransform(): SceneTransform | null {
  return observatoryToScene();
}

/** A lab publishes its latest run, or null when that run is gone. */
export function publishLabRun(kind: LabKind, run: LabRunRef | null): void {
  if ((labRuns.get(kind) ?? null) === run) return;
  if (run) labRuns.set(kind, run);
  else labRuns.delete(kind);
  notify();
}

export function labRun(kind: LabKind): LabRunRef | null {
  return labRuns.get(kind) ?? null;
}

/**
 * The Analyse workspace says where to read the held terrain result. Before
 * it does (no workspace), every lab run counts as current.
 */
export function announceTerrainSurfaces(read: () => TerrainSurfaces): void {
  surfaces = read;
  restateLabRuns();
}

/** Where `surface` stands against the terrain result held now. */
export function labSurfaceStanding(surface: object | null | undefined): LabSurfaceStanding {
  if (!surfaces) return 'current';
  const now = surfaces();
  if (surface != null && surface === now.current) return 'current';
  if (surface != null && surface === now.held) return 'held';
  return 'gone';
}

/**
 * Called when the held terrain result or its freshness may have changed. A
 * lab run whose surface the panel no longer holds is dropped, and every
 * reader is told. Nothing happens when neither surface moved.
 */
export function restateLabRuns(): void {
  if (!surfaces) return;
  const now = surfaces();
  if (now.held === lastSurfaces.held && now.current === lastSurfaces.current) return;
  lastSurfaces = { held: now.held, current: now.current };
  for (const [kind, run] of [...labRuns]) if (labSurfaceStanding(run.surface) === 'gone') labRuns.delete(kind);
  for (const fn of [...surfaceListeners]) {
    try { fn(); } catch { /* a reader never breaks an owner */ }
  }
  notify();
}

/** Told when the held terrain result or its freshness moved. Returns an unsubscribe. */
export function onTerrainSurfacesChanged(fn: () => void): () => void {
  surfaceListeners.add(fn);
  return () => { surfaceListeners.delete(fn); };
}

/** The results a lab page owns: the two labs and the Observatory. */
export type ModalResultKind = LabKind | 'observatory';

const reopenRequests = new Set<ModalResultKind>();

/**
 * The Results shelf asks the next open of this lab to show the result it
 * already holds instead of computing a new one. The lab takes the request
 * with {@link takeResultReopen} when it opens.
 */
export function requestResultReopen(kind: ModalResultKind): void {
  reopenRequests.add(kind);
}

/** True once per request: the lab opening now should reuse its result. */
export function takeResultReopen(kind: ModalResultKind): boolean {
  if (!reopenRequests.delete(kind)) return false;
  for (const fn of reopenTaken) fn(kind);
  return true;
}

const reopenTaken = new Set<(kind: ModalResultKind) => void>();

/** Told when a lab takes its reopen request. Returns an unsubscribe. */
export function onResultReopenTaken(fn: (kind: ModalResultKind) => void): () => void {
  reopenTaken.add(fn);
  return () => { reopenTaken.delete(fn); };
}

/** True while a request is waiting for its lab to open. */
export function resultReopenPending(kind: ModalResultKind): boolean {
  return reopenRequests.has(kind);
}

/** Told when any announced owner changes. Returns an unsubscribe. */
export function subscribeResultSignals(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Test only: forget every owner. */
export function resetResultSignalsForTest(): void {
  observatory = null;
  observatoryToScene = () => null;
  labRuns.clear();
  listeners.clear();
  surfaces = null;
  lastSurfaces = { held: null, current: null };
  reopenRequests.clear();
  reopenTaken.clear();
}
