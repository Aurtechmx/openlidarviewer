/**
 * exportImageAction.ts — the ExportPanel "export image" callback, lifted out of
 * the composition root.
 *
 * The Visual Export Studio ships in its own lazy chunk (`viewer.exportImage`
 * pulls it in on first use); the download triggers off the returned Blob. A
 * georeferenced ortho export returns world-file data and ships as a PNG + .pgw +
 * .prj ZIP that GIS software place directly; every other export ships the bare
 * PNG. A view capture that cannot be placed is named as a view, and a notice
 * says why. One image export runs at a time: each forces the scene's colour
 * mode and puts it back, so a second would read the first one's. The second
 * waits, and a notice says so. Packaging
 * failures fall back to the bare PNG rather than sinking an export that
 * already rendered, and a notice says the world file is missing.
 *
 * The quick-format point export (PLY, OBJ, XYZ, CSV) settles here too:
 * {@link runPointExport} captures its request through `pointExportRequest.ts`
 * and reports the outcome through {@link settleFileExport}.
 *
 * The viewer and the drop zone are read through getters: both are assigned later
 * in main's boot than the ExportPanel is constructed, so the callback closes over
 * the getters, not the values.
 */

import type { ExportMode } from '../export/types';
import type { Viewer } from '../render/Viewer';
import { increment as recordUsage } from '../diagnostics/usageCounters';
import { loadModal, loadPngWorldFile } from '../lazyChunks';
import { triggerDownload } from '../io/download';
import { sourceDigestReady } from '../io/sourceFiles';
import { sameExportTarget, EXPORT_SCAN_CHANGED_REFUSAL } from '../export/exportScanIdentity';
import { recordErrorLedger } from './staleChunkReload';
import { capturePointExportRequest, writePointExport, type PointExportRequestDeps } from './pointExportRequest';
import type { ExportFormat } from '../io/exporters';
import { spectralLosses, spectralLossSentence } from '../convert/spectralLoss';
import { ATTR_COLOUR_INVALID, countAttributeInvalid } from '../model/PointCloud';
import { chunkFailureText, classifyLoadError } from './staleChunkReload';

/** The progress surface the action drives (a `DropZone`, structurally). */
export interface ExportImageProgress {
  setProgress(text: string | null, fraction?: number): void;
  setError(text: string): void;
}

export interface ExportImageActionDeps {
  /** The live viewer, or null before the first scan loads. */
  readonly getViewer: () => Viewer | null;
  /** The progress surface (assigned later in boot than the panel). */
  readonly getProgress: () => ExportImageProgress;
  /**
   * `activeId` names the static scan (and the filename below reads it);
   * `activeExportTargetId` is the streaming-aware identity the guard compares.
   * Raw `activeId` is null for EVERY streaming scan, so `sameExportTarget(null,
   * null)` hid a streaming-to-streaming swap — the exact blind spot the second
   * accessor exists to close.
   */
  readonly scans: {
    readonly activeId: string | null;
    readonly activeExportTargetId: () => string | null;
  };
  readonly baseName: (name: string) => string;
  readonly currentClassScopeStamp: () => string;
  /**
   * Run the render with the reference plane hidden. A Studio export is a map or
   * a data raster (height, depth, intensity), and a drawn grid in its pixels
   * would read back as data, so the plane never reaches one.
   */
  readonly withoutReferencePlane?: <T>(render: () => Promise<T>) => Promise<T>;
  /** Show a short notice: an export is waiting its turn, a view capture was saved without a map placement, or an image without its world file. */
  readonly notify?: (text: string) => void;
}

/** Why an image whose class banner no longer fits its pixels is not saved. */
const CLASS_FILTER_CHANGED = 'The class filter changed while the image was being made, so nothing was saved. Export it again.';

const MODE_LABEL: Record<string, string> = {
  'orthographic-rgb': 'view capture',
  'height-map': 'height map',
  intensity: 'intensity map',
  classification: 'classification map',
  depth: 'depth map',
  normal: 'normal map',
  contour: 'contour map',
};

