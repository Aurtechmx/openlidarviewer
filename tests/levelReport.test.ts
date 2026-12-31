import { describe, expect, it } from 'vitest';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import { SPACE_REPORT_TEXT } from '../src/i18n/deliverables/spaceReport';
import { buildSpaceReportPdf } from '../src/render/measure/spaceReportPdf';
import { sampleStridedTerrain } from '../src/render/terrainStreamSample';
import { classifyScanShape } from '../src/terrain/scanShape';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { buildSpaceReportContent } from '../src/terrain/space/spaceReportLayout';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { extractTextOps } from './pdfTextOps';

// Integer dimensions are decimetres. Return coordinates are metres.
function room(w: number, d: number, h: number, base: number): number[] {
  const xyz: number[] = [];
  for (let i = 0; i <= w; i++) {
    for (let j = 0; j <= d; j++) {
      xyz.push(i / 10, j / 10, base, i / 10, j / 10, base + h / 10);
    }
  }
  for (let k = 1; k < h; k++) {
    const z = base + k / 10;
    for (let i = 0; i <= w; i++) xyz.push(i / 10, 0, z, i / 10, d / 10, z);
    for (let j = 1; j < d; j++) xyz.push(0, j / 10, z, w / 10, j / 10, z);
  }
  return xyz;
}

const lower = room(140, 80, 30, 0);
const upper = room(80, 50, 25, 3.3);
const pos = new Float32Array(lower.concat(upper));
const settings = { upAxis: 'z', spaceKind: 'interior', unitKnown: true, unitToMetres: 1 } as const;
const space = spaceMetrics(pos, settings);
const floorPlan = extractFloorPlan(pos, settings);

describe('Multi-level interior estimates', () => {
  it('preserves the span while withholding room figures in either point order', () => {
    expect(pos.length / 3).toBe(50104);
    for (const points of [pos, new Float32Array(upper.concat(lower))]) {
      expect(classifyScanShape(points)).toMatchObject({ spaceKind: 'interior', up: 'z' });
      const result = spaceMetrics(points, settings);
      expect(result.storyCount).toBe(2);
      expect(result.dims.heightM).toBeCloseTo(5.8, 4);
      expect(result.ceilingHeightM).toBeNull();
      expect(result.enclosedVolumeM3).toBeNull();
      expect(result.planes.ceilingPresent).toBe(true);
    }
  });

  it('recovers separate estimates and plans using the existing clip sampler', () => {
    const ranges = [
      { lo: -0.05, hi: 3.15, h: 3, w: 14, d: 8 },
      { lo: 3.15, hi: 5.85, h: 2.5, w: 8, d: 5 },
    ];
    let count = 0;
    for (const { lo, hi, h, w, d } of ranges) {
      const subset = sampleStridedTerrain([{ pos }], [], pos.length / 3, 60000, false, {
        clip: { enabled: true, mode: 'keep-inside',
          box: { min: [-0.1, -0.1, lo], max: [14.1, 8.1, hi] } },
      });
      if (!subset || subset.sampled) throw new Error('Expected a complete level');
      count += subset.positions.length / 3;
      const level = spaceMetrics(subset.positions, settings);
      expect(level.storyCount).toBe(1);
      expect(level.ceilingHeightM).not.toBeNull();
      expect(Math.abs(level.ceilingHeightM! - h)).toBeLessThan(0.1);
      expect(level.enclosedVolumeM3).toBeGreaterThan(0);
      const plan = extractFloorPlan(subset.positions, settings);
      expect(plan.widthM).toBeCloseTo(w, 1);
      expect(plan.depthM).toBeCloseTo(d, 1);
    }
    expect(count).toBe(pos.length / 3);
  });

  for (const { id, numberStyle } of EXPORT_LANGUAGES) {
    it('explains the omitted figures in ' + id, async () => {
      const locale = { lang: id, numberStyle };
      const words = SPACE_REPORT_TEXT[id];
      const content = buildSpaceReportContent({ space, locale });
      const rows = content.sections.flatMap(s => s.rows);
      for (const label of [words.ceilingHeight, words.enclosedVolume]) {
        expect(rows.find(row => row.label === label)?.value).toBe('—');
      }
      const bytes = await buildSpaceReportPdf({ space, floorPlan, name: 'Two levels', locale });
      const text = (await extractTextOps(bytes)).map(o => o.text).join(' ').replace(/\s+/g, ' ');
      expect(text).toContain(words.noteMultipleLevels);
      expect(text).not.toContain(words.noteCloseSurface);
      const near = buildSpaceReportContent({ space: { ...space, notes: [{ code: 'close-surface' }], reasons: [SPACE_REPORT_TEXT.en.noteCloseSurface] }, locale });
      expect(JSON.stringify(near)).toContain(JSON.stringify(words.noteCloseSurface).slice(1, -1));
      expect(text).not.toMatch(/\b639 m|\b5[.,]7 m\b/);
    }, 30000);
  }
});
