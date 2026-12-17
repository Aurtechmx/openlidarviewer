/**
 * prefs.ts
 *
 * Remembers the user's viewer settings between sessions, in `localStorage`.
 *
 * Only genuinely global preferences are stored — point size, the render-quality
 * settings, and the measurement unit system. Per-scan choices (such as the
 * colour mode, which is auto-selected from what each file actually contains)
 * are deliberately left out.
 *
 * Every storage access is guarded: `localStorage` can be disabled, cleared, or
 * blocked entirely (private mode, a partitioned `<iframe>`). On any failure the
 * app simply falls back to its defaults and carries on — preferences never
 * being saved is not an error.
 *
 * `parsePrefs` is pure (string in, validated data out) and unit-tested; the
 * `loadPrefs` / `savePrefs` wrappers add the `localStorage` I/O.
 */

import type { PointSizeMode } from './render/pointStyle';
import type { SplatMode } from './render/splatShader';
import type { UnitSystem } from './render/measure/types';
import {
  parseWorkflowConfig,
  type WorkflowRecorderConfig,
} from './render/workflow/workflowConfig';
import {
  parseNavigationPreferences,
  type NavigationPreferences,
} from './render/navPrefs';
import {
  clampLabelOverlayCap,
  labelOverlayCap,
  setLabelOverlayCap,
  LABEL_OVERLAY_CAP_DEFAULT,
  LABEL_OVERLAY_CAP_MIN,
  LABEL_OVERLAY_CAP_MAX,
} from './render/measure/labelOverlayCap';

// Re-exported so callers that already depend on this module for persistence
// (the shell, the Inspector) can read and write the live setting without a
// second static import of `render/measure/labelOverlayCap.ts`.
export {
  labelOverlayCap,
  setLabelOverlayCap,
  LABEL_OVERLAY_CAP_DEFAULT,
  LABEL_OVERLAY_CAP_MIN,
  LABEL_OVERLAY_CAP_MAX,
};

/**
 * The user's choice of mobile multi-touch model.
 *
 *  - **standard** — the v0.3.7 simultaneous-decomposition recogniser
 *    (common map and drawing apps). Two fingers do twist + pinch + pan at
 *    once, each above its own dead-zone. The default.
 *  - **advanced** — the CAD-style "3-finger zoom" reassignment. Two
 *    fingers do twist + pan only (no pinch-zoom); three-finger vertical
 *    drag dollies. Opt-in for users who want unambiguous gestures.
 */
export type TouchModel = 'standard' | 'advanced';

/** The persisted viewer preferences. */
export interface ViewerPrefs {
  /** Base point size, in screen pixels (1–8). */
  pointSize: number;
  /** Whether Eye Dome Lighting is enabled. */
  edlEnabled: boolean;
  /** Eye Dome Lighting strength (0–1.5). */
  edlStrength: number;
  /** Adaptive or fixed point sizing. */
  pointSizeMode: PointSizeMode;
  /** Point appearance (P13): Classic / Soft / Inspection / Gaussian. */
  splatMode: SplatMode;
  /** Whether point-edge antialiasing is on. */
  antialiasing: boolean;
  /** Measurement unit system. */
  unitSystem: UnitSystem;
  /** Mobile multi-touch model — twist + pinch + pan, or 3-finger zoom. */
  touchModel: TouchModel;
  /** Use the colourblind-safe (Okabe-Ito) categorical class palette. */
  colorblindSafeClasses: boolean;
  /** Workflow-recorder settings (format, save mode, shortcut, replay, …). */
  workflow: WorkflowRecorderConfig;
  /** Orbit-handedness preferences (invert X / Y, preset). Stays out of the
   *  session schema on purpose, so restoring a session never stomps a user's
   *  handedness — it's a device preference, not a per-scan view setting. */
  navigation: NavigationPreferences;
  /**
   * Open/closed state of the Inspector's collapsible sections, keyed by a
   * stable section id. Absent ids keep the section's own default, so a new
   * section does not need a migration.
   */
  inspectorSections?: Record<string, boolean>;
  /** Most measurement labels the overlay draws in one frame (100-2000). */
  labelOverlayCap?: number;
}

/** The `localStorage` key; the `.v1` suffix lets the schema evolve later. */
const STORAGE_KEY = 'openlidarviewer.prefs.v1';

/** Valid point-appearance modes (kept in sync with `SplatMode`). Inlined so the
 *  shell doesn't take a runtime dependency on the render layer. */
