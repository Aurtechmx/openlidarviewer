/**
 * contourExportAdapter.ts
 *
 * The Contour Studio export orchestration, extracted from AnalysePanel (the
 * v0.5.9 god-object) as a focused collaborator. It owns ONE responsibility:
 * turn a Studio export click (product + intent + frame facts) into a gated,
 * provenance-stamped export — mint the §19 permit, refuse when blocked, choose
 * the dispatch, and manage the button's busy state. The panel keeps only the
 * concrete exporters (which touch its result/DOM) and hands them in through the
 * small {@link ContourExportHost} seam, so the orchestration is testable and the
 * panel shrinks by exactly this cohesive slice.
 *
 * No DOM construction of its own beyond the busy/blocked state on the button the
 * user pressed and the Studio's note line under its exports (found from that
 * button, see contourExportNote.ts); all file writing lives behind the host.
 */

import type { ContourStudioExportProduct, ContourExportIntent } from './contourStudioMount';
import type { ContourShapeStyle } from '../terrain/contour/contourShapeStyle';
import type { ContourGeneralizeMode } from '../terrain/contour/terrainAwareTolerance';
import {
  resolveContourExportPermit,
  type ContourPermitProduct,
  type ContourExportFrameFacts,
  type ContourExportPermit,
  permitContextFor,
} from '../export/contourExportPermit';
import { permitStamp } from '../export/permitStamp';
import type { ExportPermitStamp } from '../terrain/export/exportProvenance';
import { announcePolite } from './politeAnnounce';
import { contourExportNoteFor, setContourExportNote, type ContourExportNote } from './contourExportNote';

/** The contour file formats the adapter dispatches to the host's file exporter (the PNG is the SVG sheet drawn to pixels). */
type ContourVectorFormat = Extract<ContourStudioExportProduct, 'geojson' | 'dxf' | 'svg' | 'png'>;

/**
 * What the adapter needs the host (AnalysePanel) to provide. Every method that
 * touches the panel's result or DOM stays on the panel; the adapter only
 * decides and sequences.
 */
export interface ContourExportHost {
  /**
   * Adopt the intent's geometry style + generalization tolerance + mode so the
   * export regenerates at them. `generalizeToleranceCells` (cells) tunes the
   * 'generalized' style per purpose; `generalizeMode` selects uniform vs
   * terrain-aware distribution of that tolerance. Omitted/undefined leaves the
   * host at its defaults.
   */
  setContourStyle(
    style: ContourShapeStyle,
    generalizeToleranceCells?: number,
    generalizeMode?: ContourGeneralizeMode,
  ): void;
  /** Serialize + download one vector format with its granted permit + provenance. */
  exportVector(
    fmt: ContourVectorFormat,
    opts: { contourMethod?: string; deliverablePurpose?: string; permit: ContourExportPermit },
  ): Promise<void>;
  /**
   * Stash the granted permit + the live export intent for the async map-sheet
   * dialog, then open it. The intent carries the purpose deliverable facts so the
   * sheet documents the chosen purpose (presentation only — no gate/evidence
   * effect).
   */
  openMapPdf(permit: ContourExportPermit, intent: ContourExportIntent): void;
  /**
   * Run the DEM raster package export, stamped with the evidence-gate permit the
   * adapter resolved (or null when unavailable). The DEM keeps its own internal
   * availability contract; the stamp records the unified gate decision.
   */
  exportDemPackage(permitStamp: ExportPermitStamp | null): Promise<void>;
  /**
   * Run the complete deliverable ZIP export (curated contours + DTM + provenance
   * + README + SHA256SUMS), gated + stamped by the resolved permit.
   */
  exportCompletePackage(permit: ContourExportPermit, intent: ContourExportIntent): Promise<void>;
  /**
   * Run the terrain intelligence report export, stamped with the evidence-gate
   * permit the adapter resolved (or null when unavailable). The report keeps its
   * honest describe-anything content contract; the stamp records the unified
   * gate decision in its provenance footer.
   */
  exportTerrainReport(permitStamp: ExportPermitStamp | null): Promise<void>;
}

/** What the adapter decided for one export: started, or refused with the gate's reasons. */
export type ContourExportDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reasons: readonly string[] };

/** Milliseconds the "Blocked" flash sits on a button before restoring. */
const BLOCKED_FLASH_MS = 1500;

