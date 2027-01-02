/**
 * longScanNameOnSheets.test.ts
 *
 * A scan name can be longer than the page is wide, and the end of it says
 * which part was measured: "-clip" for a clip box, "-level-2" for one level.
 * Every printed title keeps all of it on the page, and the title block of the
 * plan sheet, which has one line, keeps the end. A name in Chinese, Japanese or
 * Korean is as wide as twice as many Latin letters.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSpaceReportPdf } from '../src/render/measure/spaceReportPdf';
import { generateReport } from '../src/report';
import { composeReportInputs } from '../src/report/ReportAssetComposer';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { estimatedWidth, floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { drawn, expectWholeTitle, type Line } from './support/drawnLines';

/** Without and with spaces to break at. */
const LONG = `site-${'building-north-wing-'.repeat(8)}floor-plan-survey-clip-level-2`;
const SPACED = `Site ${'building north wing '.repeat(8)}floor plan survey-clip-level-2`;
const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));

const floor: number[] = [];
for (let x = 0; x <= 10; x += 0.1) for (let y = 0; y <= 8; y += 0.1) floor.push(x, y, 0, x, y, 2.5);
for (let z = 0; z <= 2.5; z += 0.05) {
  for (let x = 0; x <= 10; x += 0.05) floor.push(x, 0, z, x, 8, z);
  for (let y = 0; y <= 8; y += 0.05) floor.push(0, y, z, 10, y, z);
}
const room = Float32Array.from(floor);
const space = spaceMetrics(room, { upAxis: 'z', spaceKind: 'interior' });
const plan = extractFloorPlan(room, { upAxis: 'z' });

describe('a scan name longer than the page is wide', () => {
  for (const style of ['classic', 'light', 'dark'] as const) {
    it.each([['one word', LONG], ['words', SPACED]])(`is whole in the title of the space report, ${style}, %s`, async (_, name) => {
      expectWholeTitle(await drawn(() => buildSpaceReportPdf({ space, name }, style === 'classic' ? {} : { style, loadFont })), name);
    }, 60_000);
  }

  it('moves nothing in the space report while it fits on one line', async () => {
    const at = async (name: string): Promise<number> => (await drawn(() => buildSpaceReportPdf({ space, name })))[1]!.y;
    const short = await at('Room');
    expect(await at('site-building-north-wing-level-2')).toBe(short);
    expect(await at(LONG)).toBeLessThan(short);
  });

  const scanReport = (name: string): Promise<Line[]> => drawn(() => generateReport(composeReportInputs({
    templateId: 'survey-summary', title: 'Survey Summary', subtitle: name, visuals: [], annotations: [], measurements: [], unitSystem: 'metric' as never,
    metadata: { fileName: 'scan.ply', format: 'PLY', sourcePointCount: 1000, width: 10, depth: 8, height: 2.5, density: 12.5, hasRgb: false, hasIntensity: false, hasClassification: false } as never,
  })));

  it('is whole under the title of the scan report', async () => {
    expectWholeTitle(await scanReport(LONG), LONG);
  });

  it.each([
    ['space report', (name: string) => drawn(() => buildSpaceReportPdf({ space, name }))],
    ['scan report', scanReport],
  ])('goes on to the next page of the %s when it is longer than one', async (_, build) => {
    const name = 'north-wing-'.repeat(500);
    const lines = (await build(name)).filter((l) => l.size >= 14 && l.text.length > 8 && name.includes(l.text));
    expect(lines.map((l) => l.text).join('')).toBe(name);
    for (const l of lines) expect(l.y).toBeGreaterThan(40);
  }, 60_000);
});

describe('the heading of the plan sheet', () => {
  const heading = (name: string, width?: number): { attrs: string; text: string } => {
    const [, attrs, text] = /<text ([^>]*font-size="18"[^>]*)>([^<]*)<\/text>/.exec(floorPlanSvg(plan, { title: name, ...(width ? { width } : {}) }))!;
    return { attrs: attrs!, text: text! };
  };

  it('holds a name wider than the sheet inside it, whole', () => {
    for (const width of [undefined, 720]) {
      const { attrs, text } = heading(LONG, width);
      expect(text).toBe(LONG);
      // The arrow of the scan axis stands at the right end of the same row.
      expect(Number(/textLength="(\d+)"/.exec(attrs)?.[1])).toBeLessThanOrEqual((width ?? 1120) - 2 * 36 - 24);
    }
  });

  it('draws a name that fits as it is', () => {
    expect(heading('site-building-north-wing-level-2').attrs).not.toContain('textLength');
  });
});

