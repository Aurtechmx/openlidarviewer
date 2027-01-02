/**
 * snapshotAction.ts — Save view as a PNG, lifted out of the composition root.
 *
 * Entirely client-side. Placed measurements and annotations are burned into
 * the image, so the snapshot is usable as inspection evidence; a clean scan
 * with neither exports the bare render. The live scene is rendered through the
 * class-mask shader, so a filtered view carries the same class-scope banner
 * the Studio export path stamps. Figure provenance (build, CRS, colour map,
 * camera, clip) is embedded as PNG text chunks.
 *
 * A reference plane that is on screen is part of the view, so it is in the
 * pixels, and the provenance says so in an `olv:reference-plane` chunk. The
 * scope stamp, the view context, that note and the file name are read in the
 * task that renders the picture, so a change to the view or to the active scan
 * while the PNG is encoded cannot reach them.
 */

import { shortCredit } from '../model/sourceCredit';
import type { FigureViewContext } from '../export/types';
import { loadExportStudio, loadScanReportRenderer } from '../lazyChunks';
import { triggerDownload } from '../io/download';
import { waitForExportSource } from './exportSourceWait';
import type { DigestProgressUi } from './sessionSourceGate';

/** The viewer surface a snapshot uses. `Viewer` satisfies it structurally. */
export interface SnapshotViewer {
  snapshot(options: { annotations: boolean; measurements: boolean; colorbar: boolean; onOverlays?: () => void }): Promise<Blob>;
  readonly annotate: { getAnnotations(): readonly unknown[] };
  readonly measure: { getMeasurements(): readonly unknown[] };
  figureViewContext(): FigureViewContext;
}

export interface SnapshotActionDeps {
  readonly viewer: SnapshotViewer;
  /** The class-scope stamp, empty when no class is hidden. */
  readonly classScopeStamp: () => string;
  /** The reference plane's provenance note while it is drawn, else null. */
  readonly referencePlaneNote: () => string | null;
  readonly onError: (message: string) => void;
  /** The base name of the scan in the picture, so the file is named after it; absent or null falls back to the app name. */
  readonly baseName?: () => string | null;
  /** Says which file was written. */
  readonly toast?: (message: string) => void;
  /** The load toast, which shows the wait for the source checksum. Absent: the wait shows nothing. */
  readonly progress?: () => DigestProgressUi;
  /** Injected by the tests; the browser download otherwise. */
  readonly download?: (blob: Blob, filename: string) => void;
  /** Injected by the tests; the wall clock otherwise. */
  readonly now?: () => Date;
}

/** `<scan>-view-YYYYMMDD-HHMMSS.png`, in local time, so a folder of snapshots sorts by scan and moment. */
export function snapshotFileName(baseName: string | null | undefined, now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const base = (baseName ?? '').trim() || 'openlidarviewer';
  return `${base}-view-${stamp}.png`;
}

export async function saveSnapshot(deps: SnapshotActionDeps): Promise<void> {
  const { viewer } = deps;
  /** What the stamp says of the view, and the name the picture is saved under. */
  const describe = () => ({
    scope: deps.classScopeStamp(),
    figureView: { ...viewer.figureViewContext(), referencePlane: deps.referencePlaneNote() },
    name: snapshotFileName(deps.baseName?.(), (deps.now ?? (() => new Date()))()),
  });
  let atFrame: ReturnType<typeof describe> | null = null;
  try {
    const blob = await viewer.snapshot({
      annotations: viewer.annotate.getAnnotations().length > 0,
      measurements: viewer.measure.getMeasurements().length > 0,
      // The labelled colorbar for a continuous scalar mode, so exported colours
      // read back to values and units. Self-gating in the Viewer.
      colorbar: true,
      // The classes can change while the PNG is encoded.
      onOverlays: () => { atFrame = describe(); },
    });
    const { scope, figureView, name } = atFrame ?? describe();
    const source = await waitForExportSource(figureView.provenanceSource?.source, deps.progress?.(), { kind: 'snapshot', say: deps.toast });
    if (!source) return;
    // With an empty stamp (nothing hidden) the helper returns the input Blob unchanged.
    let stamped = await (await loadScanReportRenderer()).composeClassScopeBannerOntoBlob(blob, scope, (figureView.sourceCredits ?? []).map(shortCredit));
    // The stamping code lives in the lazy Studio chunk. A chunk-load or stamping
    // failure is swallowed: the snapshot must never sink on a metadata enrichment.
    try {
      const studio = await loadExportStudio();
      stamped = await studio.stampFigureProvenanceOntoBlob(stamped, source.digest ? { ...figureView, sourceDigest: source.digest } : figureView);
    } catch (err) {
      console.warn('[snapshot] provenance stamping skipped:', err);
    }
    (deps.download ?? triggerDownload)(stamped, name);
    deps.toast?.(`Snapshot saved as ${name}.`);
  } catch {
    deps.onError('Could not save the view');
  }
}
