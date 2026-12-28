/**
 * workspaceShell.ts
 *
 * Builds the desktop left rail and the phone sheet around the live panels, and
 * owns the route that decides which of them shows. Moved out of `main.ts`
 * unchanged in behaviour: panels are re-parented, never recreated, and the
 * rail keeps `#olv-left-panels` so the collapse chrome and clearance vars still
 * find it.
 *
 * The Tools mode is one task at a time: its home is the tool launcher, and
 * each scene tool (Measure, Annotate, Clip) is a page that shows only its own
 * panel under a task header. The route is presentation only; see
 * `workspaceRouter.ts`. On a phone the four mode hosts move into the bottom
 * sheet's tabs whole, so the phone shows the same homes and pages.
 *
 * The Analyse mode works the same way: its home lists the analyses with their
 * status, and Terrain, Contours (under Terrain) and Objects & Space are pages.
 * See `analyseWorkspace.ts`.
 */

import { settle } from '../settle';
import { DesktopWorkspace, type WorkspaceMode } from '../../ui/workspace/DesktopWorkspace';
import { MobileSheet, modeForSheetTab, sheetTabForMode } from '../../ui/MobileSheet';
import { MOBILE_LAYOUT_QUERY } from '../../ui/isMobileDevice';
import {
  wireMeasureBarClearance,
  wireDockClearance,
  wireRailToggle,
  containPanelWheel,
  appToast,
  RAIL_CHEVRON_LEFT,
  RAIL_CHEVRON_RIGHT,
} from '../../ui/panelChrome';
import { createRailIntent, createWorkspaceRouter, type WorkspacePage, type WorkspaceRouter } from './workspaceRouter';
import { createAnalyseWorkspace, type AnalyseHostPanel, type AnalysePage, type AnalyseStudio } from './analyseWorkspace';
import { createDataHome } from './dataHome';
import { mountStateStrip, type StateStripCrs } from '../stateStrip/stateStripMount';
import { classSharesNote } from '../streamBesideText';
import { mountResultsShelf, type ResultsShelfSources, type ShelfExportPanel, type ShelfTerrainPanel } from '../results/resultsShelfMount';
import { bindFullFile } from '../fullFileActions';
import { mountLocationBar } from '../../ui/locationBar';
import { decorateViewRail } from './viewRail';
import { createOverlaySwitches } from '../../ui/OverlaySwitches';
import { overlayRegistry } from '../overlayRegistry';
import { createModeHome, type ModeHome } from './modeHome';
import { activeToolPage, toolRowState } from './toolHomeState';
import { sessionLog, SESSION_LOG_OPEN_EVENT } from '../sessionLog/sessionLog';
import { installSessionLogRecorder } from '../sessionLog/sessionLogRecorder';
import { mountSessionLogPage, openSessionLogDialog, type SessionLogPage } from '../sessionLog/sessionLogPage';
import type { MobileTab } from '../../ui/MobileSheet';
import { revealLeftRail, revealSection, toolPageReveal } from './railReveal';
import { createFocusMode, FOCUS_MODE_TOGGLE_EVENT, type FocusMode } from './focusMode';
import { dialogOpen } from '../../ui/Modal';
import { el } from '../../ui/dom';

/** The scene tools that open a page in the Tools mode. */
export type ToolPage = 'measure' | 'annotate' | 'clip';

interface Panel {
  readonly element: HTMLElement;
}

