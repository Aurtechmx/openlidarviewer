/**
 * exportActions.ts
 *
 * Snapshot, view link, the session file, the PDF report, opening a scan (from
 * the device, a URL or the public dataset list), the export health check and
 * the integrity-report verifier. The verifier chunk loads on demand.
 */
import { pickerAccept } from '../../ui/pickerAccept';
import { scanRequired, type Action } from '../../ui/actionRegistry';
import { buildExportHealth, type ScanStoryInputs } from '../../intelligence/scanStory';
import { renderExportHealthPanel } from '../../ui/scanStoryViews';
import { openModal } from '../../ui/Modal';
import { el } from '../../ui/dom';
import { loadReportVerifier } from '../../lazyChunks';
import { SAVE_SESSION_HINT, VIEW_LINK_FILE_ONLY, actionTitle } from '../../ui/actionDescriptors';
import { runWithRetry, type LazyLoadToast } from '../lazySurfaceLoad';

export interface ExportActionDeps {
  /**
   * Save the current view as a PNG, and copy a link back to it. The tool dock
   * is otherwise the ONLY route to either: neither carries a shortcut, so
   * without these the palette cannot reach them and demoting them out of the
   * dock would leave them unreachable.
   */
  saveSnapshot: () => void | Promise<void>;
  copyShareLink: () => void | Promise<unknown>;
  /** True while Copy view link is off on the tool dock (a streamed scan is the scene). */
  shareBlocked?: () => boolean;
  /** Write the .olvsession file, as the Measurements panel's Save session does. */
  exportSession: () => unknown;
  /** Open a picked file through the one file router, so a session or a scan lands the same way as a drop. */
  handleFile: (file: File) => unknown;
  /** Open the device file picker the empty state and "+ Add dataset" use. */
  openScan: () => void;
  /**
   * Show the start screen's Open from URL field or public dataset picker, or
   * that picker with its area search open:
   * focused there when the start screen is up, else in a dialog.
   */
  openStartControl: (kind: 'url' | 'catalog' | 'area') => void;
  /** The PDF report with the default template, as the Export panel runs it. */
  exportReport: () => void | Promise<void>;
  /** List the tiles of a local .vpc index and open one of them. */
  openTileIndex?: () => unknown;
  /** Choose findings, views and files, preview them, and write a review package. */
  createReviewPackage?: () => unknown;
  /** Select ground returns one per grid cell from the scan's file, preview, and save. */
  exportGroundPoints?: () => unknown;
  /** Choose findings and a zone summary, preview a page for each, and save one PDF. */
  reportSeries?: () => unknown;
  buildCurrentStoryInputs: () => ScanStoryInputs;
  /** Where a failed verifier load shows, with a Try again action. */
  showLassoToast: LazyLoadToast['show'];
  hasScan?: () => boolean;
}

/** A hidden file input for one pick; `cancel` and `change` both remove it. */
function pickFile(accept: string, onFile: (file: File) => void): void {
  const input = el('input', { className: 'olv-hidden' });
  input.type = 'file';
  input.accept = pickerAccept(accept);
  // A dismissed picker fires `cancel` and no `change`.
  input.addEventListener('cancel', () => input.remove());
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.remove();
    if (file) onFile(file);
  });
  document.body.append(input);
  input.click();
}

