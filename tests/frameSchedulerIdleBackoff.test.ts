/**
 * frameSchedulerIdleBackoff.test.ts: what an idle scene costs, and how soon a
 * change nobody announced still reaches the screen.
 *
 * A sleeping loop wakes on a timer so that a change that asked for no frame is
 * drawn anyway. For the first seconds after the last asked-for frame it wakes
 * every 250 ms, and the render gate draws one of those wakes in seven, as it
 * always has. Left alone longer it wakes only once per seven short wakes, and
 * draws on every such wake: the same pictures at the same times, without six
 * frame bodies between them that would draw nothing. Any wake, and any
 * frame that finds something asking, puts it back on the short interval.
 *
 * Nothing runs while the loop is stopped, which is how a hidden page is held:
 * no timer, no frame, and one frame on the way back.
 */
import { describe, expect, it } from 'vitest';

import { FrameDemand, type SchedulerFactory } from '../src/render/frameDemand';
import {
  FrameScheduler,
  IDLE_FAST_WINDOW_MS,
  IDLE_HEARTBEAT_MS,
  IDLE_HEARTBEAT_SLOW_MS,
  type FrameSchedulerHost,
} from '../src/render/frameScheduler';
import { IDLE_HEARTBEAT_FRAMES } from '../src/render/renderActivityGate';

/** A fake clock, animation frame and timer; time moves only through `frame` and `timer`. */
class Bench {
  now = 0;
  frames = 0;
  wants = false;
  /** The interval each sleep was armed with, in order. */
  readonly sleeps: number[] = [];
  readonly wakes: string[] = [];
  private _frame: (() => void) | null = null;
  private _timer: { at: number; cb: () => void } | null = null;
  private _next = 1;

  readonly host: FrameSchedulerHost = {
    requestFrame: (cb) => { this._frame = cb; return this._next++; },
    cancelFrame: () => { this._frame = null; },
    setTimer: (cb, ms) => { this._timer = { at: this.now + ms, cb }; this.sleeps.push(ms); return this._next++; },
    clearTimer: () => { this._timer = null; },
    nowMs: () => this.now,
    needsFrame: () => this.wants,
    runFrame: () => { this.frames += 1; },
    idleWake: (kind, slow) => { this.wakes.push(slow ? `${kind}:slow` : kind); },
  };

  get frameScheduled(): boolean { return this._frame !== null; }
  get timerScheduled(): boolean { return this._timer !== null; }

  frame(): void {
    const cb = this._frame;
    if (!cb) throw new Error('no frame scheduled');
    this._frame = null;
    this.now += 1000 / 60;
    cb();
  }

  timer(): void {
    const t = this._timer;
    if (!t) throw new Error('no timer scheduled');
    this._timer = null;
    this.now = t.at;
    t.cb();
  }

  /** One idle cycle: the timer fires, the heartbeat frame runs. */
  beat(): void { this.timer(); this.frame(); }

  /** Idle until `ms` have passed since `from`. */
  idleFor(ms: number, from = this.now): void {
    while (this.now - from < ms) this.beat();
  }
}

function asleep(): { b: Bench; s: FrameScheduler } {
  const b = new Bench();
  const s = new FrameScheduler(b.host);
  s.start();
  b.frame();
  expect(s.state).toBe('sleeping');
  return { b, s };
}

describe('the intervals', () => {
  it('wakes slowly exactly as often as the gate draws an idle scene on the short interval', () => {
    // One draw in every (skips + 1) fast wakes: the slow interval is that period.
    expect(IDLE_HEARTBEAT_SLOW_MS).toBe((IDLE_HEARTBEAT_FRAMES + 1) * IDLE_HEARTBEAT_MS);
    expect(IDLE_FAST_WINDOW_MS).toBeGreaterThanOrEqual(2 * IDLE_HEARTBEAT_SLOW_MS);
  });
});

