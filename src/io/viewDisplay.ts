/**
 * viewDisplay.ts: what a view states beyond the values it carries.
 *
 * The filter, clip and colour fields of a view (`ViewStateBundle`) hold what is
 * set. This record says which of them were clear when the view was made, and
 * the colour mode of each open layer with the source it belongs to. A view
 * without the record says neither: a field it lacks leaves the scene as it is.
 *
 * `cleared` never repeats a field that has a value, so a value that was refused
 * or left out is not read as clear.
 */

import { MAX_FRAME_LAYERS, parseSessionLayerSource, type SessionLayerSource } from './sessionFrame';
import type { ColorMode } from '../render/colorModes';

/** A part of the display a view can state as clear. */
export type ClearedPart = 'classes' | 'elevation' | 'intensity' | 'clip';

/** The colour mode of one layer. */
export interface ViewLayerColor {
  /** The layer's source, matched to the open layers as a session's layers are. */
  readonly source: SessionLayerSource;
  readonly colorMode: ColorMode;
}

export interface ViewDisplay {
  readonly revision: 1;
  readonly cleared: readonly ClearedPart[];
  /** Absent when a layer had no source to record: the view's one colour mode then goes on every layer. */
  readonly layers?: readonly ViewLayerColor[];
}

const PARTS: readonly ClearedPart[] = ['classes', 'elevation', 'intensity', 'clip'];

/** Longest id, name or fingerprint a layer of the record may state. */
const MAX_TEXT_CHARS = 4096;

/** The stored fields of the view the record is on. */
interface StoredValues {
  readonly classFilter?: unknown;
  readonly pointFilters?: unknown;
  readonly clip?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether the view stores a value for `part`, readable or not. */
function hasValue(part: ClearedPart, view: StoredValues): boolean {
  if (part === 'classes') return Array.isArray(view.classFilter) ? view.classFilter.length > 0 : view.classFilter != null;
  if (part === 'clip') return view.clip != null;
  return isObject(view.pointFilters) && view.pointFilters[part] != null;
}

function parseLayer(raw: unknown, isColorMode: (v: string) => v is ColorMode): ViewLayerColor | null {
  if (!isObject(raw) || typeof raw.colorMode !== 'string' || !isColorMode(raw.colorMode)) return null;
  const source = parseSessionLayerSource(raw.source);
  if (!source || [source.layerId, source.sourceName, source.sourceFingerprint].some((s) => s.length > MAX_TEXT_CHARS)) return null;
  return { source, colorMode: raw.colorMode };
}

/**
 * Read a stored record, or null when any part of it is malformed. The record is
 * one statement, so a part that cannot be read drops the whole of it, and the
 * view keeps the meaning of one without a record.
 */
export function parseViewDisplay(raw: unknown, view: StoredValues, isColorMode: (v: string) => v is ColorMode): ViewDisplay | null {
  if (!isObject(raw) || raw.revision !== 1 || !Array.isArray(raw.cleared) || raw.cleared.length > PARTS.length) return null;
  const cleared = PARTS.filter((p) => (raw.cleared as unknown[]).includes(p));
  if (cleared.length !== raw.cleared.length || cleared.some((p) => hasValue(p, view))) return null;
  if (raw.layers === undefined) return { revision: 1, cleared };
  if (!Array.isArray(raw.layers) || raw.layers.length === 0 || raw.layers.length > MAX_FRAME_LAYERS) return null;
  const layers: ViewLayerColor[] = [];
  const ids = new Set<string>();
  for (const item of raw.layers) {
    const layer = parseLayer(item, isColorMode);
    if (!layer || ids.has(layer.source.layerId)) return null;
    ids.add(layer.source.layerId);
    layers.push(layer);
  }
  return { revision: 1, cleared, layers };
}