export function contributeExportActions(deps: ExportActionDeps): Action[] {
  const actions: Action[] = [];
  actions.push(
    {
      id: 'scan.open',
      title: actionTitle('scan.open'),
      section: 'Data',
      hint: 'Open a point cloud from this device.',
      keywords: ['open', 'scan', 'file', 'load', 'import', 'las', 'laz', 'e57', 'ply', 'add dataset'],
      run: () => {
        deps.openScan();
      },
    },
    {
      id: 'open.url',
      title: actionTitle('open.url'),
      section: 'Data',
      hint: 'Stream a COPC, EPT or 3D Tiles dataset from a URL.',
      keywords: ['open', 'url', 'link', 'stream', 'remote', 'copc', 'ept', 'tileset', '3d tiles'],
      run: () => {
        deps.openStartControl('url');
      },
    },
    {
      id: 'open.catalog',
      title: actionTitle('open.catalog'),
      section: 'Data',
      hint: 'Stream a verified public LiDAR dataset.',
      keywords: ['open', 'public', 'dataset', 'catalog', 'catalogue', 'sample', 'lidar', 'location', 'stream'],
      run: () => {
        deps.openStartControl('catalog');
      },
    },
    {
      id: 'catalog.searchBoundary',
      title: actionTitle('catalog.searchBoundary'),
      section: 'Data',
      hint: 'Search US 3DEP survey tiles by an outline from a GeoJSON file or a drawn area, and by date.',
      keywords: ['find', 'survey', 'surveys', 'search', 'area', 'boundary', 'polygon', 'geojson', 'date', 'stac', 'catalog', 'catalogue', '3dep', 'usgs', 'planetary computer', 'lidar'],
      run: () => {
        deps.openStartControl('area');
      },
    },
    {
      id: 'open.tileIndex',
      get unavailable() { return deps.openTileIndex ? undefined : 'Not available in this build.'; },
      title: actionTitle('open.tileIndex'),
      section: 'Data',
      hint: 'List the tiles of a .vpc index from their headers, and open one.',
      keywords: ['open', 'tile', 'tiles', 'index', 'vpc', 'virtual point cloud', 'catalog', 'mosaic', 'folder', 'las', 'laz', 'copc'],
      run: () => {
        void deps.openTileIndex?.();
      },
    },
    {
      id: 'session.open',
      title: actionTitle('session.open'),
      section: 'Data',
      hint: 'Open a saved .olvsession beside the same scan file.',
      keywords: ['open', 'session', 'olvsession', 'restore', 'load', 'import', 'measurements', 'annotations', 'views'],
      run: () => {
        pickFile('.olvsession,application/json', (file) => void deps.handleFile(file));
      },
    },
    {
      id: 'session.export',
      title: actionTitle('session.export'),
      section: 'Export',
      hint: SAVE_SESSION_HINT,
      keywords: ['save', 'session', 'olvsession', 'export', 'measurements', 'annotations', 'views', 'json'],
      run: () => {
        void deps.exportSession();
      },
    },
    {
      id: 'review.create',
      get unavailable() { return deps.createReviewPackage ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      title: actionTitle('review.create'),
      section: 'Export',
      hint: 'Package findings, saved views, the report and files for someone to review.',
      keywords: ['review', 'package', 'olvreview', 'share', 'send', 'findings', 'zip', 'deliverable'],
      run: () => {
        void deps.createReviewPackage?.();
      },
    },
    {
      id: 'export.reportSeries',
      get unavailable() { return deps.reportSeries ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      title: actionTitle('export.reportSeries'),
      section: 'Export',
      hint: 'One PDF with a page for each chosen finding or zone summary, previewed before it is saved.',
      keywords: ['report', 'series', 'pdf', 'findings', 'annotations', 'map', 'sheet', 'atlas', 'pages', 'zone', 'print'],
      run: () => {
        void deps.reportSeries?.();
      },
    },
    {
      id: 'export.groundPoints',
      get unavailable() { return deps.exportGroundPoints ? scanRequired(deps.hasScan) : 'Not available in this build.'; },
      title: 'Export ground points',
      section: 'Export',
      hint: 'Select ground returns one per grid cell and save them as CSV with metadata.',
      keywords: ['ground', 'points', 'csv', 'grid', 'thin', 'sample', 'export', 'class 2', 'terrain', 'open data'],
      run: () => {
        void deps.exportGroundPoints?.();
      },
    },
    {
      id: 'review.open',
      title: actionTitle('review.open'),
      section: 'Data',
      hint: 'Open an .olvreview package to read its report and findings.',
      keywords: ['review', 'package', 'olvreview', 'open', 'findings', 'report'],
      run: () => {
        pickFile('.olvreview,application/zip', (file) => void deps.handleFile(file));
      },
    },
    {
      id: 'report.pdf',
      title: actionTitle('report.pdf'),
      section: 'Export',
      hint: 'Write the scan report as a PDF with the default template.',
      keywords: ['report', 'pdf', 'export', 'document', 'summary', 'deliverable'],
      run: () => {
        void deps.exportReport();
      },
    },
    {
      id: 'tool.snapshot',
      get unavailable() { return scanRequired(deps.hasScan); },
      title: actionTitle('tool.snapshot'),
      section: 'Export',
      hint: 'Write the current view to a PNG, with the scan and scale recorded on it.',
      keywords: ['snapshot', 'screenshot', 'png', 'image', 'capture', 'save view'],
      run: () => {
        void deps.saveSnapshot();
      },
    },
    {
      id: 'tool.share',
      get unavailable() { return deps.shareBlocked?.() ? VIEW_LINK_FILE_ONLY : undefined; },
      title: actionTitle('tool.share'),
      section: 'Export',
      hint: 'Copy a link that reopens this camera position and appearance.',
      keywords: ['share', 'link', 'copy', 'url', 'view', 'permalink'],
      run: () => {
        if (deps.shareBlocked?.()) { deps.showLassoToast(VIEW_LINK_FILE_ONLY); return; }
        void deps.copyShareLink();
      },
    },
    {
      id: 'export.health',
      title: 'Export health check',
      section: 'Export',
      hint: 'Check the export before it leaves the app: scope, classification, CRS, datum, density, readiness.',
      keywords: ['export', 'health', 'check', 'hand-off', 'ready', 'before export'],
      run: () => {
        if (deps.hasScan?.() === false) { deps.showLassoToast('No scan open. Open a scan to check it.'); return; }
        openModal({ title: 'Export health check', body: renderExportHealthPanel(buildExportHealth(deps.buildCurrentStoryInputs())) });
      },
    },
    {
      id: 'report.verify',
      title: 'Verify report with verification checksum…',
      section: 'Export',
      hint: 'Check that the verification checksum (a SHA-256 digest) in a report JSON still matches its contents.',
      keywords: ['verify integrity report', 'integrity', 'digest', 'checksum', 'tamper', 'check', 'sha', 'validate', 'verify'],
      run: () => {
        // A failed chunk reaches the shared lazy-load toast, whose Try again verifies the same file.
        pickFile('.json,application/json', (file) =>
          runWithRetry({ show: deps.showLassoToast }, () => loadReportVerifier().then(({ verifyAndShow }) => verifyAndShow(file)), 'report verifier'));
      },
    },
  );
  return actions;
}