describe('backing off', () => {
  it('keeps the short interval for the first seconds of idling', () => {
    const { b } = asleep();
    const from = b.now;
    while (b.now - from + IDLE_HEARTBEAT_MS < IDLE_FAST_WINDOW_MS) b.beat();
    expect(b.sleeps.every((ms) => ms === IDLE_HEARTBEAT_MS)).toBe(true);
    expect(b.wakes.every((w) => w === 'heartbeat')).toBe(true);
  });

  it('then wakes on the long interval, and says so to the host', () => {
    const { b } = asleep();
    b.idleFor(IDLE_FAST_WINDOW_MS + 3 * IDLE_HEARTBEAT_SLOW_MS);
    expect(b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_SLOW_MS);
    expect(b.wakes.at(-1)).toBe('heartbeat:slow');
    // Once slow it stays slow while nothing asks.
    const slowFrom = b.sleeps.indexOf(IDLE_HEARTBEAT_SLOW_MS);
    expect(b.sleeps.slice(slowFrom).every((ms) => ms === IDLE_HEARTBEAT_SLOW_MS)).toBe(true);
  });

  it('runs a small fraction of the short-interval frames over a long idle', () => {
    const { b } = asleep();
    const before = b.frames;
    const from = b.now;
    b.idleFor(60_000, from);
    const frames = b.frames - before;
    // Four a second came to 240 in a minute. Now: the fast window, then one per long interval.
    const expected = Math.ceil(IDLE_FAST_WINDOW_MS / IDLE_HEARTBEAT_MS) + Math.ceil((60_000 - IDLE_FAST_WINDOW_MS) / IDLE_HEARTBEAT_SLOW_MS);
    expect(frames).toBeLessThanOrEqual(expected + 1);
    expect(frames).toBeLessThan(60);
  });

  it('never waits longer than the long interval for a change nobody announced', () => {
    const { b, s } = asleep();
    b.idleFor(IDLE_FAST_WINDOW_MS + 2 * IDLE_HEARTBEAT_SLOW_MS);
    const asleepAt = b.now;
    b.wants = true; // changed, and nobody called wake
    b.timer();
    expect(b.now - asleepAt).toBeLessThanOrEqual(IDLE_HEARTBEAT_SLOW_MS + 1e-9);
    expect(s.state).toBe('scheduled');
  });
});

describe('snapping back', () => {
  const backedOff = (): { b: Bench; s: FrameScheduler } => {
    const r = asleep();
    r.b.idleFor(IDLE_FAST_WINDOW_MS + 2 * IDLE_HEARTBEAT_SLOW_MS);
    expect(r.b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_SLOW_MS);
    return r;
  };

  it('returns to the short interval after a wake', () => {
    const { b, s } = backedOff();
    s.wake(); // input, a resize, an invalidation
    b.frame();
    expect(s.state).toBe('sleeping');
    expect(b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_MS);
    expect(b.wakes.at(-1)).toBe('wake');
    // And holds it for a whole fast window again.
    const from = b.now;
    while (b.now - from + IDLE_HEARTBEAT_MS < IDLE_FAST_WINDOW_MS) b.beat();
    expect(b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_MS);
  });

  it('returns to the short interval when a heartbeat frame finds something asking', () => {
    const { b, s } = backedOff();
    b.wants = true; // a change that set a reason without waking the loop
    b.beat();
    expect(s.state).toBe('scheduled'); // full rate while it asks
    b.wants = false;
    b.frame();
    expect(s.state).toBe('sleeping');
    expect(b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_MS);
  });

  it('returns to the short interval when a wake arrives while a frame is already scheduled', () => {
    const { b, s } = backedOff();
    b.timer();          // the heartbeat has scheduled its frame
    s.wake();           // and something asks before it runs
    b.frame();
    expect(b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_MS);
  });
});

describe('a hidden page', () => {
  it('holds nothing while stopped: no timer and no frame', () => {
    const { b, s } = asleep();
    b.idleFor(IDLE_FAST_WINDOW_MS + IDLE_HEARTBEAT_SLOW_MS);
    expect(b.timerScheduled).toBe(true);
    s.stop(); // what the visibility handler does when the page is hidden
    expect(b.timerScheduled).toBe(false);
    expect(b.frameScheduled).toBe(false);
    const frames = b.frames;
    s.wake(); // a decode landing in the hidden page
    expect(b.frameScheduled).toBe(false);
    expect(b.frames).toBe(frames);
  });

  it('draws one frame on the way back and starts the short interval again', () => {
    const { b, s } = asleep();
    b.idleFor(IDLE_FAST_WINDOW_MS + IDLE_HEARTBEAT_SLOW_MS);
    s.stop();
    const frames = b.frames;
    b.now += 10 * 60_000; // ten minutes in the background
    s.start();
    expect(b.frameScheduled).toBe(true);
    b.frame();
    expect(b.frames).toBe(frames + 1);
    expect(s.state).toBe('sleeping');
    expect(b.sleeps.at(-1)).toBe(IDLE_HEARTBEAT_MS);
  });
});

