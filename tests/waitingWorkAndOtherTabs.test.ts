/**
 * waitingWorkAndOtherTabs.test.ts: an import counts a waiting saved view as
 * brought back only when it is the same view, and a full journal never drops
 * the live copy another tab stored.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { heldWorkReplacedBy, holdSessionWork } from '../src/app/pendingSessionRestore';
import type { HeldSessionWork, HeldView } from '../src/io/sessionFrame';
import { evict, liveKeyOf, MAX_ENTRIES, type RecoveryEntry } from '../src/app/recovery/recoveryJournal';

const view = (x: number): HeldView['view'] => ({ name: 'View 1', camera: { position: [x, 2, 3], target: [0, 0, 0] } }) as unknown as HeldView['view'];

describe('a waiting view named like one in the imported session', () => {
  afterEach(() => holdSessionWork(null));
  it('is named as replaced unless the session holds that view', () => {
    holdSessionWork({ layers: [{ layerId: 'b', sourceName: 'geom-b.las', sourceOrigin: [0, 0, 0] }], measurements: [], annotations: [], views: [{ layerId: 'b', view: view(1) }] } as unknown as HeldSessionWork);
    const next = (x: number) => heldWorkReplacedBy({ measurements: [], annotations: [], views: [view(x)] });
    expect(next(50)).toMatchObject({ views: 1, names: ['geom-b.las'] });
    expect(next(1)).toBeNull();
  });
});

describe('the live copy of another tab', () => {
  const entry = (key: string, savedAt: number): RecoveryEntry => ({ key, savedAt, json: '{}' }) as unknown as RecoveryEntry;
  const live = (file: string, visit: string, savedAt: number): RecoveryEntry => entry(liveKeyOf({ key: file }, visit), savedAt);
  const keys = (list: readonly RecoveryEntry[]): string[] => list.map((e) => e.key);
  const waiting = Array.from({ length: MAX_ENTRIES - 1 }, (_, i) => entry(`old-${i}`, i));
  it('is never dropped to make room: the new copy is refused', () => {
    expect(() => evict(live('b', 'tab2', 90), [live('a', 'tab1', 80), ...waiting], keys(waiting), Infinity, [])).toThrow('held-full');
  });
  it('stays while copies of this tab make room', () => {
    const own = Array.from({ length: MAX_ENTRIES - 1 }, (_, i) => live(`s${i}`, 'tab2', 10 + i));
    const kept = evict(live('b', 'tab2', 90), [...own, live('a', 'tab1', 1)], [], Infinity, keys(own));
    expect(kept).toHaveLength(MAX_ENTRIES);
    expect(keys(kept)).toContain(liveKeyOf({ key: 'a' }, 'tab1'));
  });
  it('stays while a restored copy of an earlier visit makes room', () => {
    const restored = live('b', 'before', 5);
    const kept = evict(live('b', 'tab2', 90), [live('a', 'tab1', 80), restored, ...waiting.slice(1)], keys(waiting), Infinity, [restored.key]);
    expect(keys(kept)).not.toContain(restored.key);
    expect(kept).toHaveLength(MAX_ENTRIES);
  });
});