describe('the title block of the plan sheet', () => {
  const title = (name: string): { text: string; attrs: string } => {
    const svg = floorPlanSvg(plan, { title: name, dateText: '2026-06-05' });
    const [, attrs, text] = /class="title-block">.*?<text ([^>]*)>([^<]*)<\/text>/.exec(svg)!;
    return { text: text!, attrs: attrs! };
  };

  it('keeps the end of a long name, which says what was measured', () => {
    for (const end of ['-level-2', '-clip-level-10', '-clip']) {
      const { text } = title(`site-building-north-wing-first-floor${end}`);
      expect(text.endsWith(end)).toBe(true);
      expect(text.startsWith('site-building-')).toBe(true);
      expect(text).toContain('…');
      expect(text).toHaveLength(34);
    }
  });

  it('cuts between characters, not inside one', () => {
    const { text } = title(`${'a'.repeat(18)}\u{1F3E0}${'b'.repeat(20)}\u{1F3E0}${'c'.repeat(13)}`);
    expect(text).toBe(`${'a'.repeat(18)}\u{1F3E0}…\u{1F3E0}${'c'.repeat(13)}`);
  });

  it('prints a name that fits as it is', () => {
    expect(title('north-wing-first-floor-survey-lvl2').text).toBe('north-wing-first-floor-survey-lvl2');
    expect(title('Room').attrs).not.toContain('textLength');
  });

  it('holds a name in capitals inside the box', () => {
    const { text, attrs } = title('MUSEUM_WORKSHOP_MAIN_HALL_NORTHWEST-clip');
    expect(text.endsWith('NORTHWEST-clip')).toBe(true);
    expect(estimatedWidth(text, 11)).toBeGreaterThan(216);
    expect(attrs).toContain('textLength="216"');
  });
});

describe('a scan name in wide characters on the plan sheet', () => {
  const CHINESE = '博物馆北翼一层大厅移动测绘最终成果重投影裁剪二层平面';
  const svg = (name: string, combinedWith?: string[]): string => floorPlanSvg(plan, {
    title: name, dateText: '2026-06-05', ...(combinedWith ? { basis: { basename: name, combinedWith } } : {}),
  } as Parameters<typeof floorPlanSvg>[1]);

  it.each([
    ['Chinese', CHINESE],
    ['Japanese kana', 'ミュージアムノースウイング'],
    ['full-width letters', 'ＮＯＲＴＨ　ＷＩＮＧ'],
    ['Korean', '박물관북쪽별관일층'],
    ['Korean in parts, as some file systems store it', '박물관북쪽별관일층'.normalize('NFD')],
    ['characters outside the first plane', '𠮷𠮷𠮷'],
    ['emoji', '🏠🏔🚁'],
  ])('counts one em for each character: %s', (_, name) => {
    expect(estimatedWidth(name, 10)).toBeCloseTo([...name.normalize('NFC')].length * 10, 6);
  });

  it('leaves the estimate of other names as it was', () => {
    expect(estimatedWidth('Room 12', 10)).toBeCloseTo((0.7 + 2 * 0.555 + 0.85 + 0.3 + 2 * 0.555) * 10, 6);
    expect(estimatedWidth('Línea'.normalize('NFD'), 10)).toBeCloseTo(estimatedWidth('Línea', 10), 6);
  });

  it('is held inside the title block and the sheet', () => {
    expect([...CHINESE].length).toBe(26);
    expect(/class="title-block">.*?<text ([^>]*)>/.exec(svg(CHINESE))![1]).toContain('textLength="216"');
    expect(/<text ([^>]*font-size="18"[^>]*)>/.exec(svg(CHINESE.repeat(3)))![1]).toContain('textLength=');
    expect(/class="title-block">.*?<text ([^>]*)>/.exec(svg('博物馆北翼'))![1]).not.toContain('textLength');
  });

  it.each([
    ['wide characters', CHINESE.repeat(3)],
    ['letters without a space', `${LONG}-${'annex-'.repeat(12)}`],
    ['capital letters without a space', 'MUSEUM_NORTH_WING_'.repeat(14)],
    ['names in capital letters, one after the other', 'MUSEUM_NORTH_WING_MOBILE_MAPPING_LEVEL_2_FINAL_CLIPPED'],
  ])('keeps the scans of a combined plan inside the foot of the sheet: %s', (_, name) => {
    const others = [1, 2, 3].map((i) => `${i}${name}`);
    const foot = [...svg('Room', others).matchAll(/<text [^>]*font-size="(9\.5|10)"[^>]*>([^<]*)<\/text>/g)].map((m) => ({ size: Number(m[1]), text: m[2]! }));
    const all = foot.map((l) => l.text).join('').replace(/\s/g, '');
    for (const other of others) expect(all).toContain(other.replace(/\s/g, ''));
    for (const l of foot) expect(estimatedWidth(l.text, l.size), l.text).toBeLessThanOrEqual(1120 - 2 * 36);
  });

  it('prints a Korean name stored in parts as the same name stored whole', () => {
    const name = '박물관북쪽별관일층이동측량최종본';
    const sheet = (n: string): string => svg(n, [1, 2, 3].map((i) => `${i}${n.repeat(5)}`));
    expect(sheet(name.normalize('NFD')).normalize('NFC')).toBe(sheet(name));
    expect(/class="title-block">.*?<text [^>]*>([^<]*)</.exec(sheet(name.normalize('NFD')))![1]!.normalize('NFC')).toBe(name);
  });
});
