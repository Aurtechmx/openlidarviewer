/**
 * mapSheetStyledMarks.test.ts: the annotation list of a Light or Dark map
 * sheet, on sheet one and on the continuation sheets.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { embedSheetFonts, type SheetFonts } from '../src/export/sheetKit/fonts';
import { sheetTextWidth } from '../src/export/sheetKit/primitives';
import { SHEET_TYPE, sheetTokens } from '../src/export/sheetKit/tokens';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { buildAnnotationReport, type AnnotationReportRow } from '../src/render/measure/annotationReportTable';
import { annotationCounts, annotationLines, measurementLines } from '../src/render/measure/mapSheetStyledMarks';

const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
const fromDisk = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, name)));

let f: SheetFonts;
beforeAll(async () => { f = await embedSheetFonts(await PDFDocument.create(), fromDisk); });

const t = sheetTokens('light');
const words = mapSheetWords();
const text = (rows: readonly AnnotationReportRow[], counts?: Readonly<Record<string, number>>): string =>
  annotationLines(rows, 400, 1, t, f, words, counts).map((l) => l.text).join('\n');

describe('map sheet annotation list', () => {
  it('prints one ellipsis on a note that was cut', () => {
    const rows = buildAnnotationReport([{ type: 'issue', title: 'Culvert', note: 'x'.repeat(200) } as never], {}).rows;
    expect(rows[0]!.noteTruncated).toBe(true);
    const out = text(rows);
    expect(out).toContain('…');
    expect(out).not.toContain('...');
    expect(out).not.toContain('……');
  });

  it('group headings count every annotation of the type, also when the list continues', () => {
    const rows: AnnotationReportRow[] = Array.from({ length: 10 }, (_, i) => ({ index: i + 1, type: 'issue', title: `Issue ${i + 1}`, note: '', noteTruncated: false }));
    const counts = annotationCounts(rows);
    expect(text(rows.slice(0, 6), counts)).toMatch(/^Issues \(10\)/);
    expect(text(rows.slice(6), counts)).toMatch(/^Issues \(10\)/);
    // Without totals the slice counts itself, as a list that fits does.
    expect(text(rows.slice(0, 6))).toMatch(/^Issues \(6\)/);
  });
});

describe('a typed name or note without spaces, wider than its list', () => {
  const LONG = `north-wing_${'culvert-outlet_'.repeat(8)}level-2`;
  const SIZE = SHEET_TYPE.note;

  it('breaks at the edge of the annotation list, whole', () => {
    const lines = annotationLines([{ index: 1, type: 'issue', title: LONG, note: '', noteTruncated: false }], 200, 1, t, f, words);
    expect(lines.slice(1).map((l) => l.text).join('').replace(/\s/g, '')).toBe(`1.${LONG}`);
    for (const l of lines) expect(l.indent + sheetTextWidth(l.text, l.font, SIZE, f), l.text).toBeLessThanOrEqual(200);
  });

  it('breaks at the edge of the measurement list, whole', () => {
    const lines = measurementLines([{ name: LONG, value: '12.00 m', grade: 'green', notes: [] } as never], 0, 200, 1, t, f, words);
    expect(lines.filter((l) => l.font === f.sansBold).map((l) => l.text).join('')).toBe(LONG);
    for (const l of lines) expect(l.indent + sheetTextWidth(l.text, l.font, SIZE, f), l.text).toBeLessThanOrEqual(200);
  });
});