/** A scheduler the test cranks, under a real FrameDemand and its gate. */
class Crank {
  now = 0;
  private _frame: (() => void) | null = null;
  private _timer: { at: number; cb: () => void } | null = null;
  private _next = 1;
  readonly factory: SchedulerFactory = (hooks) =>
    new FrameScheduler({
      requestFrame: (cb) => { this._frame = cb; return this._next++; },
      cancelFrame: () => { this._frame = null; },
      setTimer: (cb, ms) => { this._timer = { at: this.now + ms, cb }; return this._next++; },
      clearTimer: () => { this._timer = null; },
      nowMs: hooks.nowMs,
      needsFrame: hooks.needsFrame,
      runFrame: hooks.runFrame,
      idleWake: hooks.idleWake,
    });
  tick(): boolean {
    const f = this._frame;
    if (!f) return false;
    this._frame = null;
    f();
    return true;
  }
  fireTimer(): boolean {
    const t = this._timer;
    if (!t) return false;
    this._timer = null;
    this.now = t.at;
    t.cb();
    return true;
  }
}

function driven() {
  const crank = new Crank();
  const draws: number[] = [];
  let bodies = 0;
  const d = new FrameDemand({
    nowMs: () => crank.now, tweening: () => false, streamingBusy: () => false, commitPending: () => false, fading: () => false,
  }, crank.factory);
  d.start(() => {
    bodies++;
    if (d.shouldRender()) { draws.push(crank.now); d.gate.noteRendered(); d.frameDrawn(); }
    else d.gate.noteSkipped();
  });
  crank.tick();
  draws.length = 0;
  bodies = 0;
  /** Idle for `ms`: every timer and the frame it schedules. */
  const idle = (ms: number): void => {
    const until = crank.now + ms;
    while (crank.now < until && crank.fireTimer()) while (crank.tick());
  };
  return { crank, draws, d, idle, bodies: () => bodies };
}

describe('what an idle scene draws', () => {
  it('draws no later than it always did, in both phases', () => {
    const { draws, idle } = driven();
    idle(30_000);
    expect(draws.length).toBeGreaterThan(10);
    let last = 0;
    for (const at of draws) {
      // The longest an unannounced change waits is the gap between two idle draws.
      expect(at - last).toBeLessThanOrEqual(IDLE_HEARTBEAT_SLOW_MS + 1e-6);
      last = at;
    }
  });

  it('draws on every long-interval wake, so none of them is a frame body with no picture', () => {
    const { draws, idle, bodies, crank } = driven();
    idle(IDLE_FAST_WINDOW_MS + 4 * IDLE_HEARTBEAT_SLOW_MS);
    const drawsBefore = draws.length;
    const bodiesBefore = bodies();
    const from = crank.now;
    idle(10 * IDLE_HEARTBEAT_SLOW_MS);
    const slowBodies = bodies() - bodiesBefore;
    expect(slowBodies).toBe(Math.round((crank.now - from) / IDLE_HEARTBEAT_SLOW_MS));
    expect(draws.length - drawsBefore).toBe(slowBodies);
  });

  it('draws once in seven wakes on the short interval, as before', () => {
    const { draws, idle, bodies } = driven();
    idle(IDLE_HEARTBEAT_SLOW_MS);
    expect(bodies()).toBe(IDLE_HEARTBEAT_FRAMES + 1);
    expect(draws).toHaveLength(1);
  });

  it('still draws at once for a change that asked', () => {
    const { draws, idle, d, crank } = driven();
    idle(IDLE_FAST_WINDOW_MS + 3 * IDLE_HEARTBEAT_SLOW_MS);
    draws.length = 0;
    d.changed('style');
    while (crank.tick());
    expect(draws).toHaveLength(1);
  });
});