const SPLAT_MODES: ReadonlySet<SplatMode> = new Set<SplatMode>(['classic', 'soft', 'inspection', 'gaussian']);

/** Clamp a number into `[min, max]`. */
function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * Validate a raw JSON string into a partial set of preferences. Only keys that
 * are present AND well-typed survive; anything malformed is dropped, so a
 * corrupt or partial record degrades gracefully rather than throwing. Never
 * throws.
 */
export function parsePrefs(raw: string): Partial<ViewerPrefs> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const o = parsed as Record<string, unknown>;
  const out: Partial<ViewerPrefs> = {};

  if (typeof o.pointSize === 'number' && Number.isFinite(o.pointSize)) {
    out.pointSize = clamp(o.pointSize, 1, 8);
  }
  if (typeof o.edlEnabled === 'boolean') out.edlEnabled = o.edlEnabled;
  if (typeof o.edlStrength === 'number' && Number.isFinite(o.edlStrength)) {
    out.edlStrength = clamp(o.edlStrength, 0, 1.5);
  }
  if (
    o.pointSizeMode === 'adaptive' ||
    o.pointSizeMode === 'fixed' ||
    o.pointSizeMode === 'density'
  ) {
    out.pointSizeMode = o.pointSizeMode;
  }
  // P13 — validate against the known modes inline (kept type-only on splatShader
  // so prefs never pulls the render layer into the shell chunk). Unknown values
  // are dropped, like every other malformed key here.
  if (SPLAT_MODES.has(o.splatMode as SplatMode)) out.splatMode = o.splatMode as SplatMode;
  if (typeof o.antialiasing === 'boolean') out.antialiasing = o.antialiasing;
  if (o.unitSystem === 'metric' || o.unitSystem === 'imperial') {
    out.unitSystem = o.unitSystem;
  }
  if (o.touchModel === 'standard' || o.touchModel === 'advanced') {
    out.touchModel = o.touchModel;
  }
  if (typeof o.colorblindSafeClasses === 'boolean') {
    out.colorblindSafeClasses = o.colorblindSafeClasses;
  }
  if (o.workflow !== undefined) {
    out.workflow = parseWorkflowConfig(o.workflow);
  }
  if (o.navigation !== undefined) {
    out.navigation = parseNavigationPreferences(o.navigation);
  }
  if (typeof o.labelOverlayCap === 'number' && Number.isFinite(o.labelOverlayCap)) {
    out.labelOverlayCap = clampLabelOverlayCap(o.labelOverlayCap);
  }
  if (typeof o.inspectorSections === 'object' && o.inspectorSections !== null) {
    const sections: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(o.inspectorSections as Record<string, unknown>)) {
      if (Object.keys(sections).length >= MAX_INSPECTOR_SECTIONS) break;
      if (typeof v === 'boolean' && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') sections[k] = v;
    }
    out.inspectorSections = sections;
  }
  return out;
}

/** The most Inspector section states kept from saved preferences; the first ones in stored order win. */
export const MAX_INSPECTOR_SECTIONS = 64;

/**
 * Load saved preferences. Returns only the keys that were stored and valid, so
 * the caller keeps its own default for anything absent. Never throws.
 */
export function loadPrefs(): Partial<ViewerPrefs> {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return {};
  }
  return raw ? parsePrefs(raw) : {};
}

/** Persist the given preferences. A storage failure is silently ignored. */
export function savePrefs(prefs: ViewerPrefs): void {
  try {
    // Section state is written by its own helper, so a caller that does not
    // carry it must not erase it here.
    const kept = prefs.inspectorSections ?? loadPrefs().inspectorSections;
    const record = kept ? { ...prefs, inspectorSections: kept } : prefs;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage unavailable — preferences just will not persist this session.
  }
}

/** The stored open/closed state of the Inspector sections, or `{}`. */
export function loadInspectorSections(): Record<string, boolean> {
  return loadPrefs().inspectorSections ?? {};
}

/**
 * Persist one section's open state, merging into whatever else is stored.
 * Read-modify-write on the same record, so this never drops the other
 * preferences and never throws.
 */
export function saveInspectorSection(id: string, open: boolean): void {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const record =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const prev = record.inspectorSections;
    const sections: Record<string, unknown> =
      typeof prev === 'object' && prev !== null ? { ...(prev as Record<string, unknown>) } : {};
    sections[id] = open;
    record.inspectorSections = sections;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage unavailable, so the section state just will not persist.
  }
}