/** Milliseconds the "Export failed" flash sits on a button before restoring. */
const EXPORT_FAILED_FLASH_MS = 1800;

export class ContourExportAdapter {
  private readonly host: ContourExportHost;
  /**
   * Counts writes to the Studio note line. A run that finishes clears the
   * line only when nothing wrote to it after the run started, so one export
   * finishing cannot erase why another wrote nothing.
   */
  private _noteWrites = 0;

  constructor(host: ContourExportHost) {
    this.host = host;
  }

  /**
   * Handle one Studio export product. `frame` carries the stable per-frame gate
   * facts; `intent` the per-click purpose/geometry. EVERY product is gated here
   * by the single authoritative permit — vectors, map-PDF, DEM package, complete
   * deliverable and terrain report all resolve through the one evidence resolver.
   * Returns the decision, so a caller outside the Studio can say why a refused
   * export wrote nothing.
   */
  handle(
    product: ContourStudioExportProduct,
    srcBtn: HTMLButtonElement,
    intent: ContourExportIntent,
    frame: ContourExportFrameFacts,
  ): ContourExportDecision {
    // The Studio's note line, found now while the pressed button is mounted (a
    // purpose repaint during a long export detaches it).
    const note = contourExportNoteFor(srcBtn);
    // Make the purpose real: two purposes regenerate different geometry, each at
    // its own bounded generalization tolerance.
    this.host.setContourStyle(
      intent.shapeStyle,
      intent.generalizeToleranceCells,
      intent.generalizeMode,
    );

    // DEM raster package: routed through the SAME resolver (DTM claim). A hard
    // block (no usable surface) refuses; otherwise it exports stamped with the
    // resolved decision — the raster keeps its preview-availability contract, so
    // an exploratory launch still exports, just labelled exploratory.
    if (product === 'package') {
      const demPermit = resolveContourExportPermit('dem', permitContextFor('dem', frame, false));
      if (!demPermit.ok) {
        this._flashBlocked(srcBtn, product, demPermit.reasons, note);
        return { ok: false, reasons: demPermit.reasons };
      }
      void this._busy(srcBtn, note, () => this.host.exportDemPackage(permitStamp(demPermit)));
      return { ok: true };
    }
    // Complete deliverable ZIP: gated as the bundle product (contour.package /
    // CONTOURS claim). A hard block refuses; otherwise it assembles + downloads,
    // stamped with the resolved decision.
    if (product === 'deliverable') {
      const permit = resolveContourExportPermit('complete-package', permitContextFor('complete-package', frame, false));
      if (!permit.ok) {
        this._flashBlocked(srcBtn, product, permit.reasons, note);
        return { ok: false, reasons: permit.reasons };
      }
      void this._busy(srcBtn, note, () => this.host.exportCompletePackage(permit, intent));
      return { ok: true };
    }
    // Terrain intelligence report: routed through the SAME resolver (DTM claim,
    // contour.report). A hard block (no usable surface) refuses; otherwise it
    // exports stamped with the resolved decision — the report keeps describing
    // preview/blocked verdicts honestly in its body, and its provenance footer
    // records the gate decision that permitted the file.
    if (product === 'report') {
      const reportPermit = resolveContourExportPermit('report', permitContextFor('report', frame, false));
      if (!reportPermit.ok) {
        this._flashBlocked(srcBtn, product, reportPermit.reasons, note);
        return { ok: false, reasons: reportPermit.reasons };
      }
      void this._busy(srcBtn, note, () => this.host.exportTerrainReport(permitStamp(reportPermit)));
      return { ok: true };
    }

    // §19: mint the permit for the contour product. analyticalGeometry keys off
    // the intent's method id so a generalized line is never minted as exact.
    const permit = resolveContourExportPermit(
      product as ContourPermitProduct,
      permitContextFor(product as ContourPermitProduct, frame, intent.methodId === 'olv.contour.analytical'),
    );
    if (!permit.ok) {
      this._flashBlocked(srcBtn, product, permit.reasons, note);
      return { ok: false, reasons: permit.reasons };
    }

    if (product === 'pdf') {
      // The dialog is the feedback — no busy spinner; stash the permit + open it.
      this.host.openMapPdf(permit, intent);
      this._note(note, null);
      return { ok: true };
    }
    // geojson | dxf | svg | png → the gated file exporter, stamped self-describing.
    const fmt = product as ContourVectorFormat;
    void this._busy(srcBtn, note, () =>
      this.host.exportVector(fmt, {
        contourMethod: intent.methodTag,
        deliverablePurpose: intent.purpose,
        permit,
      }),
    );
    return { ok: true };
  }

