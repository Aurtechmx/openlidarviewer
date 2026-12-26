/**
 * profileWorkbenchRuntime.ts
 *
 * Everything the docked Profile Workbench needs, assembled: the stage adapter
 * that decides where a dock goes and how much of the scene it takes, the
 * launcher that owns one dock at a time, and the presenter that fills it.
 *
 * WHY IT IS ASSEMBLED HERE AND NOT IN THE MOUNT. `measurePanelMount.ts` is
 * statically imported by the startup shell, and this assembly reaches the
 * colour pass, the fit and the Canvas 2D renderer — through `profileAxes`, it
 * reaches `profileSummary`, which the shell-isolation guard forbids in the
 * index chunk. Holding the assembly behind a dynamic import keeps the shell
 * carrying a thunk instead of a plot renderer, and nothing here runs until a
 * profile's Expand control is pressed.
 *
 * Structural on the way in: the viewer arrives as a pair of accessors rather
 * than as a `Viewer`, so the runtime can be built against plain objects.
 */

import { createProfileWorkbenchLauncher } from './profileWorkbenchLauncher';
import {
  beginReturnsSection,
  exportProfileReturns,
  finishReturnsSection,
  ProfileReturnsRefusal,
  type ProfileReturnsPorts,
  type ProfileReturnsSnapshot,
} from './profileReturnsExport';
import { watchComparison, type ComparisonWatch } from './groundComparisonWatch';
import { createStageProfileWorkbench } from './profileWorkbenchStage';
import {
  exportProfileSectionImagePng,
  presentWorkbenchSection,
} from './profileWorkbenchSection';
import { loadProfileWorkbench, loadGroundComparison, loadProfileFileRead, loadProfileSightline } from '../lazyChunks';
import { ProfileLinkOverlay } from '../render/ProfileLinkOverlay';
import { ProfileCorridorOverlay } from '../render/ProfileCorridorOverlay';
import type { ProfileCorridorOutline } from '../render/measure/profileCorridorOutline';
import {
  rawFilterRequestForScope,
  type ProfileRawFilterRequest,
  type ProfileRawScope,
} from '../render/measure/profileRawFilter';
import { isUsSurveyFoot } from '../render/measure/format';
import { focusPoseOnPoint } from '../render/measure/profilePointLink';
import { profileExportFileName } from '../render/measure/profileSummary';

import type { FileReadPorts } from './profileFileRead';
import type { ProfileWorkbenchLauncher } from './profileWorkbenchLauncher';
import type { ProfileWorkbenchHandle } from '../ui/ProfileWorkbench';
import type { GroundComparison } from '../render/measure/groundComparisonDisplay';
import type { Sightline, SightlineUnits } from '../render/measure/profileSightlineDisplay';
import type { SightlineForm } from '../ui/profileSightlineForm';
import type { WorkbenchSectionPlot, WorkbenchSectionScene } from './profileWorkbenchSection';
import type { ProfileLinkOverlayHost } from '../render/ProfileLinkOverlay';
import type { ProfileCameraPose } from '../render/measure/profilePointLink';

/** Why an export of a section read before its line or corridor changed is refused. */
const STALE_EXPORT_REFUSAL = 'Not exported: the line or corridor changed after this section was read. Re-read the section, then export.';

type SectionGeometry = ReturnType<WorkbenchSectionScene['profile']>;

/** The line or corridor a dock was read along is not the one the profile has now. */
function geometryChanged(read: NonNullable<SectionGeometry>, now: NonNullable<SectionGeometry>): boolean {
  const same = (p: readonly number[], q: readonly number[]): boolean => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
  return !same(read.a, now.a) || !same(read.b, now.b) || read.corridorWidth !== now.corridorWidth;
}

/**
 * A UTC timestamp for the exported PNG's caption, in the same deterministic
 * shape the profile PDF prints (`YYYY-MM-DD HH:MM UTC`). Read once, at the
 * export boundary — the compose never reads a clock of its own.
 */
