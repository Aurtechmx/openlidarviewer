/**
 * sunShadingSession.ts: the sun shading settings a session saves and restores.
 *
 * The controller (`app/sunShading.ts`) loads with the Height controls, so it
 * may not exist when a session is saved or opened. This module holds the live
 * controller once it mounts, and the settings a restore asked for before it
 * did; they are applied when it mounts.
 */

import type { SunSettings } from '../render/sunShading/sunTable';

/** The part of the sun shading controller a session reads and writes. */
interface SunShadingTarget {
  readonly settings: SunSettings;
  set(patch: Partial<SunSettings>): void;
}

let live: SunShadingTarget | null = null;
let pending: SunSettings | null = null;

/** Hold `target` as the live controller (null when it goes), applying any settings a restore left. */
export function bindSunShading(target: SunShadingTarget | null): void {
  live = target;
  if (target && pending) {
    const s = pending;
    pending = null;
    target.set(s);
  }
  if (!target) pending = null;
}

/** Drop `target` if it is the live controller. */
export function unbindSunShading(target: SunShadingTarget): void {
  if (live === target) live = null;
}

/** What the session writer and the restore path use. */
export const sunShadingSession = {
  /** The live settings, the ones waiting for the controls to mount, or null when neither exists. */
  settings(): SunSettings | null {
    const s = live ? live.settings : pending;
    return s ? { strength: s.strength, azimuthDeg: s.azimuthDeg, altitudeDeg: s.altitudeDeg } : null;
  },
  /** Apply `s` through the controller, or keep it until the controller mounts. */
  restore(s: SunSettings): void {
    if (live) live.set(s);
    else pending = { ...s };
  },
};