/** The scan a picture taken now is named after: the streamed one its card describes, else the active scan while it is shown, else the first that is. Undefined when none is shown. */
export function picturedScanName(viewer: Viewer, activeId: string | null): string | undefined {
  if (viewer.streamingCloud) return viewer.streamingCloud.name;
  const shown = (id: string): boolean => viewer.isCloudVisible(id);
  const id = activeId && !shown(activeId) ? viewer.clouds().find(shown) : activeId;
  return id ? viewer.getCloud(id)?.name : undefined;
}

/** The image exports running and waiting; settles once the last one does. */
let imageExports: Promise<void> | null = null;

/** Render and download an image export for `mode`, after any image export already running. */
export function exportImageAction(mode: ExportMode, deps: ExportImageActionDeps): Promise<void> {
  const viewer = deps.getViewer();
  if (!viewer) return Promise.resolve();
  const progress = deps.getProgress();
  // The target this export was ASKED for. The Studio chunk loads across an
  // await and the scene adapter reads live state through closures, so nothing
  // stops the user opening another scan in the gap: the pixels would come from
  // the new scan while the class-scope stamp below describes this one.
  // Captured here, compared when the pixels are taken.
  const requestedTarget = deps.scans.activeExportTargetId();
  const run = (): Promise<void> => renderAndSave(mode, viewer, requestedTarget, deps, progress);
  if (imageExports) deps.notify?.(`Waiting to export the ${MODE_LABEL[mode] ?? mode}: it starts when the image export under way ends.`);
  const turn = imageExports ? imageExports.then(run, run) : run();
  imageExports = turn;
  const done = (): void => { if (imageExports === turn) imageExports = null; };
  void turn.then(done, done);
  return turn;
}

function renderAndSave(
  mode: ExportMode,
  viewer: Viewer,
  requestedTarget: string | null,
  deps: ExportImageActionDeps,
  progress: ExportImageProgress,
): Promise<void> {
  const label = MODE_LABEL[mode] ?? mode;
  progress.setProgress(`Exporting ${label}…`);
  // Thread the active class-scope stamp so a filtered export carries the
  // "showing N of M classes" banner; empty when nothing is hidden.
  let stamp = '';
  let checked = false;
  let base = 'openlidarviewer';
  // Run when the pixels are taken, while the layers are the ones in the
  // picture. A mode leaves out a scan without its channel, and a layer can be
  // hidden while the export waits, so the file name is read here. The banner
  // and the check that places the image on a map describe the scan and the
  // filter read before.
  const check = (): void => {
    checked = true;
    // The scan moved while the Studio loaded or rendered. The bytes in hand
    // describe whatever is on screen now; the stamp describes what was asked
    // for. There is no honest file to write from that pair.
    if (!sameExportTarget(requestedTarget, deps.scans.activeExportTargetId())) throw new Error(EXPORT_SCAN_CHANGED_REFUSAL);
    if (deps.currentClassScopeStamp() !== stamp) throw new Error(CLASS_FILTER_CHANGED);
    const name = picturedScanName(viewer, deps.scans.activeId);
    if (name) base = deps.baseName(name);
  };
  const render = () => viewer.exportImage(mode, {}, (stamp = deps.currentClassScopeStamp()), check);
  return (deps.withoutReferencePlane ? deps.withoutReferencePlane(render) : render())
    .then(async (result) => {
      if (!checked) check();
      // Georeferenced ortho path: when the exporter returned world-file data
      // (true top-down ortho frame + known world origin + CRS WKT), the download
      // is one ZIP — PNG + `.pgw` + `.prj` — that GIS software place directly.
      // Packaging failures fall back to the bare PNG.
      if (result.worldFile) {
        try {
          const { buildStudioPngPackage } = await loadPngWorldFile();
          const wf = result.worldFile;
          const pkg = buildStudioPngPackage({
            basename: `${base}-${mode}`,
            png: new Uint8Array(await result.blob.arrayBuffer()),
            extent: wf.extent,
            widthPx: wf.widthPx,
            heightPx: wf.heightPx,
            worldOrigin: wf.worldOrigin,
            wkt: wf.wkt,
          });
          if (pkg) {
            triggerDownload(new Blob([pkg.zip as BlobPart], { type: 'application/zip' }), pkg.filename);
            recordUsage('export', mode);
            progress.setProgress(null);
            return;
          }
        } catch (err) {
          console.warn('[image-export] world-file packaging failed — shipping bare PNG:', err);
        }
      }
      triggerDownload(result.blob, `${base}-${result.notPlaced ? 'view-capture' : mode}.png`);
      recordUsage('export', mode);
      progress.setProgress(null);
      if (result.worldFile) deps.notify?.('Saved the image without its world file: the placement could not be packaged.');
      if (result.notPlaced) deps.notify?.(`Saved the view on screen, not a placed map image: ${result.notPlaced}.`);
    })
    .catch((err: unknown) => {
      recordUsage('error', 'export');
      progress.setProgress(null);
      // Surface the orchestrator's explicit reason through the shared toast UI
      // rather than a modal alert.
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[image-export]', err);
      progress.setError(`Image export failed: ${msg}`);
    });
}

