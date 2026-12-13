/**
 * coordinatePair.test.ts
 *
 * The pasted-pair reader behind the location search's two coordinate fields.
 *
 * - A decimal comma ("52,52", a latitude as German, French, Spanish and
 *   Portuguese write it) is one number, not a pair, so a paste of it neither
 *   fills both fields nor overwrites the longitude. The browser's own paste
 *   goes ahead.
 * - A comma is still a separator after a space or before a sign, next to a
 *   decimal point, or after a degree sign or hemisphere letter.
 * - A long paste is refused at once, however much whitespace it holds.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { FakeEl } from './helpers/catalogPanelDomFake';
import { parseLatLonPair } from '../src/ui/coordinatePair';

describe('a decimal comma', () => {
  it('is one number, not a pair', () => {
    expect(parseLatLonPair('52,52')).toBeNull();
    expect(parseLatLonPair('1,5')).toBeNull();
    expect(parseLatLonPair('-23,55')).toBeNull();
    expect(parseLatLonPair('52,52°')).toBeNull();
    expect(parseLatLonPair('13,40 E')).toBeNull();
    expect(parseLatLonPair(' 52,52 ')).toBeNull();
  });

  it('in both values is not a pair either', () => {
    expect(parseLatLonPair('52,5, 13,4')).toBeNull();
    expect(parseLatLonPair('52,5 13,4')).toBeNull();
    expect(parseLatLonPair('52,5; 13,4')).toBeNull();
  });

  it('gives way to a separator comma when a space, sign, decimal point, degree or hemisphere marks it', () => {
    expect(parseLatLonPair('39.74,-104.99')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('39.74, -104.99')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('52, 13')).toEqual({ lat: 52, lon: 13 });
    expect(parseLatLonPair('52 13')).toEqual({ lat: 52, lon: 13 });
    expect(parseLatLonPair('-23,-46')).toEqual({ lat: -23, lon: -46 });
    expect(parseLatLonPair('52.5,13')).toEqual({ lat: 52.5, lon: 13 });
    expect(parseLatLonPair('52°,13°')).toEqual({ lat: 52, lon: 13 });
    expect(parseLatLonPair('52N,13E')).toEqual({ lat: 52, lon: 13 });
    expect(parseLatLonPair('52;13')).toEqual({ lat: 52, lon: 13 });
  });
});

describe('the forms map sites copy', () => {
  it('still read', () => {
    expect(parseLatLonPair('39.74° N, 104.99° W')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('39.74 °N , 104.99 °W')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('33.86°S 151.21°E')).toEqual({ lat: -33.86, lon: 151.21 });
    expect(parseLatLonPair('39.74\t\t-104.99')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('39.74   ,   -104.99')).toEqual({ lat: 39.74, lon: -104.99 });
  });
});

describe('a long paste', () => {
  it('over 64 characters is not a pair', () => {
    expect(parseLatLonPair(`39.74,${' '.repeat(60)}-104.99`)).toBeNull();
  });

  it('of whitespace returns at once', () => {
    // The fastest of five tries: a backtracking blow-up is slow on every try,
    // while a busy machine only slows some of them.
    const fastest = (fn: () => void): number => {
      let best = Infinity;
      for (let k = 0; k < 5; k++) {
        const t0 = performance.now();
        fn();
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    for (const filler of [' ', '\t', '  ']) {
      const text = `1${filler.repeat(10_000)}x`;
      expect(parseLatLonPair(text)).toBeNull();
      expect(fastest(() => { parseLatLonPair(text); })).toBeLessThan(50);
    }
    // Inside the length cap, a whitespace run that does not end in a value is refused at once too.
    expect(parseLatLonPair(`1${' '.repeat(60)}x`)).toBeNull();
    expect(fastest(() => { for (let i = 0; i < 1000; i++) parseLatLonPair(`1${' '.repeat(60)}x`); })).toBeLessThan(50);
  });
});

describe('pasting into the location search', () => {
  beforeEach(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.document = { createElement: (tag: string) => new FakeEl(tag), body: new FakeEl('body') };
    g.HTMLInputElement = class {};
    g.HTMLAnchorElement = class {};
  });

  async function fields() {
    const { CatalogPanel } = await import('../src/ui/CatalogPanel');
    const root = new CatalogPanel({ onPickUrl: () => {} }).root as unknown as FakeEl;
    const [lat, lon] = root.allByClass('olv-catalog-input');
    const paste = (into: FakeEl, text: string): boolean => {
      let prevented = false;
      into.fire('paste', { clipboardData: { getData: () => text }, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    return { lat: lat!, lon: lon!, paste };
  }

  it('leaves a decimal-comma latitude to the field and keeps the longitude', async () => {
    const f = await fields();
    f.lon.value = '13.40';
    expect(f.paste(f.lat, '52,52')).toBe(false);
    expect(f.lon.value).toBe('13.40');
    expect(f.lat.value).toBe('');
  });

  it('still fills both fields from a pair', async () => {
    const f = await fields();
    expect(f.paste(f.lat, '39.74, -104.99')).toBe(true);
    expect([f.lat.value, f.lon.value]).toEqual(['39.74', '-104.99']);
  });
});
