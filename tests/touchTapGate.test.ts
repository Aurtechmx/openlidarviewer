/**
 * touchTapGate.test.ts — the clean-tap gate that turns raw pointer events into a
 * double-tap-to-focus decision, rejecting drags and pinches.
 */

import { describe, it, expect } from 'vitest';
import { TouchTapGate, escapeExitsTool } from '../src/render/touchTapGate';

describe('TouchTapGate', () => {
  it('two clean quick taps at the same spot fire a focus on the second up', () => {
    const g = new TouchTapGate();
    g.down(1, 100, 100);
    expect(g.up(0, 1000, 100, 100)).toBeNull(); // first tap
    g.down(1, 101, 99);
    expect(g.up(0, 1150, 101, 99)).toEqual({ x: 101, y: 99 }); // double → focus
  });

  it('a drag (finger moves past the slop) is not a tap', () => {
    const g = new TouchTapGate();
    g.down(1, 100, 100);
    expect(g.up(0, 1000, 100, 100)).toBeNull();
    g.down(1, 100, 100);
    g.move(140, 100); // moved 40 px → drag
    expect(g.up(0, 1100, 140, 100)).toBeNull();
  });

  it('a two-finger sequence (pinch/pan) is never a tap', () => {
    const g = new TouchTapGate();
    g.down(1, 100, 100);
    expect(g.up(0, 1000, 100, 100)).toBeNull(); // prime a first tap
    // Second finger down marks the sequence multi-touch.
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    expect(g.up(1, 1100, 200, 100)).toBeNull(); // first finger lifts, one remains
    expect(g.up(0, 1120, 100, 100)).toBeNull(); // second lifts — not a tap
  });

  it('a slow second tap (beyond the double-tap window) does not fire', () => {
    const g = new TouchTapGate();
    g.down(1, 100, 100);
    expect(g.up(0, 1000, 100, 100)).toBeNull();
    g.down(1, 100, 100);
    expect(g.up(0, 1500, 100, 100)).toBeNull(); // 500 ms later → separate taps
  });

  it('reset clears any pending tap', () => {
    const g = new TouchTapGate();
    g.down(1, 10, 10);
    expect(g.up(0, 1000, 10, 10)).toBeNull();
    g.reset();
    g.down(1, 10, 10);
    expect(g.up(0, 1100, 10, 10)).toBeNull(); // no pending anchor after reset
  });
});

describe('escapeExitsTool', () => {
  const esc = (over: Partial<{ code: string; defaultPrevented: boolean; target: unknown }> = {}) =>
    ({ code: 'Escape', defaultPrevented: false, target: null, ...over }) as Parameters<typeof escapeExitsTool>[0];

  it('leaves an active tool on Esc from the canvas or the page', () => {
    expect(escapeExitsTool(esc(), 'measure')).toBe(true);
    expect(escapeExitsTool(esc({ target: { tagName: 'CANVAS' } }), 'lasso')).toBe(true);
  });

  it('does nothing with no tool, or on another key', () => {
    expect(escapeExitsTool(esc(), 'none')).toBe(false);
    expect(escapeExitsTool(esc({ code: 'KeyA' }), 'measure')).toBe(false);
  });

  it('keeps the tool when Esc was typed in a text field', () => {
    expect(escapeExitsTool(esc({ target: { tagName: 'INPUT' } }), 'measure')).toBe(false);
    expect(escapeExitsTool(esc({ target: { tagName: 'TEXTAREA' } }), 'annotate')).toBe(false);
    const span = { tagName: 'SPAN', parentElement: { tagName: 'DIV', isContentEditable: true } };
    expect(escapeExitsTool(esc({ target: span }), 'measure')).toBe(false);
  });

  it('keeps the tool when another control already used the Esc', () => {
    expect(escapeExitsTool(esc({ defaultPrevented: true }), 'measure')).toBe(false);
  });
});
