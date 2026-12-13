/**
 * terrainClip.ts
 *
 * What a terrain run needs to know about the clip box. The gather itself keeps
 * only the points the clip keeps (`render/terrainStreamSample`); this module
 * names the clip as a key, so a result can be stamped with the clip it ran
 * under and refused once the clip moves, and says what the Terrain page shows
 * while a clip is on.
 *
 * Pure: reads the viewer through a narrow slice, no DOM.
 */

import type { Viewer } from '../render/Viewer';
import type { ClipBox, ClipMode } from '../render/clip/clipBox';

/** The clip a run reads through, as a key: '' when no clip is on. */
export function terrainClipKey(clip: ClipBox | null | undefined): string {
  if (!clip?.enabled) return '';
  return `${clip.mode}|${clip.box.min.join(',')}|${clip.box.max.join(',')}`;
}

/** What the Terrain page says, and offers, while a clip is on. */
export interface TerrainClipNote {
  readonly mode: ClipMode;
  /** The sentence the page shows ({@link terrainClipNoteText}). */
  readonly text: string;
  /**
   * A keep-inside clip over a lone streamed COPC scan: the box can be read
   * from the file at full density, as a drawn area is.
   */
  readonly fromFile: boolean;
}

/** The note for the clip now on, or null when none is. */
export function terrainClipNote(
  viewer: Pick<Viewer, 'getClip' | 'streamingCloud' | 'clouds'> | null | undefined,
): TerrainClipNote | null {
  const clip = viewer?.getClip?.();
  if (!viewer || !clip?.enabled) return null;
  const fromFile = clip.mode === 'keep-inside' && viewer.streamingCloud?.kind === 'copc' && viewer.clouds().length === 0;
  return { mode: clip.mode, fromFile, text: terrainClipNoteText({ mode: clip.mode, fromFile }) };
}

/** The Terrain page's line while a clip is on. */
export function terrainClipNoteText(note: Pick<TerrainClipNote, 'mode' | 'fromFile'>): string {
  const side = note.mode === 'keep-inside' ? 'inside' : 'outside';
  const base = `A clip box is on. Terrain analysis reads only the loaded points ${side} the box, and its results and terrain exports cover that region. On a large or streaming scan the loaded points are a sample of the file.`;
  return note.fromFile ? `${base} Analyse the clip box from the file reads every point inside the box instead.` : base;
}

/**
 * The plan outline of a clip box, in source coordinates: its four corners in
 * order, the scene's render origin added back.
 */
export function clipBoxRing(
  clip: ClipBox,
  renderOrigin: readonly [number, number, number],
): Array<[number, number]> {
  const [ox, oy] = renderOrigin;
  const { min, max } = clip.box;
  return [
    [min[0] + ox, min[1] + oy],
    [max[0] + ox, min[1] + oy],
    [max[0] + ox, max[1] + oy],
    [min[0] + ox, max[1] + oy],
  ];
}

/** The clip box's height range, in source coordinates. */
export function clipBoxHeights(clip: ClipBox, renderOrigin: readonly [number, number, number]): [number, number] {
  return [clip.box.min[2] + renderOrigin[2], clip.box.max[2] + renderOrigin[2]];
}