export interface WorkspaceShellDeps {
  overlay: HTMLElement;
  addTeardown: (fn: () => void) => void;
  rightRail: HTMLElement;
  inspector: Panel & {
    readonly sheetToggle: HTMLElement;
    workspaceDataElements(): { layers: HTMLElement };
    sourceSummary(): string;
    sourceName?(): string;
    focusLayerHealth(): boolean;
    focusSource(): boolean;
    onSourceChange(fn: () => void): () => void;
    setRevealHost?(fn: ((target: HTMLElement) => void) | null): void;
  };
  classLegend: Panel & { presentCodes(): number[]; isSampled(): boolean; shareNote?(): string | null; classSummary(): { code: number; name: string; share: number; color: readonly [number, number, number] }[]; getVisibility?(): { hiddenCodes(): number[] }; classesProvenance?(): string; classesHandEdited?(): boolean; classesFrameStale?(): boolean; classifyOffer?(): { readonly kind: 'auto' | 'fill'; readonly label: string; run(): void } | null };
  annotation: HTMLElement;
  toolLauncher: HTMLElement;
  clip: HTMLElement;
  processStudio: HTMLElement;
  /** The mounted Process Studio whose verdicts the Analyse home lists. */
  studio: AnalyseStudio;
  /** Mount and show the Analyse panel, or the Object panel. Never runs anything. */
  showTerrain: () => Promise<unknown>;
  showObjects: () => Promise<unknown>;
  /** Run a command-palette action by id. */
  runAction: (id: string) => void;
  export: ShelfExportPanel;
  measureHint: HTMLElement;
  dock: HTMLElement;
  /** Overlay layers that paint above the rails, appended in this order. */
  overlayTail: readonly HTMLElement[];
  analysePanel: () => (Panel & AnalyseHostPanel & ShelfTerrainPanel) | null;
  objectPanel: () => Panel | null;
  measurePanel: () => (Panel & { openInWorkbench?(id: string): boolean; exportProfilePdf?(id: string): Promise<void> }) | null;
  setMeasureMountElement: (fn: (el: HTMLElement) => void) => void;
  hasScan: () => boolean;
  toast?: (message: string) => void;
  onModeChange: () => void;
  /** Every route change, after it is applied (the Clip page draws its box while it is open). */
  onRoute?: (route: { readonly mode: WorkspaceMode; readonly page: string | null }) => void;
  /** The owners the Results shelf reads. Absent: no shelf. */
  results?: ResultsShelfSources;
  /** Why a terrain run would read nothing (every open scan hidden or locked); null when a scan is shown and unlocked. */
  noShownScanReason?: () => string | null;
  /** The CRS service: the active scan's, for the session log. Absent: no strip. */
  crsService?: StateStripCrs;
  /** The CRS of the scan the state strip names: the open stream's own beside a loaded scan. Omitted: the service's. */
  stripCrs?: StateStripCrs;
}

