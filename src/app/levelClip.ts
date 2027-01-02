/**
 * levelClip.ts: shows one level of a scanned interior by setting the clip box.
 *
 * A level measured on its own reads as a single storey, so the list found on
 * the whole interior is held while its clip is in force. Changing the clip by
 * hand, the active scan or its CRS drops the list.
 */
import type { ClipBox } from '../render/clip/clipBox';
import type { BoxBounds } from '../render/measure/geometry';
import type { SpaceMetrics } from '../terrain/spaceMetrics';
import type { SpaceLevel } from '../terrain/space/levels';

export interface LevelChoice {
  readonly levels: readonly SpaceLevel[];
  /** The level on screen, or null for the whole interior. */
  readonly active: number | null;
}

export interface LevelClipDeps {
  readonly clip: {
    readonly enabled: boolean;
    readonly mode: ClipBox['mode'];
    readonly box: BoxBounds;
    adoptBounds(clip: ClipBox): void;
    clear(): void;
  };
  /** Bounds of the shown scans, in the clip box's frame. */
  readonly bounds: () => BoxBounds | null;
  /** Changes with the active scan or its CRS. */
  readonly scanKey: () => string;
}

const AXIS = { x: 0, y: 1, z: 2 } as const;
const sameBox = (a: BoxBounds, b: BoxBounds): boolean =>
  a.min.every((v, i) => v === b.min[i]) && a.max.every((v, i) => v === b.max[i]);
const copyBox = (b: BoxBounds): BoxBounds => ({ min: [...b.min], max: [...b.max] });

export type LevelClip = ReturnType<typeof createLevelClip>;

export function createLevelClip(d: LevelClipDeps) {
  let held: {
    key: string;
    levels: readonly SpaceLevel[];
    /** Component of the level heights in the measured points. */
    axis: number;
    /** The clip in force before a level was picked. */
    before: ClipBox | null;
    active: number | null;
    box: BoxBounds | null;
  } | null = null;

  const onScreen = (): boolean => held?.active != null && held.key === d.scanKey() && held.box !== null
    && d.clip.enabled && d.clip.mode === 'keep-inside' && sameBox(d.clip.box, held.box);

  return {
    /**
     * `base` with the clip and the level on screen, so the exports of a part do
     * not carry the name of the whole. Levels found inside an earlier clip are
     * counted from that clip, so its mark stays in the name.
     */
    nameFor(base: string): string {
      if (onScreen()) return `${base}${held!.before ? '-clip' : ''}-level-${held!.active! + 1}`;
      return d.clip.enabled ? `${base}-clip` : base;
    },

    /** The levels to offer beside `space`, or null for none. */
    choiceFor(space: SpaceMetrics): LevelChoice | null {
      const { clip } = d;
      if (held && onScreen()) return { levels: held.levels, active: held.active };
      held = null;
      // A box that hides its inside cannot also hold one level.
      if (!space.levels || (clip.enabled && clip.mode !== 'keep-inside')) return null;
      held = {
        key: d.scanKey(), levels: space.levels, axis: AXIS[space.up], active: null, box: null,
        before: clip.enabled ? { box: copyBox(clip.box), mode: clip.mode, enabled: true } : null,
      };
      return { levels: held.levels, active: null };
    },

    /**
     * Clip to level `index`, or put back the earlier clip with null. The scale is
     * the one the levels were measured with. The levels are measured on points
     * turned to Z-up and the box is in the stored axes, so a scan stored Y-up is
     * clipped along Y: its measured height is its stored Y.
     */
    pick(index: number | null, verticalUnitToMetres = 1, storedUpAxis?: 'z' | 'y'): void {
      if (!held || held.key !== d.scanKey()) return;
      if (index === null) {
        const { before } = held;
        held = null;
        if (before) d.clip.adoptBounds(before);
        else d.clip.clear();
        return;
      }
      const level = held.levels[index];
      const whole = held.before?.box ?? d.bounds();
      if (!level || !whole || !(verticalUnitToMetres > 0)) return;
      const min: [number, number, number] = [...whole.min];
      const max: [number, number, number] = [...whole.max];
      const a = storedUpAxis === 'y' ? AXIS.y : held.axis;
      if (level.lowM !== null) min[a] = Math.max(min[a], level.lowM / verticalUnitToMetres);
      if (level.highM !== null) max[a] = Math.min(max[a], level.highM / verticalUnitToMetres);
      held.active = index;
      held.box = { min, max };
      d.clip.adoptBounds({ box: held.box, mode: 'keep-inside', enabled: true });
    },
  };
}
