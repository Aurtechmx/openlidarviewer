import { describe, expect, it } from 'vitest';
import { profileRulerText, readProfileRuler } from '../src/render/measure/profileRuler';
import { ProfileSectionBuilder, type ProfileSectionPoints } from '../src/render/measure/profileSectionBuilder';
import { drawProfileLinkOverlay, type ProfileLinkOverlayContext } from '../src/render/measure/profileLinkOverlay2d';

const US_FT = 1200 / 3937;

/** Two returns 0.8 along, 0.6 up and `across` apart. */
function pair(across = 0): ProfileSectionPoints {
  const b = new ProfileSectionBuilder();
  b.beginSource(0, null, 2);
  b.push(0, 2, 10, 0);
  b.push(1, 2.8, 10.6, across);
  return b.finish();
}
const METRES = { horizontalToMetres: 1, verticalToMetres: 1 };

describe('distance between two returns of a section', () => {
  it('reads 1.00 m for 0.80 m along and 0.60 m up', () => {
    const r = readProfileRuler(pair(), 0, 1, METRES)!;
    expect(r.alongM).toBeCloseTo(0.8, 6);
    expect(r.upM).toBeCloseTo(0.6, 6);
    expect(r.sectionM).toBeCloseTo(1, 6);
    expect(r.spatialM).toBeCloseTo(1, 6);
  });

  it('keeps the offset across the line out of the section length and in the 3D one', () => {
    const r = readProfileRuler(pair(0.5), 0, 1, METRES)!;
    expect(r.sectionM).toBeCloseTo(1, 6);
    expect(r.spatialM).toBeCloseTo(Math.sqrt(1.25), 6);
    expect(r.acrossM).toBeCloseTo(0.5, 6);
  });

  it('scales height by its own unit', () => {
    const r = readProfileRuler(pair(), 0, 1, { horizontalToMetres: 1, verticalToMetres: 0.3048 })!;
    expect(r.upM).toBeCloseTo(0.18288, 6);
    expect(r.sectionM).toBeCloseTo(Math.hypot(0.8, 0.18288), 6);
  });

  it('writes one line, with the direction from the selected return', () => {
    expect(profileRulerText(pair(), 0, 1, METRES)).toBe(
      'From selected: 1.000 m in section · 1.000 m in 3D · along 0.800 m · across 0.000 m · up 0.600 m');
    expect(profileRulerText(pair(), 1, 0, METRES)).toContain('down 0.600 m');
  });

  it('reads a larger depth as lower', () => {
    expect(profileRulerText(pair(), 0, 1, { ...METRES, depth: true })).toContain('down 0.600 m');
  });

  it('writes feet, and US survey feet by name', () => {
    expect(profileRulerText(pair(), 0, 1, METRES, 'imperial')).toContain('3.28 ft in section');
    expect(profileRulerText(pair(), 0, 1, { horizontalToMetres: US_FT, verticalToMetres: US_FT }, 'imperial', 'us')).toContain('1.00 US ft in section');
  });

  it('says when the height unit is not declared', () => {
    expect(profileRulerText(pair(), 0, 1, { ...METRES, heightAssumed: true })).toContain('(height unit not declared)');
  });

  it('gives no figure without both units, and nothing for one return', () => {
    for (const scale of [{ horizontalToMetres: null, verticalToMetres: 1 }, { horizontalToMetres: 1, verticalToMetres: null }, { horizontalToMetres: 1, verticalToMetres: NaN }]) {
      expect(readProfileRuler(pair(), 0, 1, scale)).toBeNull();
      expect(profileRulerText(pair(), 0, 1, scale)).toBe('Distance not given: the unit is unknown');
    }
    expect(profileRulerText(pair(), 1, 1, METRES)).toBe('');
  });
});

describe('the measured line on the plot', () => {
  function lines(hover: { x: number; y: number } | null, locked: { x: number; y: number } | null): string[] {
    const seen: string[] = [];
    let from = '';
    const ctx: ProfileLinkOverlayContext = {
      strokeStyle: '', lineWidth: 1, globalAlpha: 1,
      setTransform() {}, clearRect() {}, beginPath() {}, closePath() {}, stroke() {},
      moveTo(x, y) { from = `${x},${y}`; },
      lineTo(x, y) { seen.push(`${from}>${x},${y}`); },
    };
    drawProfileLinkOverlay(ctx, { widthPx: 100, heightPx: 80, devicePixelRatio: 1, hover, locked });
    return seen;
  }

  it('joins the selected return to the one under the pointer, and only then', () => {
    expect(lines({ x: 60, y: 20 }, { x: 10, y: 50 })).toContain('10,50>60,20');
    expect(lines({ x: 60, y: 20 }, null)).not.toContain('10,50>60,20');
    expect(lines(null, { x: 10, y: 50 })).not.toContain('10,50>60,20');
  });
});