export interface WorkspaceShell {
  readonly router: WorkspaceRouter;
  readonly mobileSheet: MobileSheet;
  /** Switch mode; the mode's remembered page comes back with it (not a tab click). */
  showMode(m: WorkspaceMode): void;
  /**
   * Open a scene tool's page in Tools. Focus follows to the task heading only
   * when it was already in the rail (a launcher click), never off the canvas.
   * On a phone the sheet drops to its head so the tool can be used; with
   * `reveal` it opens to half height instead, for a page the user asked to
   * read (a result card's Open details).
   */
  openToolPage(page: ToolPage, options?: { readonly reveal?: boolean }): void;
  /**
   * Open the Classes page for a classify run started elsewhere (the palette,
   * the Data tab, Process Studio), so its step line, Cancel and result are in
   * view. Nothing moves when the page is already showing.
   */
  openClassesPage(): void;
  /**
   * For a launcher row: when the tool's panel is already up (its tool on,
   * results placed, or the clip box, which has its own switch), reopen its page
   * and return true, so the row does not switch the tool off.
   */
  resumeToolPage(actionId: string): boolean;
  /** The state line of a tool's row on the Tools home: "On" while it owns the pointer, else null. */
  toolRowState(actionId: string): string | null;
  /** On a phone, lower the sheet to its head so the scene takes taps; nothing on desktop. */
  revealScene(): void;
  /** Re-apply the route and re-read the Results shelf's owners. */
  sync(): void;
  /** Re-read the Analyse home's rows, after a layer is shown, hidden, locked or unlocked. */
  refreshAnalyse(): void;
  /** How many Ready results the owners hold that are not measurements. */
  readyResultCount(): number;
  /** Re-evaluate the phone sheet and the rail's availability. */
  applyMobileSheet(): void;
  /** Focus mode: both rails and the secondary header chrome step aside. */
  readonly focus: FocusMode;
  /** Mount what an Analyse page needs, then show it. */
  openAnalysePage(page: AnalysePage): void;
  /** An explicit open outside the router: bring the left rail back for this press only. */
  revealRail(): void;
  mountAnalysePanel(el: HTMLElement): void;
  mountObjectPanel(el: HTMLElement): void;
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function mountWorkspaceShell(d: WorkspaceShellDeps): WorkspaceShell {
  // One Data/Tools/Analyse/Export mode visible at a time, re-hosting the live
  // panels. measure/analyse/object lazy-mount into their modes below.
  let router: WorkspaceRouter | null = null;
  let mobileSheet: MobileSheet | null = null;
  // Declared before the router, whose sync reads it.
  let mobileApplied = false;
  let refreshDataHome = (): void => {};
  // Set once the Session log is wired below; the router and `sync` call them earlier.
  let refreshLogPage = (): void => {};
  let syncLog = (): void => {};
  const workspace = new DesktopWorkspace({
    onModeChange: (m) => {
      // The dock's Analyse button reads pressed only while Analyse is the mode
      // shown with its panel up, so it never stays lit over another mode.
      const a = d.dock.querySelector<HTMLElement>('.olv-tool-analyse[aria-pressed]');
      if (a) {
        const p = d.analysePanel()?.element;
        const on = m === 'analyse' && !!p && p.style.display !== 'none' && !p.classList.contains('olv-hidden');
        a.classList.toggle('olv-tool-active', on);
        a.setAttribute('aria-pressed', String(on));
      }
      router?.sync();
      // A suggestion made for the previous task no longer applies once the user moves on.
      appToast().dismissSuggestion();
      mobileSheet?.select(sheetTabForMode(m));
      refreshDataHome();
      d.onModeChange();
    },
  });
  const pages: Partial<Record<string, WorkspacePage>> = {
    measure: { title: 'Measure', element: () => d.measurePanel()?.element },
    annotate: { title: 'Annotate', element: () => d.annotation },
    // The Clip page has its own switch and no tool to resume, so returning to
    // Tools lands back on it when it was the page left open.
    clip: { title: 'Clip box', element: () => d.clip, keepOnReturn: true },
  };
  // The Session log page's host is built now and filled on first open. The
  // palette reaches it through its registry action, so it has no Go to entry.
  const logHost = document.createElement('section');
  // Hidden until its page has loaded, so a remembered route never shows it empty.
  logHost.className = 'olv-session-log-host olv-hidden';
  logHost.setAttribute('aria-label', 'Session log');
  const dataPages: Record<string, WorkspacePage> = {
    classes: { title: 'Classes', element: () => d.classLegend.element },
    'session-log': { title: 'Session log', element: () => logHost, palette: false },
  };
  // Keyed to the shared mobile-layout condition so JS and CSS agree.
  const mobileMql = typeof window.matchMedia === 'function' ? window.matchMedia(MOBILE_LAYOUT_QUERY) : null;
  const analyse = createAnalyseWorkspace({
    studio: d.studio,
    processStudio: d.processStudio,
    analysePanel: d.analysePanel,
    objectPanel: d.objectPanel,
    showTerrain: d.showTerrain,
    showObjects: d.showObjects,
    runAction: d.runAction,
    isMobile: () => mobileMql?.matches ?? false,
    hasScan: d.hasScan,
    noShownScanReason: d.noShownScanReason,
    // A lab opened on a phone raises a lowered sheet so its page is on screen.
    reveal: () => { if (mobileSheet && mobileSheet.getDetent() === 'peek' && mobileMql?.matches) mobileSheet.setDetent('half'); },
    // The Observatory needs declared scanner setups; unknown until a layer is active.
    hasStations: () => {
      const id = d.results?.scans.activeExportTargetId();
      const cloud = id ? d.results?.viewer.getCloud(id) : undefined;
      return cloud ? (cloud.acquisitionStations?.stations.length ?? 0) > 0 : undefined;
    },
  });
  const allPages = { work: pages as Record<string, WorkspacePage>, data: dataPages, analyse: analyse.pages };
  let modeHome: ModeHome | null = null;
  // Set once both rails are wired below; the router's sync reaches it earlier.
  let focus: FocusMode | null = null;
  let lastRoute = '';
  router = createWorkspaceRouter(workspace, allPages, storage(), () => {
    modeHome?.refresh(); refreshLogPage(); focus?.sync();
    const r = router?.route();
    if (!r) return;
    const key = `${r.mode}/${r.page ?? ''}`;
    // Arriving on the Clip page on a phone: half height, so its controls and the scene both show.
    if (key !== lastRoute && key === 'work/clip' && mobileApplied && mobileSheet?.getDetent() === 'full') mobileSheet.setDetent('half');
    // Arriving on the Contours page: full height, so Contour Studio's purpose, claim and Export share the screen.
    if (key !== lastRoute && key === 'analyse/contours' && mobileApplied && mobileSheet) mobileSheet.setDetent('full');
    lastRoute = key;
    d.onRoute?.(r);
  }, () => revealRail());
  analyse.attach(router);
  d.addTeardown(() => router?.dispose());
  const live = router;
  const shown = (n: HTMLElement | null | undefined): boolean => !!n && !n.classList.contains('olv-hidden') && n.style.display !== 'none';
  modeHome = createModeHome({
    router,
    pages: allPages,
    host: (m) => workspace.mode(m),
    open: (m, page) => {
      if (m === 'analyse') void analyse.open(page as AnalysePage);
      else if (m === 'data' && page === 'session-log') d.runAction('help.session-log');
      else if (m === 'work' && !shown(pages[page]?.element())) d.runAction(`tool.${page}`);
      else router?.navigate({ mode: m, page }, true);
    },
    stateOf: (m, page) => {
      if (m === 'work' && page === 'measure') {
        const n = d.results?.viewer.measure.getMeasurements().length ?? 0;
        return n ? `${n} measurement${n === 1 ? '' : 's'}` : null;
      }
      if (m === 'analyse') return analyse.home.querySelector(`.olv-ah-row[data-analysis="${page}"] .olv-ah-badge`)?.textContent ?? null;
      return null;
    },
    activePage: (m) => (m === 'work' ? activeToolPage(d.results?.viewer) : null),
  });
  // A tab that switches mode opens that mode's home, which offers the
  // remembered page back. Captured before the tab's own handler switches.
  workspace.element.addEventListener('click', (e) => {
    const m = (e.target as Element | null)?.closest?.<HTMLElement>('.olv-ws-tab')?.dataset.mode;
    if (m && m !== workspace.getMode()) router?.navigate({ mode: m as WorkspaceMode, page: returnPage(m as WorkspaceMode) });
  }, true);
  /** The page a mode tab returns to: one marked keepOnReturn that was still open when the mode was left, else home. */
  function returnPage(m: WorkspaceMode): string | null {
    const page = router?.showing(m) ?? null;
    const list = (allPages as Partial<Record<WorkspaceMode, Record<string, WorkspacePage>>>)[m];
    return page && list?.[page]?.keepOnReturn ? page : null;
  }
  const placeAnalyse = (): void => analyse.place(workspace.mode('analyse'));
  const leftPanels = workspace.element;
  const railIntent = createRailIntent(leftPanels);
  d.addTeardown(railIntent.dispose);
  // Data home = the live layer list (re-parented out of the Inspector, which
  // keeps updating it) + compact rows. The class legend is the Classes page;
  // Layer Health stays in the Inspector, which is per-scan.
  const dataEls = d.inspector.workspaceDataElements();
  const rightCollapsed = (): boolean => d.rightRail.classList.contains('olv-right-collapsed');
  // Created layers: the generated overlays' checkboxes, directly under the
  // Classes block on the Data home, shown with or without classes.
  const createdLayers = createOverlaySwitches(overlayRegistry);
  d.addTeardown(createdLayers.dispose);
  const dataHome = createDataHome({
    afterClasses: createdLayers.element,
    hasScan: d.hasScan,
    classRows: () => d.classLegend.classSummary(),
    classesSampled: () => d.classLegend.isSampled(),
    classShareNote: d.classLegend.shareNote ? () => classSharesNote(d.classLegend.shareNote?.() ?? null, d.inspector.sourceName?.(), d.results?.viewer.streamingCloud?.name) : undefined,
    classesProvenance: () => d.classLegend.classesProvenance?.() ?? 'source',
    classesHandEdited: () => d.classLegend.classesHandEdited?.() ?? false,
    classesFrameStale: () => d.classLegend.classesFrameStale?.() ?? false,
    classifyOffer: () => d.classLegend.classifyOffer?.() ?? null,
    storage: storage(),
    sourceSummary: () => d.inspector.sourceSummary(),
    sourceName: () => d.inspector.sourceName?.() ?? '',
    inspectorCollapsed: rightCollapsed,
    openClasses: () => router?.navigate({ mode: 'data', page: 'classes' }, true),
    openSource: () => { d.inspector.focusSource(); },
    openLayerHealth: () => { if (!d.inspector.focusLayerHealth()) d.inspector.focusSource(); },
    // The empty state's own open control, so both paths share the approval gate.
    openFile: () => document.querySelector<HTMLButtonElement>('.olv-open-btn')?.click(),
  });
  refreshDataHome = dataHome.refresh;
  d.addTeardown(d.inspector.onSourceChange(dataHome.refresh));
  decorateViewRail(d.inspector.element);
  const workspacePanels = {
    dataLayers: dataEls.layers,
    dataHome: dataHome.element,
    classLegend: d.classLegend.element,
    annotation: d.annotation,
    toolLauncher: d.toolLauncher,
    clip: d.clip,
    analyseHome: analyse.home,
    export: d.export.element,
  };
  workspace.layoutDesktop(workspacePanels);
  workspace.mountInMode('data', logHost);
  placeAnalyse();
  d.export.element.classList.remove('olv-collapsed'); // one mode at a time, from first build
  d.overlay.append(leftPanels);
  d.addTeardown(() => workspace.dispose());
  // Wheel ownership: a wheel over a panel scrolls the panel and never reaches
  // the camera (passive, never preventDefault).
  containPanelWheel(leftPanels);
  containPanelWheel(d.rightRail);
  // Push the column below the measure toolbar whenever it is visible; see
  // wireMeasureBarClearance for why this is measured, not static CSS.
  d.addTeardown(wireMeasureBarClearance(d.measureHint, leftPanels));
  d.addTeardown(wireMeasureBarClearance(d.measureHint, d.rightRail));
  // Keep the column above the real dock height, and add the one-tap rail collapse.
  d.addTeardown(wireDockClearance(d.dock, leftPanels));
  const leftRail = wireRailToggle({
    overlay: d.overlay,
    panels: [leftPanels],
    tabClass: 'olv-rail-tab',
    chevron: RAIL_CHEVRON_LEFT,
    collapsedClass: 'olv-rail-collapsed',
    storageKey: 'olv.leftRail.collapsed',
    ariaControls: 'olv-left-panels',
  });
  d.addTeardown(leftRail);
  const revealRail = (): void => revealLeftRail({ mobile: () => mobileApplied, focus: () => focus, left: leftRail });
  // One grabber collapses the whole right context rail (Streaming + Inspector),
  // under the Inspector's persisted collapse key.
  const rightRailToggle = wireRailToggle({
    overlay: d.overlay,
    panels: [d.rightRail],
    tabClass: 'olv-right-rail-tab',
    chevron: RAIL_CHEVRON_RIGHT,
    collapsedClass: 'olv-right-collapsed',
    storageKey: 'olv.rightRail.inspector.collapsed',
    ariaControls: 'olv-right-rail',
    label: 'View',
    narrowCollapsed: true,
  });
  d.addTeardown(rightRailToggle);
  d.overlay.append(...d.overlayTail);
  const focusMode = mountFocusMode(d, leftRail, rightRailToggle, () => live.route(), () => !mobileApplied && d.hasScan());
  focus = focusMode;

  // Phone bottom sheet: the same four modes plus View (the Inspector). The
  // desktop mode hosts themselves are re-parented into the sheet's slots, so a
  // phone tab shows exactly the home or task page the router has for that mode.
  // One route model, two presentations; panels never leave their mode host.
  const sheet = new MobileSheet({
    initialTab: sheetTabForMode(workspace.getMode()),
    onTabChange: (tab) => {
      const m = modeForSheetTab(tab);
      if (m) router?.navigate({ mode: m, page: returnPage(m) }); // the mode's home (with Continue), or the page kept open
    },
  });
  mobileSheet = sheet;
  // Every Inspector deep link passes here, so its section is on screen before it is scrolled to.
  d.inspector.setRevealHost?.((target) => revealSection({
    mobile: () => mobileApplied, focus: () => focus, left: leftRail, right: rightRailToggle, rightRail: d.rightRail,
    modeHost: (m) => workspace.mode(m), route: () => live.route(), navigate: (r) => live.navigate(r), selectTab: (tab) => sheet.setActive(tab as MobileTab),
  }, target));
  d.addTeardown(() => d.inspector.setRevealHost?.(null));
  d.overlay.append(sheet.element);
  const modes: readonly WorkspaceMode[] = ['data', 'work', 'analyse', 'output'];
  const wsBody = workspace.mode('data').parentElement as HTMLElement;

  const toMobileLayout = (): void => {
    sheet.slot('view').append(d.inspector.element);
    for (const m of modes) sheet.slot(m).append(workspace.mode(m));
    if (sheet.getActive() !== 'view') sheet.select(sheetTabForMode(workspace.getMode()));
    d.analysePanel()?.element.classList.remove('olv-collapsed');
    if (shelf) sheet.slot('data').prepend(shelf.element); // the Results row leads the Data tab
    d.export.element.classList.remove('olv-collapsed');
    // The now-empty left column would still capture touches over its band.
    leftPanels.classList.add('olv-hidden');
    d.inspector.sheetToggle.classList.add('olv-hidden');
    router?.sync();
  };
  const toDesktopLayout = (): void => {
    d.analysePanel()?.element.classList.remove('olv-collapsed');
    d.export.element.classList.remove('olv-collapsed');
    for (const m of modes) wsBody.append(workspace.mode(m));
    leftPanels.classList.remove('olv-hidden');
    d.inspector.sheetToggle.classList.remove('olv-hidden');
    d.rightRail.append(d.inspector.element);
    router?.sync();
    if (shelf) leftPanels.append(shelf.element);
  };

  // Results shelf: the rail's footer on desktop, a row atop the phone sheet's
  // Data tab. Placed by the two layout functions above. A route change selects
  // the matching sheet tab through the mode change.
  // A profile's Workbench control shows the Measure page, then opens the dock
  // the way the profile's own button does.
  const openWorkbench = (id: string): boolean => {
    const panel = d.measurePanel();
    if (!panel?.openInWorkbench || !shown(panel.element)) return false;
    router?.navigate({ mode: 'work', page: 'measure' });
    return panel.openInWorkbench(id);
  };
  // One profile's export, in the panel's own dialog.
  const exportProfile = (id: string): Promise<void> =>
    d.measurePanel()?.exportProfilePdf?.(id) ?? Promise.reject(new Error('The measurements panel is not mounted.'));
  const shelf = d.results ? mountResultsShelf(d.results, d.analysePanel, d.export, (route) => router?.navigate(route), d.runAction, openWorkbench, exportProfile, d.toast) : null;
  if (shelf) { leftPanels.append(shelf.element); d.addTeardown(() => shelf.dispose()); }

  // "Export all N points": per-layer facts through the Export panel, opened on the Output page.
  const exp = d.export;
  if (d.results && exp.fullFileFacts && exp.preselectFullResolution) {
    const scans = d.results.scans;
    bindFullFile({
      facts: (id) => exp.fullFileFacts!(id),
      activeId: () => scans.activeId ?? null,
      openExport: (id, refusal) => {
        router?.navigate({ mode: 'output', page: null });
        revealRail();
        exp.preselectFullResolution!(id, refusal);
      },
      reload: exp.reloadLayer ? (id, budget) => exp.reloadLayer!(id, budget) : undefined,
      notify: exp.notify ? (m) => exp.notify!(m) : undefined,
    });
    d.addTeardown(() => bindFullFile(null));
  }

  // The state strip: one row at the foot of the viewport, above the dock on a
  // phone. It reads the owners through its providers and only navigates.
  const results = d.results;
  const strip = d.crsService && results ? mountStateStrip({
    crs: d.stripCrs ?? d.crsService,
    streamingName: () => results.viewer.streamingCloud?.name,
    activeCloudName: () => results.scans.activeCloud?.()?.name,
    onActiveChange: (fn) => results.scans.onActiveChange(fn),
    studio: d.studio,
    results: shelf?.index ?? null,
    hasScan: d.hasScan,
    open: (item) => {
      if (item === 'processing' || item === 'review') { router?.navigate({ mode: 'analyse', page: null }, true); return; }
      if (item === 'clip') { router?.navigate({ mode: 'work', page: 'clip' }, true); return; }
      router?.navigate({ mode: 'data', page: null }, item === 'dataset');
      if (item === 'dataset') return;
      if (item === 'basis') d.inspector.focusLayerHealth() || d.inspector.focusSource();
      else d.inspector.focusSource();
    },
  }) : null;
  if (strip) { d.overlay.insertBefore(strip.element, d.dock); d.addTeardown(() => strip.dispose()); }

  // The Session log: recorded from the signals the owners already emit. With
  // a scan open it is a Data page; with none it shows in a dialog.
  const classLegend = d.classLegend;
  const recorder = installSessionLogRecorder({
    log: sessionLog,
    scans: results ? {
      clouds: () => results.viewer.clouds(),
      getCloud: (id) => results.viewer.getCloud(id) as { readonly name: string; readonly sourceFormat?: string } | undefined,
      get streamingCloud() { return results.viewer.streamingCloud ?? null; },
      onActiveChange: (fn) => results.scans.onActiveChange(fn),
      onLayersChange: (fn) => d.inspector.onSourceChange(fn),
      activeName: () => results.scans.activeCloud?.()?.name ?? results.viewer.streamingCloud?.name ?? null,
      stableIdFor: (id) => results.identity.stableIdFor(id),
    } : undefined,
    crs: d.crsService,
    results: shelf?.index ?? null,
    annotations: results ? () => results.viewer.annotate?.getSummaries() ?? [] : undefined,
    classLegend: classLegend.element,
    classFilter: classLegend.getVisibility
      ? { hidden: () => classLegend.getVisibility?.().hiddenCodes() ?? [], present: () => classLegend.presentCodes() }
      : undefined,
  });
  syncLog = () => recorder.sync();
  d.addTeardown(() => recorder.dispose());
  let logPage: SessionLogPage | null = null;
  d.addTeardown(() => logPage?.dispose());
  refreshLogPage = () => logPage?.refreshIfDirty();
  function openLogPage(): boolean {
    if (!router) return false;
    if (!d.hasScan()) {
      openSessionLogDialog(sessionLog, { version: __APP_VERSION__ });
      return true;
    }
    if (logPage) logPage.refresh();
    else logPage = mountSessionLogPage(logHost, sessionLog, { version: __APP_VERSION__ });
    logHost.classList.remove('olv-hidden');
    if (mobileApplied && sheet.getDetent() === 'peek') sheet.setDetent('half');
    router.navigate({ mode: 'data', page: 'session-log' }, true);
    return true;
  }
  const onOpenLog = (e: Event): void => {
    (e as CustomEvent<{ respond?: (p: Promise<boolean>) => void }>).detail?.respond?.(settle(openLogPage));
  };
  document.addEventListener(SESSION_LOG_OPEN_EVENT, onOpenLog);
  d.addTeardown(() => document.removeEventListener(SESSION_LOG_OPEN_EVENT, onOpenLog));

  let located = false;
  const applyMobileSheet = (): void => {
    const isMobile = mobileMql ? mobileMql.matches : false;
    if (isMobile !== mobileApplied) {
      if (isMobile) toMobileLayout();
      else toDesktopLayout();
      mobileApplied = isMobile;
    }
    // A closed scan or a phone layout ends Focus mode; the control follows.
    focus?.sync();
    focusButton(d.overlay)?.classList.toggle('olv-hidden', isMobile || !d.hasScan());
    // The sheet shows only on a phone WITH a scan; the tab strip only with a scan.
    sheet.setVisible(isMobile && d.hasScan());
    workspace.setAvailable(d.hasScan());
    if (!d.hasScan()) analyse.refresh(); // a closed scan ends its labs
    // The location bar arrives with the first scan (spec CE-1, section 3).
    if (d.hasScan() && !located) {
      located = true;
      d.addTeardown(mountLocationBar(router as WorkspaceRouter, allPages, d.runAction, analyse.open).dispose);
    }
    dataHome.refresh();
    strip?.refresh();
  };
  mobileMql?.addEventListener('change', applyMobileSheet);
  mobileMql?.addEventListener('change', placeAnalyse); // after the layout flip above
  d.addTeardown(() => {
    mobileMql?.removeEventListener('change', applyMobileSheet);
    mobileMql?.removeEventListener('change', placeAnalyse);
  });
  // Class counts and the rail collapse change outside any route; keep the rows current.
  if (typeof MutationObserver === 'function') {
    // A streamed scan changes the class counts once per node: one refresh per frame.
    let frame = 0;
    const mo = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; dataHome.refresh(); });
    });
    mo.observe(d.classLegend.element, { childList: true, subtree: true });
    mo.observe(d.rightRail, { attributes: true, attributeFilter: ['class'] });
    d.addTeardown(() => { mo.disconnect(); if (frame) cancelAnimationFrame(frame); });
  }
  applyMobileSheet();

  // Lazy panels mount into their mode host on either layout; on a phone that
  // host already sits in the sheet.
  d.setMeasureMountElement((el) => {
    workspace.mountInMode('work', el);
    router?.sync();
  });
  router.sync();

  return {
    router,
    mobileSheet: sheet,
    showMode: (m) => workspace.setMode(m),
    sync: () => { live.sync(); shelf?.refresh(); syncLog(); },
    refreshAnalyse: () => analyse.refresh(),
    readyResultCount: () => { shelf?.refresh(); return shelf?.index.entries().filter((e) => e.status === 'ready' && e.type !== 'measurement').length ?? 0; },
    toolRowState: (id) => toolRowState(id, d.results?.viewer),
    resumeToolPage: (id) => {
      const page = id.slice(5) as ToolPage;
      const node = id.startsWith('tool.') ? pages[page]?.element() : null;
      const up = !!node && !node.classList.contains('olv-hidden') && node.style.display !== 'none';
      if (up) { live.navigate({ mode: 'work', page }, railIntent.startedInRail()); revealRail(); }
      return up;
    },
    openClassesPage: () => {
      const r = live.route();
      if (r.mode !== 'data' || r.page !== 'classes') live.navigate({ mode: 'data', page: 'classes' }, true);
    },
    openToolPage: (page, options) => {
      live.navigate({ mode: 'work', page }, railIntent.startedInRail());
      if (!mobileApplied) {
        const act = toolPageReveal(page, options, leftRail.isCollapsed());
        if (act === 'reveal') revealRail();
        else if (act === 'note') d.toast?.(`${page === 'measure' ? 'Measure' : 'Annotate'} is on. Its page is in the hidden panel. Press Show panel to open it.`);
        return;
      }
      // Asked to read the page (a result card's Open details): bring it into
      // view at half height, with the scene still above it.
      if (options?.reveal) { sheet.revealResult('work', '.olv-ws-task-title'); return; }
      // A tool just started: on a phone, drop the sheet so the scene is free to
      // tap. The Tools tab keeps the page, so opening the sheet again shows it.
      // The Clip page opens at half height: its switch and the scene both show.
      sheet.setDetent(page === 'clip' ? 'half' : 'peek');
    },
    revealScene: () => { if (mobileApplied) sheet.setDetent('peek'); },
    applyMobileSheet,
    focus: focusMode,
    openAnalysePage: (page) => { void analyse.open(page); },
    revealRail,
    mountAnalysePanel: (el) => {
      el.classList.remove('olv-collapsed'); // constructs collapsed; hides its action
      workspace.mountInMode('analyse', el);
      placeAnalyse();
      shelf?.refresh(); // the index subscribes to the new panel's result signal
    },
    mountObjectPanel: (el) => {
      workspace.mountInMode('analyse', el);
      placeAnalyse();
    },
  };
}

