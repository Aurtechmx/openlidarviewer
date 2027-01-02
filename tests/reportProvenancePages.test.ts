/**
 * reportProvenancePages.test.ts
 *
 * The provenance block closes a space or terrain report. Its length follows the
 * scans: each truncated file adds a line with its name, and a file name can be
 * wider than the page and hold no space. Every line of it is on a page, inside
 * the margins and clear of the closing note, whole and in order.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import { SPACE_REPORT_TEXT } from '../src/i18n/deliverables/spaceReport';
import { buildSpaceReportPdf, type SpaceReportPdfInput } from '../src/render/measure/spaceReportPdf';
import { buildTerrainReportPdf } from '../src/render/measure/terrainReportPdf';
import type { TerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { buildSpaceReportContent } from '../src/terrain/space/spaceReportLayout';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { winAnsiSafe, wrapStampLine } from '../src/winAnsiText';
import { drawn, type Line } from './support/drawnLines';

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
const STYLES = ['classic', 'light', 'dark'] as const;
type Style = (typeof STYLES)[number];
const render = (style: Style): object => (style === 'classic' ? {} : { style, loadFont });
/** The size the block is set in. */
const SIZE = { classic: 7.5, light: 8.5, dark: 8.5 } as const;
const M = 48;

const points: number[] = [];
for (let x = 0; x <= 10; x += 0.1) for (let y = 0; y <= 8; y += 0.1) points.push(x, y, 0, x, y, 2.5);
for (let z = 0; z <= 2.5; z += 0.05) {
  for (let x = 0; x <= 10; x += 0.05) points.push(x, 0, z, x, 8, z);
  for (let y = 0; y <= 8; y += 0.05) points.push(0, y, z, 10, y, z);
}
const room = Float32Array.from(points);
const space = spaceMetrics(room, { upAxis: 'z', spaceKind: 'interior' });
const floorPlan = extractFloorPlan(room, { upAxis: 'z' });

const SPACED = (i: number): string => `Reach ${i} mobile mapping of the north wing, floor 2, final survey with the reprojected control points`;
const UNBROKEN = (i: number): string => `reach-${i}_mobile-mapping_building-north-wing_floor-2_survey-final_reprojected_${'and-clipped_'.repeat(6)}`;
const cutScans = (n: number, name: (i: number) => string, more: Partial<SpaceReportPdfInput> = {}): SpaceReportPdfInput => {
  const truncations = Array.from({ length: n }, (_, i) => ({ name: name(i), truncation: { read: 400_000 + i, declared: 90_000_000 } }));
  return { space, name: name(0), combinedWith: truncations.slice(1).map((t) => t.name), truncations, floorPlan, generatedAt: '2026-01-01T00:00:00.000Z', ...more };
};

const packed = (s: string): string => winAnsiSafe(s).replace(/\s+/g, '');
const pagesOf = (lines: readonly Line[]): Line[][] => [...new Set(lines.map((l) => l.page))].map((p) => lines.filter((l) => l.page === p));

/** Every line is inside the margins of its page. */
function expectOnPages(lines: readonly Line[], top: number): void {
  for (const l of lines) {
    expect(l.y, l.text).toBeGreaterThanOrEqual(M - 4);
    expect(l.y, l.text).toBeLessThanOrEqual(top);
    expect(l.right, l.text).toBeLessThanOrEqual(l.pageWidth - M + 0.01);
  }
}

/** Every provenance line is drawn whole, no two meet, and the closing note stands clear below them. */
function expectBlock(lines: readonly Line[], style: Style, provenance: readonly string[], note: string): void {
  const closing = lines.at(-1)!;
  expect(packed(closing.text)).toBe(packed(note));
  const block = lines.slice(0, -1).filter((l) => l.size === SIZE[style]);
  const text = packed(block.map((l) => l.text).join(''));
  // Light and Dark draw the key and the value apart, so each is looked for by itself.
  for (const line of provenance) for (const part of line.split(/ {2,}/)) expect(text, part.slice(0, 60)).toContain(packed(part));
  for (const page of pagesOf(block)) {
    const ys = [...new Set(page.map((l) => l.y))].sort((a, b) => b - a);
    ys.slice(1).forEach((y, i) => expect(ys[i]! - y).toBeGreaterThanOrEqual(SIZE[style]));
    expect(ys.at(-1)! - closing.y).toBeGreaterThanOrEqual(12);
  }
}

