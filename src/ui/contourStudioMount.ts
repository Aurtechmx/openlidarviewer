/**
 * contourStudioMount.ts
 *
 * The lazy entry point for Contour Studio (v0.5.9 §26.1: Contour Studio must sit
 * behind a lazy boundary, not in the eager startup shell).
 *
 * This module bundles the result→state adapter, the launcher, the state
 * controller, and the workspace shell so they load as one split chunk the first
 * time an analysis completes, never as part of the initial payload. It is
 * reached only through `loadContourStudioMount()` in `lazyChunks.ts` (kept out
 * of the live source-transform), so the dynamic-import specifier stays
 * statically analysable. All DOM construction lives here rather than in the eager
 * panel, keeping the shell's contribution to the launcher near zero.
 */

import { contourArtifactClaims, dtmArtifactClaims } from '../terrain/export/exportProvenance';
import { resolveWorkspaceClaim } from '../export/workspaceClaim';
import {
  contourStudioLaunchStateFromResult,
  type LaunchFrameContext,
} from '../terrain/contourStudio/contourStudioLaunchStateFromResult';
import { renderContourStudioLauncher } from './contourStudioLauncher';
import { hasOpenExportListener, requestOpenExport } from '../app/results/openExportRequest';
import {
  renderContourStudioWorkspace,
  type ContourStudioExportProduct,
  type ContourStudioRefusals,
} from './contourStudioWorkspace';
import { createContourStudioController, type ContourStudioController } from '../terrain/contourStudio/contourStudioController';
import { buildContourReviewSummary } from '../terrain/contourStudio/contourReviewSummary';
import { baseContourStudioState } from '../terrain/contourStudio/contourStudioState';
import {
  contourExportIntentFromState,
  type ContourExportIntent,
} from '../terrain/contourStudio/contourExportIntent';
import type { ContourExportFrameFacts } from '../export/contourExportPermit';
import { knownUnit, unknownUnit } from '../units/units';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import { NO_CONTOUR_LINES } from '../terrain/contour/contourCopy';
import { isAnchorNotAnalysedRefusal, isUnitRefusal, LONLAT_LOCAL_FRAME, LONLAT_NO_CRS, LONLAT_SHARED_FRAME } from '../export/lonLatMapper';

export type { LaunchFrameContext };
export type { ContourStudioExportProduct };
export type { ContourExportIntent };
export type { ContourExportFrameFacts };

export interface MountContourStudioOptions {
  readonly result: AnalyseContoursResult;
  readonly ctx: LaunchFrameContext;
  /** Where the launcher card is rendered (the panel's launcher slot). */
  readonly launcherHost: HTMLElement;
  /** The gated container the workspace shell is rendered into (above exports). */
  readonly deliverableHost: HTMLElement;
  /** Reveals `deliverableHost` — the launcher's action. */
  readonly onLaunch: () => void;
  /** The panel's one-line reason the exports are previews, shown in the Claim line. */
  readonly claimNote?: HTMLElement;
  /** The panel's DEM package options, shown under the DEM (ZIP) button. */
  readonly demOptions?: HTMLElement;
  /**
   * Set when the scan's frame has no longitude and latitude conversion, with
   * the converter's reason when it gave one. The GeoJSON button is then
   * disabled and points to the source-CRS GeoJSON in Complete (ZIP).
   */
  readonly lonLatRefused?: { readonly reason: string | null } | null;
  /**
   * Fires when a Studio export product is chosen; the host runs the real
   * exporter. The clicked button is passed so the host can show its busy state,
   * the export intent (geometry style + method stamp derived from the active
   * purpose) so the exported file reflects the chosen purpose, and the stable
   * per-frame gate facts so the host can mint the §19 export permit at click
   * time (launch status + unit facts) before writing any file.
   */
  readonly onExport?: (
    product: ContourStudioExportProduct,
    btn: HTMLButtonElement,
    intent: ContourExportIntent,
    frame: ContourExportFrameFacts,
  ) => void;
}

const WORKSPACE_HOST_CLASS = 'olv-cs-host';

/** Why the line products are off when the run drew no contour lines. */
export { NO_CONTOUR_LINES };

