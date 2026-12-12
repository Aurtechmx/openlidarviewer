/**
 * profileDockFollow.test.ts
 *
 * A profile finished while the Profile Workbench is open is shown in it. No
 * other change to the measurements moves the dock.
 */
import { describe, it, expect } from 'vitest';
import { profileToFollow } from '../src/app/profileDockFollow';

const chart = [{}, {}, {}];
const p = (id: string, withChart = true) => ({ id, kind: 'profile', ...(withChart ? { profileChart: chart } : {}) });
const d = (id: string) => ({ id, kind: 'distance' });

describe('profileToFollow', () => {
  it('follows a profile finished while the dock is open', () => {
    expect(profileToFollow(new Set(['p1']), [p('p1'), p('p2')], 'p1')).toBe('p2');
  });

  it('does nothing while no dock is open', () => {
    expect(profileToFollow(new Set(['p1']), [p('p1'), p('p2')], null)).toBeNull();
  });

  it('stays put for a new result that is not a profile, or a profile with no chart', () => {
    expect(profileToFollow(new Set(['p1']), [p('p1'), d('d1')], 'p1')).toBeNull();
    expect(profileToFollow(new Set(['p1']), [p('p1'), p('p2', false)], 'p1')).toBeNull();
  });

  it('stays put when nothing is new, when several results arrive at once, or when the new one is not the newest', () => {
    expect(profileToFollow(new Set(['p1', 'p2']), [p('p1'), p('p2')], 'p1')).toBeNull();
    expect(profileToFollow(new Set(['p1']), [p('p1'), p('p2'), p('p3')], 'p1')).toBeNull();
    expect(profileToFollow(new Set(['p1', 'p3']), [p('p1'), p('p2'), p('p3')], 'p1')).toBeNull();
  });

  it('never re-opens the profile the dock already shows', () => {
    expect(profileToFollow(new Set(), [p('p1')], 'p1')).toBeNull();
  });
});