describe('the provenance block of a space report with many truncated scans', () => {
  for (const style of STYLES) {
    it.each([
      ['names of words', 60, SPACED],
      ['names without spaces', 60, UNBROKEN],
      ['names without spaces', 12, UNBROKEN],
    ])(`is whole and on its pages, ${style}, %s, %i scans`, async (_n, count, name) => {
      const input = cutScans(count, name);
      const lines = await drawn(() => buildSpaceReportPdf(input, render(style)));
      const { provenance, provenanceLines } = buildSpaceReportContent(input);
      expectOnPages(lines, 792 - M + 1);
      expectBlock(lines, style, provenanceLines, provenance.notSurveyGrade);
    }, 120_000);

    it(`opens each further page with its heading in every language, ${style}`, async () => {
      for (const { id, numberStyle } of EXPORT_LANGUAGES) {
        const input = cutScans(60, SPACED, { locale: { lang: id, numberStyle } });
        const pages = pagesOf(await drawn(() => buildSpaceReportPdf(input, render(style))));
        const { provenanceTitle, continued } = SPACE_REPORT_TEXT[id];
        // The block starts with the software's name.
        const further = pages.slice(pages.findIndex((p) => p.some((l) => l.text.includes('OpenLiDARViewer'))) + 1);
        expect(further.length, id).toBeGreaterThanOrEqual(1);
        for (const p of further) expect(p[0]!.text).toBe(winAnsiSafe(`${provenanceTitle}${continued}`));
      }
    }, 120_000);
  }

  it('leaves no page of a report empty', async () => {
    for (const style of STYLES) for (const page of pagesOf(await drawn(() => buildSpaceReportPdf(cutScans(60, UNBROKEN), render(style))))) {
      expect(page.length).toBeGreaterThan(5);
    }
  }, 120_000);
});

describe('the provenance block of a terrain report longer than a page', () => {
  const content: TerrainReportContent = {
    title: 'Terrain report', subtitle: 'Terrain', sections: [], warnings: [], howToImprove: [], definitions: [], products: [], verdicts: [],
    provenanceLines: ['Software  OpenLiDARViewer 0', `Source  ${UNBROKEN(0)}`, ...Array.from({ length: 90 }, (_, i) => `Line ${i}  ${SPACED(i)}`), `Evidence  ${UNBROKEN(1)}`],
    notSurveyGrade: 'Suitability: not survey-grade unless validated against ground-truth control.',
  } as unknown as TerrainReportContent;

  it.each(STYLES)('is whole and on its pages, %s', async (style) => {
    const lines = await drawn(() => buildTerrainReportPdf(content, undefined, render(style)));
    expectOnPages(lines, 841.89 - M + 1);
    expectBlock(lines, style, content.provenanceLines, content.notSurveyGrade);
    expect(pagesOf(lines).filter((p) => p[0]!.text === 'Provenance (continued)').length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it.each(['light', 'dark'] as const)('keeps the lines of one row on one page, %s', async (style) => {
    const lines = await drawn(() => buildTerrainReportPdf(content, undefined, render(style)));
    const further = pagesOf(lines).filter((p) => p[0]!.text === 'Provenance (continued)');
    for (const p of further) expect(content.provenanceLines.some((l) => l.startsWith(`${p[1]!.text}  `)), p[1]!.text).toBe(true);
  }, 60_000);
});

describe('a stamp line with a run wider than the line', () => {
  const font = { widthOfTextAtSize: (s: string, size: number): number => s.length * size };
  const NAME = 'abcdefghijklmnopqrstuvwxyz';

  it('breaks inside the run, and every line fits', () => {
    const out = wrapStampLine(font, `Source  ${NAME} end`, 12, 1, 2);
    expect(out).toEqual(['Source ', 'abcdefghij', 'klmnopqrst', 'uvwxyz end']);
  });

  it('breaks at a space while one fits, and keeps the spacing inside a line', () => {
    expect(wrapStampLine(font, 'Key  one two three', 12, 1, 2)).toEqual(['Key  one two', 'three']);
    expect(wrapStampLine(font, 'Key  Value', 12, 1, 2)).toEqual(['Key  Value']);
  });

  it('puts one character on a line that holds none', () => {
    expect(wrapStampLine(font, 'abc', 0.5, 1, 0)).toEqual(['a', 'b', 'c']);
  });
});
