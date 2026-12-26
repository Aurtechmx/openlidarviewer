/**
 * shareState.ts
 *
 * Encodes a reproducible *viewer state* — camera, colour mode, point sizing,
 * and the selected annotation — into a compact URL hash, and decodes it back.
 *
 * It never encodes scan data. A share link reproduces a *view*; the recipient
 * opens the same scan themselves and the saved view is applied on top. This is
 * what makes "share this view" work with no backend and no upload.
 *
 * Pure — no DOM, no three.js — unit-tested in Node.
 */

import type { SavedCameraState } from '../render/annotate/types';

/** The reproducible viewer state carried by a share link. Every field optional. */
export interface ShareState {
  /** Camera viewpoint — the headline of a shared view. */
  camera?: SavedCameraState;
  /** Active colour mode id (validated against the loaded cloud on apply). */
  colorMode?: string;
  /** Base point size. */
  pointSize?: number;
  /** Point-size mode id (`adaptive` / `fixed`). */
  pointSizeMode?: string;
  /** The selected annotation's id, when one was selected. */
  selectedAnnotation?: string;
}

/**
 * The scan a link is made on. The recipient opens that scan first, and a scan
 * opened first is drawn from its own origin.
 */
export interface ShareScanFrame {
  /** The origin the scan is drawn from in the scene the link is made in. */
  readonly sceneOrigin: readonly [number, number, number];
  /** The origin of the scan's file, which it is drawn from when opened first. */
  readonly sourceOrigin: readonly [number, number, number];
}

/**
 * The camera a link carries: `camera`, which is local to the scene, moved to
 * be local to the file origin of the scan the link is made on. A scan drawn
 * from its own origin gives the camera back unchanged. Null when the frame of
 * that scan cannot be read: a camera local to the scene would point beside
 * the scan, so the link leaves it out.
 */
export function shareCamera(camera: SavedCameraState, frame: ShareScanFrame | null): SavedCameraState | null {
  if (!frame) return null;
  const d = frame.sceneOrigin.map((v, i) => v - frame.sourceOrigin[i]!);
  if (!d.every(Number.isFinite)) return null;
  if (d.every((v) => v === 0)) return camera;
  const move = (p: readonly [number, number, number]): [number, number, number] => [p[0] + d[0]!, p[1] + d[1]!, p[2] + d[2]!];
  return { ...camera, position: move(camera.position), target: move(camera.target) };
}

/**
 * What the notice of a copied link says. `scan` names the scan the link is for
 * when other scans are open beside it. Without a camera the notice says why.
 */
export function shareLinkNotice(camera: boolean, scan: string | null): string {
  if (!camera) return 'View link copied. It restores the colour settings. The camera is left out: no scan file is active to place it on.';
  if (scan) return `View link copied. It restores the camera and colour settings on “${scan}”. Open that scan first.`;
  return 'View link copied. It restores the camera and colour settings on the same scan file.';
}

/** Hard cap on an accepted hash payload — a sane bound against abuse. */
const MAX_ENCODED_LENGTH = 4096;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Validate a finite-number triple. */
function asVec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!v.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return [v[0], v[1], v[2]];
}

/** Validate a camera-state object — position and target required. */
function asCamera(v: unknown): SavedCameraState | null {
  if (!isRecord(v)) return null;
  const position = asVec3(v.position);
  const target = asVec3(v.target);
  if (!position || !target) return null;
  const camera: SavedCameraState = { position, target };
  // 'pan' joined the mode union in v0.5.5 (P1 hand tool).
  if (v.mode === 'orbit' || v.mode === 'walk' || v.mode === 'fly' || v.mode === 'pan') camera.mode = v.mode;
  if (typeof v.fov === 'number' && Number.isFinite(v.fov)) camera.fov = v.fov;
  if (v.projection === 'orthographic' || v.projection === 'perspective') camera.projection = v.projection;
  return camera;
}

/**
 * Encode a string to URL-safe base64 (no `+`, `/`, or `=` padding). The text is
 * encoded as UTF-8 first, so any character is accepted; ASCII text gives the
 * same output as plain `btoa`.
 */
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * Decode a URL-safe base64 string. The bytes are read as UTF-8. Bytes that are
 * not valid UTF-8 are read as Latin-1, which is how links made before UTF-8
 * encoding stored characters such as `é`.
 */
function fromBase64Url(encoded: string): string {
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return binary;
  }
}

/**
 * Encode a viewer state into a compact, URL-safe string — the value placed
 * after `#s=` in a share link. Only the fields that are set are encoded.
 * Throws when the result is longer than {@link decodeShareState} accepts.
 */
export function encodeShareState(state: ShareState): string {
  // A compact object — undefined fields are dropped by JSON.stringify.
  const compact: ShareState = {};
  if (state.camera) compact.camera = state.camera;
  if (state.colorMode) compact.colorMode = state.colorMode;
  if (typeof state.pointSize === 'number') compact.pointSize = state.pointSize;
  if (state.pointSizeMode) compact.pointSizeMode = state.pointSizeMode;
  if (state.selectedAnnotation) compact.selectedAnnotation = state.selectedAnnotation;
  const encoded = toBase64Url(JSON.stringify(compact));
  if (encoded.length > MAX_ENCODED_LENGTH) {
    throw new Error('This view is too long to put in a link.');
  }
  return encoded;
}

/**
 * Decode a share-link payload back into a viewer state. Every field is
 * validated; anything malformed is dropped, and a payload that is not valid
 * JSON (or is suspiciously long) yields `null` — never a throw.
 */
export function decodeShareState(encoded: string): ShareState | null {
  if (!encoded || encoded.length > MAX_ENCODED_LENGTH) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fromBase64Url(encoded));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;

  const state: ShareState = {};
  const camera = asCamera(raw.camera);
  if (camera) state.camera = camera;
  if (typeof raw.colorMode === 'string') state.colorMode = raw.colorMode;
  if (typeof raw.pointSize === 'number' && Number.isFinite(raw.pointSize)) {
    state.pointSize = raw.pointSize;
  }
  if (typeof raw.pointSizeMode === 'string') state.pointSizeMode = raw.pointSizeMode;
  if (typeof raw.selectedAnnotation === 'string') {
    state.selectedAnnotation = raw.selectedAnnotation;
  }
  return state;
}