function sectionImageStamp(): string {
  return `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export interface ProfileWorkbenchRuntimeDeps {
  /** The stage the dock shares its box with. */
  stage: { root: HTMLElement };
  /** The live scene, read at open time so a dock is a snapshot of that moment. */
  scene: WorkbenchSectionScene;
  /**
   * Scene membership for the 3D mark — `viewer.derivedLayerHost()`.
   *
   * Held here rather than on the scene because building the mark needs three,
   * and this module is the first one on the path that is already behind a
   * dynamic import. Absent leaves the link 2D only.
   */
  markerHost?: () => ProfileLinkOverlayHost;
  /**
   * Read and write the camera, for the deliberate focus action on a CLICKED
   * selection. Absent means the workbench simply has no focus action; nothing
   * else changes, and no hover has a path here either way.
   */
  camera?: {
    pose(): ProfileCameraPose;
    apply(pose: { position: [number, number, number]; target: [number, number, number] }): void;
  };
  /**
   * Commit a new name for the measurement a dock is plotting.
   *
   * Wired to the SAME `renameMeasurement` the Measurements panel's name field
   * calls, so the dock's title is a view of the measurement's name rather than
   * a second name kept beside it. Absent leaves the title a caption.
   */
  rename?: (id: string, name: string) => void;
  /**
   * Build the profile PDF for one measurement.
   *
   * Handed in as the Measurements panel's own export, not rebuilt here. The
   * sheet states its read scope and the classification basis of its heights,
   * and a second assembly of the builder's inputs is precisely how a sheet
   * comes to state neither. Absent means the dock renders no export control.
   */
  exportPdf?: (id: string) => Promise<void>;
  /** The base name of the scan a profile was measured on, for the PNG's file name; null or absent when unknown. */
  scanBaseName?: (id: string) => string | null;
  /** The profile's name now, so a rename made after the dock opened reaches the PNG. Absent or null keeps the opening name. */
  currentName?: (id: string) => string | null;
  /** What the returns export reads. Absent means the dock renders no returns control. */
  returns?: ProfileReturnsPorts;
  /** Where a corridor read from the file is held and drawn from. Needs `returns`; absent renders no control for it. */
  fileRead?: Omit<FileReadPorts, 'returns'>;
  /** Say something after the dock it concerns is gone. */
  notify?: (text: string) => void;
  /**
   * Told about a rejected panel chunk, or a fill that threw. Defaults to a
   * console record: the user already has the focus view, so nothing about the
   * failure is otherwise visible in the app.
   */
  onLoadFailure?: (error: unknown) => void;
  /** The window is too narrow to dock. */
  onCannotDock?: () => void;
  /** The dock closed itself (its Close button or Esc). */
  onClosed?: () => void;
}

/**
 * Build the launcher the Measurements panel's Expand control drives.
 *
 * One per mount: the launcher is what makes a second Expand replace the dock
 * the first one left rather than stack on it, so the caller must hold on to
 * this rather than build a new one per press.
 */
export function createProfileWorkbenchRuntime(
  deps: ProfileWorkbenchRuntimeDeps,
): ProfileWorkbenchLauncher {
  // ONE overlay for the runtime, built on first use and reused by every dock.
  // A per-dock overlay would need the launcher to remember to dispose the
  // previous one, which is exactly the "stale mark left in the scene" bug.
  let overlay: ProfileLinkOverlay | null = null;
  // The sample-corridor outline: one overlay for the runtime, and a visibility
  // flag the dock's toggle drives. The section presenter supplies the latest
  // outline (`markSampleCorridor`); the flag decides whether it is drawn, so
  // toggling never re-runs the section walk.
  let corridorOverlay: ProfileCorridorOverlay | null = null;
  let corridorVisible = false;
  let lastCorridorOutline: ProfileCorridorOutline | null = null;
  const markerHost = deps.markerHost;
  const camera = deps.camera;

  const scene: WorkbenchSectionScene = {
    ...deps.scene,
    fileReadOffered: () => {
      const s = (deps.fileRead && deps.returns?.streamed?.()) || null;
      return s?.cloud.kind === 'copc' && s.statics === 0 && s.decoder !== null && deps.returns?.metresPerUnit() != null;
    },
    classOf: (layerId) => live?.returns?.classOf(layerId) ?? 'unknown',
    ...(markerHost
      ? {
          markLinkedReturn: (marker): void => {
            if (!marker) {
              overlay?.show(null);
              return;
            }
            overlay ??= new ProfileLinkOverlay(markerHost());
            overlay.show({ position: marker.position, mode: marker.mode, size: marker.size });
          },
          markSampleCorridor: (outline): void => {
            lastCorridorOutline = outline;
            // The overlay is built on the first time it is actually shown, not on
            // every section finish: a dock the user never turns the corridor on
            // for never touches the scene host at all.
            if (!corridorVisible) return;
            corridorOverlay ??= new ProfileCorridorOverlay(markerHost());
            corridorOverlay.show(outline);
          },
        }
      : {}),
    ...(camera
      ? {
          focusPoint: (position): void => {
            camera.apply(focusPoseOnPoint(camera.pose(), position));
          },
        }
      : {}),
  };

  // The plot the live dock is showing, captured when the presenter finishes so
  // the PNG export composes from the same state rather than re-extracting the
  // section. One dock at a time, so one slot: it is cleared when the dock's
  // presentation is released.
  // `returns` is fixed when the section finished and kept across a re-filter.
  let live: { plot: WorkbenchSectionPlot; name: string; returns: ProfileReturnsSnapshot | null } | null = null;
  const returns = deps.returns;

  // The live dock's raw-scatter re-filter, handed over when its plot is ready
  // and cleared when it is released. One dock at a time, so one slot.
  let setRawFilter: ((request: ProfileRawFilterRequest) => void) | null = null;
  // A scope picked before the plot was ready, applied once it is.
  let pendingScope: ProfileRawScope | null = null;
  // The scope the dock's selector stands at, for a section read again in place.
  let scopeNow: ProfileRawScope | null = null;
  // The live dock's comparison: its panel, how to draw one, and what cancels it.
  let panel: ProfileWorkbenchHandle | null = null;
  let setGround: ((comparison: GroundComparison | null) => void) | null = null;
  let refreshUnits: (() => void) | null = null;
  let setSightline: ((sightline: Sightline | null) => void) | null = null;
  let running: AbortController | null = null;
  let dockedId: string | null = null;
  // The line and corridor the live dock was read along, to tell when they change under it.
  let readAlong: SectionGeometry = null;
  const sectionStale = (id: string): boolean => {
    if (dockedId !== id || !readAlong) return false;
    const now = deps.scene.profile?.(id) ?? null;
    return now !== null && geometryChanged(readAlong, now);
  };
  // Watches the drawn comparison's inputs while one is drawn.
  let watch: ComparisonWatch | null = null;
  const stopWatch = (): void => {
    watch?.stop();
    watch = null;
  };

  /** Draw the comparison for the live dock, or say on the panel why not. True when it is drawn. */
  async function compareGround(ports: ProfileReturnsPorts, id: string): Promise<boolean> {
    const current = live;
    const handle = panel;
    const draw = setGround;
    if (!current?.returns || !handle || !draw) {
      handle?.setStatus('The section is still being read. Compare again when it has finished.', 'note');
      return false;
    }
    const job = new AbortController();
    running = job;
    handle.setStatus('Comparing ground methods along this line.');
    try {
      const { compareSectionGround, compareGroundInWorker, groundCompareStale } = await loadGroundComparison();
      const inputs = { id, section: current.plot.section, snapshot: current.returns };
      const comparison = await compareSectionGround(ports, {
        ...inputs, signal: job.signal, run: compareGroundInWorker,
        onProgress: (text) => { if (panel === handle && !job.signal.aborted) handle.setStatus(text); },
      });
      if (panel !== handle) return false;
      if (!comparison || job.signal.aborted) {
        handle.setStatus('Ground comparison cancelled.');
        return false;
      }
      draw(comparison);
      stopWatch();
      watch = watchComparison(() => groundCompareStale(ports, inputs), (why) => {
        watch = null;
        if (panel !== handle) return;
        draw(null);
        handle.setGroundCompared?.(false);
        handle.setStatus(`The ground comparison was taken down. ${why}`, 'note');
      });
      handle.setStatus('Both ground lines are drawn. The figures are in the details beside the plot.');
      return true;
    } catch (error) {
      if (panel !== handle) return false;
      if (!(error instanceof Error && error.name === 'GroundCompareRefusal')) throw error;
      handle.setStatus(error.message, 'note');
      return false;
    } finally {
      if (running === job) running = null;
    }
  }

  const fileRead: FileReadPorts | null = returns && deps.fileRead ? { returns, ...deps.fileRead } : null;
  let reading: AbortController | null = null;
  // Watches the read the profile is drawn from while one is held.
  let heldWatch: ComparisonWatch | null = null;
  // Reads the section of the live dock again in place, then states the line it is given.
  let sectionAgain: ((said: string, tone?: 'note') => void) | null = null;
  let saidWhenReady: readonly [text: string, tone?: 'note'] | null = null;

  /** Take the held read down, if there is one: the profile reads the loaded points again. */
  function letFileReadGo(): boolean {
    if (!heldWatch || !fileRead) return false;
    heldWatch.stop();
    heldWatch = null;
    fileRead.seam().dropFileRead();
    fileRead.measure().settleFileReads();
    return true;
  }

  /** Read the live dock's corridor from the file, or say on the panel why not. True when the profile is drawn from it. */
  async function readFromFile(ports: FileReadPorts, id: string): Promise<boolean> {
    const handle = panel;
    if (!handle) return false;
    if (!live) {
      handle.setStatus('The section is still being read. Read the file when it has finished.', 'note');
      return false;
    }
    const job = new AbortController();
    reading = job;
    handle.setStatus('Reading this corridor from the file.');
    try {
      const { readProfileFromFile, applyFileRead, fileReadStands } = await loadProfileFileRead();
      const held = await readProfileFromFile(ports, {
        id, signal: job.signal, onStatus: (text) => { if (panel === handle && !job.signal.aborted) handle.setStatus(text); },
      });
      // A dock closed or replaced since has no use for the answer.
      if (panel !== handle) return false;
      if (!held || job.signal.aborted) {
        handle.setStatus('Reading cancelled. The profile shows the loaded points.');
        return false;
      }
      if (!applyFileRead(ports, id, held)) {
        handle.setStatus('The profile could not be drawn from the returns read. It shows the loaded points.', 'note');
        return false;
      }
      heldWatch = watchComparison(() => (fileReadStands(ports, id, held) ? null : ''), () => {
        letFileReadGo();
        if (panel !== handle) return;
        handle.setFileRead?.(false);
        sectionAgain?.('The returns read from the file were let go: the line, the corridor, the coordinate system or the open scans changed. The profile shows the loaded points.', 'note');
      });
      sectionAgain?.('The chart, the stations, this section and every export of this profile use the returns read from the file.');
      return true;
    } catch (error) {
      if (panel !== handle) return false;
      if (!(error instanceof Error && error.name === 'FileReadRefusal')) throw error;
      handle.setStatus(error.message, 'note');
      return false;
    } finally {
      if (reading === job) reading = null;
    }
  }

  // The line of sight on the plot, kept when the section is read again along the same line.
  let drawnSightline: Sightline | null = null;
  // The live dock's line-of-sight panel, and the element it was last asked to fill.
  let sight: SightlineForm | null = null;
  let sightSlot: HTMLElement | null = null;
  const closeSightline = (): void => {
    sightSlot = null;
    sight?.dispose();
    sight = null;
  };

  /** Fill the panel once its module is here, unless it was closed first. */
  async function openSightline(slot: HTMLElement, id: string): Promise<void> {
    sightSlot = slot;
    slot.textContent = 'Loading.';
    try {
      const tool = await loadProfileSightline();
      if (sightSlot !== slot) return;
      const lineChanged = (): string | null => (sectionStale(id) ? 'The line or corridor changed after this section was read. Re-read the section, then check again.' : null);
      sight = tool.mountSightlineForm(slot, {
        refusal: () => lineChanged() ?? tool.sightlineRefusal(scene, id),
        run: async (choices, signal) => {
          const why = setSightline ? lineChanged() : 'The section is still being read. Check again when it has finished.';
          if (why) return { refusal: why };
          const answer = await tool.readSightline(scene, id, choices, signal, tool.traceVisibilityInWorker);
          return answer && 'sightline' in answer ? { ...answer, stale: () => lineChanged() ?? answer.stale() } : answer;
        },
        draw: (sightline) => {
          drawnSightline = sightline;
          setSightline?.(sightline);
        },
        units: (): SightlineUnits => ({ system: scene.unitSystem?.() ?? 'metric', foot: isUsSurveyFoot(scene.verticalScale().toMetres) ? 'us' : 'intl' }),
        watch: tool.watchComparison,
      });
    } catch (error) {
      console.error('OpenLiDARViewer: the line-of-sight tool failed to load.', error);
      if (sightSlot === slot) slot.textContent = 'The line-of-sight tool could not be loaded. Close it and open it again.';
    }
  }

  const launcher = createProfileWorkbenchLauncher({
    load: () => loadProfileWorkbench(),
    stage: createStageProfileWorkbench(deps.stage),
    ...(deps.rename ? { rename: deps.rename } : {}),
    ...(deps.exportPdf ? { exportPdf: deps.exportPdf } : {}),
    ...(markerHost
      ? {
          onToggleCorridor: (on: boolean): void => {
            corridorVisible = on;
            if (on) {
              corridorOverlay ??= new ProfileCorridorOverlay(markerHost());
              corridorOverlay.show(lastCorridorOutline);
            } else {
              corridorOverlay?.show(null);
            }
          },
        }
      : {}),
    exportImage: async (request) => {
      heldWatch?.check();
      if (sectionStale(request.id)) throw Object.assign(new Error(STALE_EXPORT_REFUSAL), { name: 'ProfileExportRefusal' });
      watch?.check();
      sight?.check();
      const current = live;
      if (!current) {
        throw Object.assign(new Error('The section is not ready to export yet.'), { name: 'ProfileExportRefusal' });
      }
      const name = deps.currentName?.(request.id) ?? request.name;
      // The clock is read HERE, at the app boundary, and handed to the compose
      // as a preformatted string, so the same section is the same pixels. Same
      // deterministic stamp shape the PDF sheet prints.
      await exportProfileSectionImagePng(current.plot, {
        name,
        generatedAt: sectionImageStamp(),
        fileName: profileExportFileName(deps.scanBaseName?.(request.id), name, 'png') ?? undefined,
      });
    },
    ...(returns
      ? {
          exportReturns: async (request, onProgress): Promise<string | null> => {
            heldWatch?.check();
            if (sectionStale(request.id)) throw new ProfileReturnsRefusal(STALE_EXPORT_REFUSAL);
            const handle = panel;
            watch?.check();
            const current = live;
            if (!current?.returns) throw new ProfileReturnsRefusal('The section is still being read. Export again when it has finished.');
            const saved = await exportProfileReturns(returns, {
              id: request.id,
              plot: current.plot,
              snapshot: current.returns,
              groundComparison: current.plot.groundComparison ?? null,
              groundStale: () => {
                watch?.check();
                return live?.plot.groundComparison === current.plot.groundComparison ? null : 'the ground comparison changed while the files were being made.';
              },
              // A re-filter replaces the plot over the same section; only a new
              // section or a closed dock cancels.
              cancelled: () => live?.returns !== current.returns,
              onProgress,
            });
            if (!saved && panel === handle) throw new ProfileReturnsRefusal('Not exported: the section was read again while the files were being made. Export again.');
            return saved?.message ?? null;
          },
        }
      : {}),
    ...(returns
      ? {
          onToggleGroundCompare: async (on, request): Promise<boolean> => {
            if (on) return compareGround(returns, request.id);
            if (running) running.abort();
            else {
              stopWatch();
              setGround?.(null);
            }
            return false;
          },
        }
      : {}),
    ...(fileRead
      ? {
          offersFileRead: () => returns?.streamed?.() != null,
          onToggleFileRead: async (on, request): Promise<boolean> => {
            if (on) return readFromFile(fileRead, request.id);
            if (reading) reading.abort();
            else if (letFileReadGo()) sectionAgain?.('The profile shows the loaded points.');
            return false;
          },
        }
      : {}),
    onToggleSightline: (slot, request): void => {
      if (slot) void openSightline(slot, request.id);
      else closeSightline();
    },
    onRawScope: (scope): void => {
      scopeNow = scope;
      if (setRawFilter) setRawFilter(rawFilterRequestForScope(scope));
      else pendingScope = scope;
    },
    present: (handle, request) => {
      panel = handle;
      dockedId = request.id;
      scopeNow = null;
      let pendingSight: Sightline | null = null;
      const start = (): (() => void) => {
        readAlong = deps.scene.profile?.(request.id) ?? null;
        const before = returns ? beginReturnsSection(returns, request.id) : null;
        return presentWorkbenchSection(handle, request.id, scene, {
          onReady: (plot) => {
            live = {
              plot,
              name: request.name,
              returns: live?.returns ?? (returns && before ? finishReturnsSection(returns, request.id, before, new Date().toISOString()) : null),
            };
            const scope = pendingScope;
            pendingScope = null;
            if (scope && setRawFilter) setRawFilter(rawFilterRequestForScope(scope)); // re-composes and comes back here with that plot
            const sightline = pendingSight;
            pendingSight = null;
            if (sightline) setSightline?.(sightline); // the same
            const said = saidWhenReady;
            saidWhenReady = null;
            if (said) handle.setStatus(...said);
          },
          onControls: (controls) => {
            setRawFilter = controls.setRawFilter;
            setGround = controls.setGroundComparison;
            refreshUnits = controls.refreshUnits;
            setSightline = controls.setSightline;
          },
        });
      };
      /** Take the section on screen down: nothing may be exported from it any more. */
      const clear = (): void => {
        live = null;
        readAlong = null;
        setRawFilter = null;
        setGround = null;
        refreshUnits = null;
        setSightline = null;
        saidWhenReady = null;
        running?.abort();
        stopWatch();
      };
      let dispose = start();
      sectionAgain = (said, tone) => {
        sight?.check(); // a line of sight along another line goes with it
        clear();
        handle.setGroundCompared?.(false);
        dispose();
        pendingScope = scopeNow;
        pendingSight = drawnSightline;
        saidWhenReady = [said, tone];
        dispose = start();
      };
      return () => {
        clear();
        dockedId = null;
        pendingScope = null;
        sectionAgain = null;
        panel = null;
        closeSightline();
        drawnSightline = null;
        reading?.abort();
        dispose();
        corridorVisible = false; // the next dock's toggle starts off
        const name = deps.currentName ? deps.currentName(request.id) : request.name;
        // Nothing is said of a profile or a scan that is gone.
        if (letFileReadGo() && name !== null && returns?.streamed?.()) deps.notify?.(`${name} shows the loaded points: the returns read from the file were held for the workbench only.`);
      };
    },
    ...(deps.onCannotDock ? { onCannotDock: deps.onCannotDock } : {}),
    ...(deps.onClosed ? { onClosed: deps.onClosed } : {}),
    onLoadFailure:
      deps.onLoadFailure ??
      ((error) => {
        console.error('OpenLiDARViewer: the profile workbench panel failed to load.', error);
      }),
    onPresentFailure:
      deps.onLoadFailure ??
      ((error) => {
        console.error('OpenLiDARViewer: the profile workbench section failed to draw.', error);
      }),
  });
  return {
    open: (request) => launcher.open(request),
    get handle() { return launcher.handle; },
    close: () => launcher.close(),
    // The same check the PNG and returns exports make: a comparison whose inputs changed is taken down, not printed.
    sectionStale,
    checkFileRead: () => { heldWatch?.check(); },
    unitsChanged: () => {
      refreshUnits?.();
      sight?.refreshUnits();
    },
    groundComparisonFor: (id) => (dockedId === id && watch !== null && !watch.check() ? live?.plot.groundComparison ?? null : null),
  };
}