/**
 * The Studio products that cannot write a file for this result, with the
 * reason. With no lines drawn, every product made of the lines is refused. The
 * WGS 84 GeoJSON is refused when the frame has no longitude and latitude
 * conversion; Complete (ZIP) still writes the source-CRS GeoJSON.
 */
export function contourStudioRefusals(
  result: AnalyseContoursResult,
  lonLatRefused?: { readonly reason: string | null } | null,
): ContourStudioRefusals {
  if (result.model.features.length === 0) {
    const why = NO_CONTOUR_LINES;
    return { pdf: why, png: why, svg: why, geojson: why, dxf: why, deliverable: why };
  }
  if (!lonLatRefused) return {};
  const reason = lonLatRefused.reason?.trim() || 'No conversion to WGS 84 longitude and latitude is available for this CRS.';
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  // With no coordinate system there is no source CRS to point to, and in a
  // shared project frame, or with another scan analysed, the source-frame file is not in the scan's CRS.
  if (reason === LONLAT_NO_CRS || reason === LONLAT_SHARED_FRAME || isAnchorNotAnalysedRefusal(reason)) return { geojson: sentence };
  if (reason === LONLAT_LOCAL_FRAME) return { geojson: `${sentence} Complete (ZIP) holds the contours as GeoJSON in the scan's local frame.` };
  // With another unit than its code the scan's CRS is in doubt, and that file names no code.
  return { geojson: `${sentence} Complete (ZIP) holds the contours as GeoJSON in the ${isUnitRefusal(reason) ? 'coordinates of the source' : 'source CRS'}.` };
}

/**
 * The Studio mounted for each result, so an export run from outside the Studio
 * (the Export mode's map sheet) carries the purpose the user chose in it.
 */
const mountedStudios = new WeakMap<AnalyseContoursResult, ContourStudioController>();

/** Per mounted result: the GeoJSON reason shown now, and the call that repaints it. */
const studioRefusals = new WeakMap<AnalyseContoursResult, { reason: string | undefined; set: (r: ContourStudioRefusals) => void }>();

/**
 * Re-read the lon/lat refusal for a result whose Studio is mounted and repaint
 * the exports when it changed. The anchor step depends on which scans are open,
 * shown and active, so it is read again after the layers change.
 */
export function refreshContourStudioRefusals(
  result: AnalyseContoursResult,
  lonLatRefused: () => { readonly reason: string | null } | null | undefined,
): void {
  const held = studioRefusals.get(result);
  if (!held) return;
  const next = contourStudioRefusals(result, lonLatRefused());
  if (next.geojson === held.reason) return;
  held.reason = next.geojson;
  held.set(next);
}

/**
 * The per-frame gate facts for the §19 export permit: the launch status plus
 * the CRS unit facts and the artifact claims of this result. The host adds only
 * the analytical/cartographic flag from the intent when it mints the permit.
 */
function frameFactsFor(
  result: AnalyseContoursResult,
  ctx: LaunchFrameContext,
  state: ReturnType<typeof contourStudioLaunchStateFromResult>,
): ContourExportFrameFacts {
  return {
    launchStatus: state.status,
    verticalUnitsKnown: ctx.verticalUnitsKnown,
    crsProjected: ctx.crsProjected,
    blockedReasons: 'reasons' in state ? state.reasons : undefined,
    precision: ctx.precision,
    capabilities: ctx.capabilities,
    artifactClaimIds: {
      contours: contourArtifactClaims(result),
      dtm: dtmArtifactClaims(result),
    },
    authorizeFor: ctx.authorizeFor,
  };
}

/**
 * What a Studio export sends from outside the Studio: the intent of the Studio
 * mounted for this result, so the purpose the user picked there, or of the
 * starting state (the 'custom' purpose) when none is, and the gate facts the mounted Studio
 * would hand over for this result and frame. The Export mode's map sheet runs
 * through the same adapter with these, so its permit, purpose and provenance
 * are the ones a Studio export of the same scan carries.
 */
export function defaultContourExport(
  result: AnalyseContoursResult,
  ctx: LaunchFrameContext,
): { readonly intent: ContourExportIntent; readonly frame: ContourExportFrameFacts } {
  const state = contourStudioLaunchStateFromResult(result, ctx);
  return {
    intent: contourExportIntentFromState(mountedStudios.get(result)?.getState() ?? baseContourStudioState()),
    frame: frameFactsFor(result, ctx, state),
  };
}