const focusButton = (overlay: HTMLElement): HTMLButtonElement | null =>
  overlay.querySelector<HTMLButtonElement>('.olv-focus-toggle');

/** Escape belongs to an open dialog, popover, result focus or pointer lock first. */
function escapeClaimedElsewhere(): boolean {
  if (dialogOpen() || document.pointerLockElement) return true;
  return !!document.querySelector('[aria-haspopup][aria-expanded="true"], .olv-tool-more[aria-expanded="true"], .olv-result-focus:not(.olv-modal-closing)');
}

/**
 * Focus mode's control and its palette event. The control sits in the header's
 * right cluster, which stays in place while the rest of the header hides, so
 * the way out is always where the way in was.
 */
function mountFocusMode(
  d: WorkspaceShellDeps,
  left: Parameters<typeof createFocusMode>[0]['left'],
  right: Parameters<typeof createFocusMode>[0]['right'],
  route: () => { mode: string; page: string | null },
  available: () => boolean,
): FocusMode {
  const button = el('button', { className: 'olv-focus-toggle olv-hidden', text: 'Focus', tip: 'Hide both side panels and the header links to give the scan the screen. Esc or this button brings them back.' });
  button.type = 'button';
  const label = (on: boolean): void => {
    button.textContent = on ? 'Exit focus' : 'Focus';
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', on ? 'Exit focus mode' : 'Focus mode');
  };
  label(false);
  const focus = createFocusMode({
    root: d.overlay,
    left,
    right,
    route,
    available,
    escapeBlocked: escapeClaimedElsewhere,
    onChange: label,
  });
  const onClick = (): void => { focus.toggle(); };
  button.addEventListener('click', onClick);
  const header = d.overlay.querySelector<HTMLElement>('.olv-topbar-right');
  if (header) header.prepend(button);
  else d.overlay.append(button);
  const onToggle = (): void => {
    const wasOn = focus.isActive();
    // Nothing to collapse on a phone or before a scan: say so, not silence.
    if (!focus.toggle() && !wasOn) appToast().show('Focus mode needs a scan open on a wider screen. On a phone, lower the sheet to see the scan.');
  };
  document.addEventListener(FOCUS_MODE_TOGGLE_EVENT, onToggle);
  d.addTeardown(() => {
    document.removeEventListener(FOCUS_MODE_TOGGLE_EVENT, onToggle);
    button.removeEventListener('click', onClick);
    focus.dispose();
    button.remove();
  });
  return focus;
}
