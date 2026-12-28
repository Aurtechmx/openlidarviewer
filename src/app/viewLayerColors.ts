/**
 * viewLayerColors.ts: the colour mode of each open layer, as a view records it
 * and brings it back.
 *
 * A layer is found by its stable id in the page that saved the view, and the
 * open stream by its file. A layer known only by its source is matched by the
 * rule a session's layers are matched with, in a chunk loaded when one is left.
 */
import type { ColorMode } from '../render/colorModes';
import { availableModes } from '../render/colorModes';
import type { PointCloud } from '../model/PointCloud';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { SessionLayerRecord, SessionLayerSource } from '../io/sessionFrame';
import type { LiveLayerEvidence } from '../io/sessionOwnership';
import type { ViewLayerColor } from '../io/viewDisplay';
import { isPreviewRecord } from '../io/previewRecord';
import { loadViewLayerMatch } from '../lazyChunks';
import { holdSessionColours } from './pendingSessionRestore';
import { openLayerRecord, openStreamScan, sameFile } from './sessionViewFrame';

export interface LayerColorViewer {
  clouds(): string[];
  getCloud(id: string): PointCloud | undefined;
  readonly streamingCloud: unknown;
  colorModeOf?(id: string): ColorMode | undefined;
  activeColorMode(): ColorMode;
  setColorMode(id: string, mode: ColorMode): void;
  setStreamingColorMode(mode: ColorMode): void;
}

export interface LayerColorDeps {
  readonly identity: { recordFor?(id: string): { readonly layerId: string; readonly fingerprint: string; readonly displayName: string } | null };
  liveLayers(): readonly LiveLayerEvidence[];
  showToast(message: string): void;
}

export interface ViewLayerColors {
  /** The colour mode of every open layer, or undefined when one has no source to record. */
  read(): ViewLayerColor[] | undefined;
  /** Bring the colour modes back on the layers they were on. A later call ends an earlier one. */
  restore(layers: readonly ViewLayerColor[]): void;
  /** Colours were set another way: a restore still matching its layers stops. */
  stop(): void;
}

/** A layer's source, without its place in this page's scene. */
export function sourceOf({ sourceToProject: _place, ...source }: SessionLayerRecord): SessionLayerSource {
  return source;
}

/** The colour mode each layer was opened in. */
const openingModes = new WeakMap<object, ColorMode>();

/** Record the colour mode a layer opens in. */
export function noteOpeningMode(cloud: PointCloud, mode: ColorMode): void {
  openingModes.set(cloud, mode);
}

/** Whether a layer is still in the colour mode it was opened in. */
export function inOpeningMode(viewer: Pick<LayerColorViewer, 'getCloud' | 'colorModeOf'>, id: string): boolean {
  const cloud = viewer.getCloud(id);
  return !!cloud && openingModes.get(cloud) === viewer.colorModeOf?.(id);
}

/** Draw a layer in `mode`, when it has what the mode needs. */
export function setLayerMode(viewer: LayerColorViewer, id: string, mode: ColorMode): void {
  const cloud = viewer.getCloud(id);
  if (cloud && (mode === 'coverage' || mode === 'confidence' || availableModes(cloud).includes(mode))) viewer.setColorMode(id, mode);
}

/** Draw the open stream in `mode`, when it has what the mode needs. */
export function setStreamMode(viewer: LayerColorViewer, mode: ColorMode): void {
  const stream = viewer.streamingCloud as Pick<StreamingSource, 'availableColorModes'> | null;
  if (stream?.availableColorModes().some((m) => m === mode)) viewer.setStreamingColorMode(mode);
}

/** `activeId` gives the viewer id of the active layer. */
export function createViewLayerColors(getViewer: () => LayerColorViewer, deps: LayerColorDeps, onRestored: () => void, activeId: () => string | null): ViewLayerColors {
  let turn = 0;
  const streamOf = (v: LayerColorViewer): SessionLayerRecord | null => openStreamScan(v.streamingCloud as StreamingSource | null);

  return {
    read() {
      const viewer = getViewer();
      const out: ViewLayerColor[] = [];
      for (const id of viewer.clouds()) {
        const record = openLayerRecord(viewer, deps.identity, id);
        const colorMode = viewer.colorModeOf?.(id);
        if (!record || !colorMode) return undefined;
        out.push({ source: sourceOf(record), colorMode });
      }
      if (viewer.streamingCloud) {
        const record = streamOf(viewer);
        if (!record) return undefined;
        out.push({ source: sourceOf(record), colorMode: viewer.activeColorMode() });
      }
      return out.length > 0 ? out : undefined;
    },
    restore(layers) {
      const mine = ++turn;
      holdSessionColours([]);
      const viewer = getViewer();
      if (viewer.clouds().length === 0 && !viewer.streamingCloud) return;
      const idOf = (layerId: string): string | undefined => getViewer().clouds().find((id) => deps.identity.recordFor?.(id)?.layerId === layerId);
      const stream = streamOf(viewer);
      const taken = new Set<string>();
      const left: ViewLayerColor[] = [];
      for (const layer of layers) {
        const { source, colorMode } = layer;
        const id = idOf(source.layerId);
        if (id) { taken.add(source.layerId); setLayerMode(viewer, id, colorMode); }
        else if (stream && !taken.has(stream.layerId) && isPreviewRecord(source.layerId) && sameFile(source, stream)) { taken.add(stream.layerId); setStreamMode(viewer, colorMode); }
        else left.push(layer);
      }
      onRestored();
      if (left.length === 0) return;
      // A colour the user sets while the chunk loads is kept.
      const before = new Map(viewer.clouds().map((c) => [c, viewer.colorModeOf?.(c)]));
      const streamed = viewer.streamingCloud;
      const streamMode = viewer.activeColorMode();
      void loadViewLayerMatch().then((m) => {
        if (mine !== turn) return;
        const now = getViewer();
        if (now.clouds().length === 0 && !now.streamingCloud) return;
        const open = streamOf(now);
        // Of the open copies of one file the first in the list is matched, so the active layer goes first.
        const active = deps.identity.recordFor?.(activeId() ?? '')?.layerId;
        const live = deps.liveLayers().filter((l) => !taken.has(l.layerId)).sort((a, b) => Number(b.layerId === active) - Number(a.layerId === active));
        const found = m.matchViewLayers(left.map((l) => l.source), live, open && !taken.has(open.layerId) ? open : null);
        left.forEach(({ colorMode }, i) => {
          const at = found[i];
          const id = at ? idOf(at) : undefined;
          if (id) {
            if (!before.has(id) || before.get(id) === now.colorModeOf?.(id)) setLayerMode(now, id, colorMode);
          } else if (at && (now.streamingCloud !== streamed || now.activeColorMode() === streamMode)) setStreamMode(now, colorMode);
        });
        if (found.some((at) => at !== null)) onRestored();
        const names = left.flatMap(({ source }, i) => (found[i] === null ? [source.sourceName] : []));
        if (names.length > 0) deps.showToast(m.unmatchedColourNote(names));
      }).catch(() => {
        if (mine === turn) deps.showToast('Some layer colours of the view were not restored: a part of the app did not load. Reload the page and open the view again.');
      });
    },
    stop() {
      turn++;
      holdSessionColours([]);
    },
  };
}