/**
 * Whether the DEM package has a surface to write: covered DTM cells, or
 * measured tops with no ground. The same test enables the DEM package in the
 * Analyse panel, and through it the DEM row in Export.
 */
export function demPackageAvailable(result: AnalyseContoursResult): boolean {
  return result.dtm.coverage.some((c) => c !== 0) || (result.surface?.dsm?.coveredCells ?? 0) > 0;
}

/**
 * Compute the launch state and render the launcher + workspace shell into the
 * panel's hosts. Idempotent: re-mounting clears the launcher slot and reuses a
 * single workspace host inside the deliverable container, so repeated analyses
 * never stack duplicate studios.
 */
export function mountContourStudio(opts: MountContourStudioOptions): ContourStudioController {
  const state = contourStudioLaunchStateFromResult(opts.result, opts.ctx);

  // Launcher card.
  opts.launcherHost.replaceChildren();
  // A blocked card still leads to the DEM package, which needs no contours,
  // when there is a surface to package and something here opens Export.
  const openDem = demPackageAvailable(opts.result) && hasOpenExportListener()
    ? () => requestOpenExport('terrain-dem')
    : undefined;
  const launcher = renderContourStudioLauncher(state, { onLaunch: opts.onLaunch, onOpenDemExport: openDem });
  if (launcher) opts.launcherHost.append(launcher);

  // Workspace shell — a single reusable host at the top of the deliverable
  // container, above the existing export controls.
  let host = opts.deliverableHost.querySelector(`.${WORKSPACE_HOST_CLASS}`);
  if (!host) {
    host = document.createElement('div');
    host.className = WORKSPACE_HOST_CLASS;
    opts.deliverableHost.prepend(host);
  }
  host.replaceChildren();
  const controller = createContourStudioController();
  mountedStudios.set(opts.result, controller);
  // Review summary (PR5): recommendations surfaced from the analysis result.
  // The contour interval gate reports intervals in the surface's SOURCE vertical
  // units (feet for foot data), so we must carry the REAL scale + label from the
  // CRS — never assume metres. A foot interval is shown as "2 ft (0.61 m)", not
  // "2 m". Unknown unit ⇒ unknownUnit() ⇒ no metric claim.
  const scale = opts.ctx.verticalUnitToMetres;
  const unitKnown = scale != null && Number.isFinite(scale) && scale > 0;
  // Stable per-frame gate facts for the §19 export permit, computed ONCE here
  // (from the same launch state the launcher renders) and handed to the host so
  // it mints a permit at click time — the gate context never depends on click
  // ordering.
  const frame = frameFactsFor(opts.result, opts.ctx, state);
  // The claim the complete package exports under, rendered on the review row
  // and the ladder so the interface says what the file says.
  const claim = resolveWorkspaceClaim(frame);
  const review = buildContourReviewSummary(opts.result, {
    launch: state,
    state: baseContourStudioState(),
    verticalUnit: unitKnown ? knownUnit(scale) : unknownUnit(),
    sourceUnitLabel: (unitKnown ? opts.ctx.verticalUnitLabel : null) ?? '',
    crsProjected: opts.ctx.crsProjected,
    groundIsDerived: opts.ctx.groundIsDerived,
    claim,
  });
  // The workspace fires onExport(product, btn); the mount adds the export intent
  // derived from the LIVE controller state (so it reflects the purpose the user
  // has selected at click time) and the frame gate facts before handing off.
  const hostOnExport = opts.onExport;
  const refusals = contourStudioRefusals(opts.result, opts.lonLatRefused);
  host.append(
    renderContourStudioWorkspace({
      controller,
      launch: state,
      review,
      claim,
      claimNote: opts.claimNote,
      demOptions: opts.demOptions,
      refusals,
      bindRefusals: (set) => studioRefusals.set(opts.result, { reason: refusals.geojson, set }),
      onExport: hostOnExport
        ? (product, btn) =>
            hostOnExport(product, btn, contourExportIntentFromState(controller.getState()), frame)
        : undefined,
    }),
  );
  return controller;
}