  /**
   * Toggle the clicked button's busy state around an async export. Every
   * `ContourExportHost` method now rethrows after logging (R3 fix), so a
   * chunk-load or write failure lands here instead of vanishing behind a
   * silent revert: flash a visible "Export failed" state on the SAME button
   * the user pressed, matching the "Blocked" flash below and the sibling
   * export controls (ProfileWorkbench, MeasurePanel), announce it through the
   * app's one polite live region (a sighted-only button flash reaches nobody
   * not looking at that button), then restore it. The Studio's note line keeps
   * the reason in view after the flash. A run clears the line when it starts,
   * and again when it writes only if nothing else wrote to the line meanwhile.
   */
  private async _busy(btn: HTMLButtonElement, note: ContourExportNote | null, run: () => Promise<void>): Promise<void> {
    const label = btn.textContent ?? '';
    btn.disabled = true;
    btn.textContent = '…';
    const started = this._note(note, null);
    try {
      await run();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: contour export failed.', err);
      // A frame refusal (no honest lon/lat for this scan's datum) is not a
      // transient failure: name it and give the reason instead of "Try again".
      const refusal = err instanceof Error && err.name === 'GeoJsonFrameError' ? err.message : null;
      const title = btn.title;
      btn.textContent = refusal ? 'Export refused' : 'Export failed';
      if (refusal) btn.title = refusal;
      // Read the region off the pressed button's own document rather than the
      // global — keeps this testable with a fake button in a non-DOM
      // environment (no `document` global exists there) without changing what
      // ships in the browser, where `srcBtn` is always mounted.
      const doc = (btn as unknown as { ownerDocument?: Document }).ownerDocument;
      if (doc) announcePolite(refusal ? `Contour export refused. ${refusal}` : 'Contour export failed. Try again.', doc);
      this._note(note, refusal ? `Export refused. ${refusal}` : 'Export failed. Try again.');
      setTimeout(() => {
        btn.textContent = label;
        btn.title = title;
        btn.disabled = false;
      }, EXPORT_FAILED_FLASH_MS);
      return;
    }
    if (this._noteWrites === started) setContourExportNote(note, null);
    btn.disabled = false;
    btn.textContent = label;
  }

  /** Write the Studio note line, and count the write (see `_noteWrites`). */
  private _note(note: ContourExportNote | null, text: string | null): number {
    setContourExportNote(note, text);
    return ++this._noteWrites;
  }

  /**
   * Flash a "Blocked" state + log when the gate refuses. Defensive: the launcher
   * only exposes exports for exploratory / available states (which always mint a
   * granted permit), so a block here signals an inconsistent state rather than
   * silently doing nothing (which would read as a broken button).
   */
  private _flashBlocked(
    btn: HTMLButtonElement,
    product: ContourStudioExportProduct,
    reasons: readonly string[],
    note: ContourExportNote | null,
  ): void {
    // eslint-disable-next-line no-console
    console.warn(
      `OpenLiDARViewer: contour ${product} export blocked by the evidence gate — ${reasons.join(' ')}`,
    );
    // Say why, not only that: the first reason goes to the polite live region,
    // so the refusal is heard and not just a word flashed on one button.
    const doc = (btn as unknown as { ownerDocument?: Document }).ownerDocument;
    if (doc && reasons.length > 0) announcePolite(`Export blocked. ${reasons[0]}`, doc);
    // And in view under the exports once the flash ends.
    this._note(note, reasons.length > 0 ? `Export blocked. ${reasons[0]}` : null);
    const restore = btn.textContent ?? '';
    btn.textContent = 'Blocked';
    btn.disabled = true;
    // Global setTimeout (not window.*) so the adapter is also unit-testable in a
    // non-DOM environment; it resolves to the same timer in the browser.
    setTimeout(() => {
      btn.textContent = restore;
      btn.disabled = false;
    }, BLOCKED_FLASH_MS);
  }
}