/**
 * Settle a point-cloud file export for the button that started it. A failure
 * is shown through the shared error toast, counted, and recorded in the
 * diagnostics error ledger as a rejection (kind 1), then the returned promise
 * resolves so the button comes back for a retry. Success is never reported
 * for a failed export.
 */
export function settleFileExport(work: PromiseLike<unknown>, progress: ExportImageProgress): Promise<void> {
  return Promise.resolve(work).then(
    () => undefined,
    (err: unknown) => {
      recordUsage('error', 'export');
      recordErrorLedger(1, err);
      console.error('[export]', err);
      progress.setError(classifyLoadError(err) === 'stale-chunk' ? chunkFailureText('This export') : `Export failed: ${err instanceof Error ? err.message : String(err)}`);
    },
  );
}

/** The explicit choice a quick format needs when it cannot hold every source value. */
async function confirmReducedCopy(format: ExportFormat, losses: readonly string[]): Promise<boolean> {
  const { openConfirm } = await loadModal();
  return openConfirm({
    title: 'Export a reduced copy',
    message: `${format.toUpperCase()} cannot hold every value of this source. ${spectralLossSentence(losses)} LAS 1.4 keeps RGB, NIR, measured intensity and extra bytes as stored.`,
    confirmLabel: 'Export reduced copy',
  });
}

/**
 * The quick-format button: capture the request, refuse it plainly when there
 * is nothing to write, otherwise write it and settle the outcome through the
 * shared export toast. Resolves once the button may be used again.
 */
export function runPointExport(
  format: ExportFormat,
  deps: PointExportRequestDeps,
  io: Parameters<typeof writePointExport>[1] & { readonly progress: ExportImageProgress },
): Promise<void> | undefined {
  const captured = capturePointExportRequest(format, deps);
  if (!captured) return undefined;
  if ('refusal' in captured) {
    io.progress.setError(captured.refusal);
    // Settled at once, so the button is usable again straight away.
    return Promise.resolve();
  }
  const { request } = captured;
  // PLY and OBJ have no missing colour: one missing sample leaves colour out of the whole file.
  const written = request.cloud;
  const colourMissing = written.colors ? countAttributeInvalid(written.attributeInvalid, ATTR_COLOUR_INVALID, written.pointCount) : 0;
  const losses = spectralLosses(request.source.metadata?.spectral, { colourMissing }, format);
  // A filtered file says how much of the scan it holds while it is written, and any file says that it waits for its source checksum.
  const write = (): Promise<void> => {
    const line = request.selection ? `Exporting ${request.selection}` : sourceDigestReady(request.digestSource.key) ? null : 'Checking the source file…';
    if (line) io.progress.setProgress(line);
    return settleFileExport(writePointExport(request, io).then(() => { if (line) io.progress.setProgress(null); }), io.progress);
  };
  if (losses.length === 0) return write();
  return confirmReducedCopy(format, losses).then((ok) => (ok ? write() : undefined));
}
