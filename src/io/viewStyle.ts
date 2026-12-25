/**
 * viewStyle.ts: whether two views at one place show the scene the same way, so
 * a list holds one copy of a view, with all that its copies state, and keeps
 * another style of it.
 */
import { compareCodeUnits } from '../canonicalHash';
import type { ViewStateBundle } from './session';
import type { ClipBox } from '../render/clip/clipBox';

/** A clip box is drawn from the origin of its scan, so two copies agree to within a rounding step. */
const BOX_STEP = 1e-4;

/** The lens, in degrees, that an old view stored for a parallel projection; `isParallel` in render/camera reads it the same way. */
const OLD_PARALLEL_FOV = 2;

function sameClip(a: ClipBox, b: ClipBox): boolean {
  const near = (p: readonly number[], q: readonly number[]): boolean => p.every((v, i) => Math.abs(v - q[i]!) <= BOX_STEP);
  return a.mode === b.mode && a.enabled === b.enabled && near(a.box.min, b.box.min) && near(a.box.max, b.box.max);
}

function filtersOf({ render: r, colorMode, classFilter, pointFilters }: ViewStateBundle): string {
  const sun = r?.sunShading;
  return JSON.stringify([
    r ? [r.pointSize, r.pointSizeMode, r.edlEnabled, r.edlStrength, r.antialiasing, sun ? [sun.strength, sun.azimuthDeg, sun.altitudeDeg] : null] : null,
    colorMode ?? null, classFilter ?? [], pointFilters?.elevation ?? null, pointFilters?.intensity ?? null,
  ]);
}

/** The colour mode of each file, whatever id the page gave its layer. */
const coloursOf = (v: ViewStateBundle): string | null => v.display?.layers
  ? JSON.stringify(v.display.layers.map(({ source: s, colorMode }) => [s.contentFingerprint ?? s.sourceFingerprint, colorMode].join()).sort(compareCodeUnits))
  : null;

/**
 * The navigation mode, lens and projection of a stored camera. None stated is
 * the perspective projection, except with the lens of an old parallel view.
 */
const lensOf = ({ camera: c }: ViewStateBundle): string =>
  [c?.mode, c?.fov, c?.projection ?? (Math.abs((c?.fov ?? NaN) - OLD_PARALLEL_FOV) < 0.5 ? 'old parallel' : 'perspective')].join();

/**
 * A view without a record of its layers puts its one colour mode on all of
 * them, so it is alike to a recorded one only when each layer has that mode.
 */
function sameColours(a: ViewStateBundle, b: ViewStateBundle): boolean {
  const [x, y] = [coloursOf(a), coloursOf(b)];
  if (x !== null && y !== null) return x === y;
  const one = x === null ? a : b;
  return ((one === a ? b : a).display?.layers ?? []).every((l) => l.colorMode === one.colorMode);
}

/**
 * Whether two views have one display state. The camera of each counts by its
 * navigation mode, lens and projection, when both have one. A view without a
 * clip box is alike to one with it unless it states that the clip was clear: a
 * box whose scan is not recorded is left out of a view.
 */
export function sameViewStyle(a: ViewStateBundle, b: ViewStateBundle): boolean {
  if (filtersOf(a) !== filtersOf(b) || (a.camera && b.camera && lensOf(a) !== lensOf(b))) return false;
  if (a.clip && b.clip ? !sameClip(a.clip, b.clip) : (a.clip || b.clip) && (a.clip ? b : a).display?.cleared.includes('clip')) return false;
  return sameColours(a, b);
}

/** What `b`, a view of the same style, states that `a` leaves out: its clip box, layer colours and cleared parts. Null when `a` holds it all. */
export function styleMissing(a: ViewStateBundle, b: ViewStateBundle): Pick<ViewStateBundle, 'clip' | 'display'> | null {
  const has = a.display?.cleared ?? [];
  const cleared = (b.display?.cleared ?? []).filter((part) => !has.includes(part));
  const addsLayers = !a.display?.layers && !!b.display?.layers;
  const clip = a.clip ? undefined : b.clip;
  if (!clip && !addsLayers && cleared.length === 0) return null;
  const layers = a.display?.layers ?? b.display?.layers;
  return {
    ...(clip ? { clip } : {}),
    ...(addsLayers || cleared.length > 0 ? { display: { revision: 1, cleared: [...has, ...cleared], ...(layers ? { layers } : {}) } } : {}),
  };
}
