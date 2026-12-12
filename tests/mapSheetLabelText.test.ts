/**
 * Contour labels are in the map sheet's text layer once per placement.
 *
 * The Light and Dark sheets draw each index label on a halo in the paper
 * colour. The halo was eight offset copies of the label drawn as text, so a
 * PDF reader found every elevation nine times. The halo is now filled glyph
 * outlines; only the label on top is text. Classic has no halo.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFPage, StandardFonts, degrees, rgb } from 'pdf-lib';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { MapSheetInput } from '../src/render/measure/mapSheetPdf';
import { buildContourSheetPdf } from '../src/render/measure/mapSheetStyled';
import { drawTextHalo } from '../src/export/sheetKit/textHalo';

const captured: Array<Array<{ text: string }>> = [];
vi.mock('../src/terrain/contourStudio/contourLabelEngine', async (orig) => {
  const m = await orig<typeof import('../src/terrain/contourStudio/contourLabelEngine')>();
  return {
    ...m,
    placeContourLabels: (...a: Parameters<typeof m.placeContourLabels>) => {
      const r = m.placeContourLabels(...a);
      captured.push(r.labels.map((l) => ({ text: l.text })));
      return r;
    },
  };
});

const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, n)));

function scene(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 90; x += 0.8) {
    for (let y = 0; y <= 60; y += 0.8) {
      const ex = (x - 45) / 44, ey = (y - 30) / 28;
      if (ex * ex + ey * ey > 1) continue;
      pts.push({ x, y, z: 100 + 0.4 * x + 6 * Math.sin(x / 11) * Math.cos(y / 13) });
    }
  }
  return pts;
}

async function pageText(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false, standardFontDataUrl: join(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/' }).promise;
  const page = await doc.getPage(1);
  const tc = await page.getTextContent();
  await doc.cleanup();
  return tc.items.map((i) => ('str' in i ? i.str : '')).filter((s) => s.trim() !== '');
}

afterEach(() => { vi.restoreAllMocks(); captured.length = 0; });

describe('contour labels in the PDF text layer', () => {
  const r = analyseContours(scene(), { cellSizeM: 1, crs: 'EPSG:32612', verticalDatum: 'EPSG:5703' } as never);
  const input = (style: 'light' | 'dark' | 'classic'): MapSheetInput => ({
    model: r.model, labels: r.labels, worldOrigin: { x: 412000, y: 4501000, z: 0 },
    crs: 'WGS 84 / UTM zone 12N', verticalDatum: 'NAVD88', linearUnit: 'metre',
    readiness: 'previewOnly', title: 'Test site', generatedAt: new Date('2026-11-20T12:00:00Z'),
    sheet: 'letter', orientation: 'landscape', style,
  });

  for (const style of ['light', 'dark', 'classic'] as const) {
    it(`${style}: each label text is extractable once per drawn label`, async () => {
      const calls: string[] = [];
      const orig = PDFPage.prototype.drawText;
      vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, text: string, o?: Parameters<PDFPage['drawText']>[1]) {
        calls.push(text);
        return orig.call(this, text, o);
      });
      const bytes = await buildContourSheetPdf(input(style), { loadFont });
      const placed = new Set(captured.flat().map((l) => l.text));
      expect(placed.size).toBeGreaterThan(1);
      const items = await pageText(bytes);
      for (const t of placed) {
        const placements = captured.flat().filter((l) => l.text === t).length;
        expect(items.filter((s) => s === t).length, `"${t}" in the text layer`).toBe(placements);
        expect(calls.filter((s) => s === t).length, `"${t}" drawn as text`).toBe(placements);
      }
    }, 120_000);
  }
});

describe('the halo outline sits where the text copies sat', () => {
  const OFFSETS = [[-0.7, 0], [0.7, 0], [0, -0.7], [0.5, 0.5]] as const;

  it('each offset copy of the first glyph starts at the page point a drawText copy would use', async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const bytes = await loadFont('figtree/Figtree-Bold.ttf');
    const font = await doc.embedFont(bytes, { subset: true, customName: 'Figtree-Bold', features: { tnum: true } });
    const page = doc.addPage([400, 400]);
    let d = '';
    let o: { x: number; y: number; scale: number; rotate: { angle: number } } | null = null;
    vi.spyOn(PDFPage.prototype, 'drawSvgPath').mockImplementation(function (path: string, opts?: Parameters<PDFPage['drawSvgPath']>[1]) {
      d = path; o = opts as never;
    });
    const textSpy = vi.spyOn(PDFPage.prototype, 'drawText');
    const size = 7, angle = 30, x = 120, y = 80;
    drawTextHalo(page, '97.5', { x, y, size, font, color: rgb(1, 1, 1), rotate: degrees(angle) }, OFFSETS);
    expect(textSpy).not.toHaveBeenCalled();
    expect(o).not.toBeNull();
    const fk = fontkit.create(bytes);
    const g = fk.layout('97.5', { tnum: true } as never).glyphs[0]!;
    const cmds = (g.path as unknown as { commands: Array<{ command: string; args: number[] }> }).commands;
    const m0 = cmds.find((cm) => cm.command === 'moveTo')!.args;
    const k = size / fk.unitsPerEm;
    const rad = (angle * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
    // Each offset copy starts with that glyph's first moveTo; read them in order.
    const starts = [...d.matchAll(/M(-?[\d.]+) (-?[\d.]+)/g)].map((mm) => [Number(mm[1]), Number(mm[2])]);
    const perCopy = starts.length / OFFSETS.length;
    OFFSETS.forEach(([dx, dy], i) => {
      const [px, py] = starts[i * perCopy]!;
      // pdf-lib: translate(x, y), rotate, scale(k, -k).
      const lx = px * k, ly = -py * k;
      const pageX = x + lx * c - ly * s, pageY = y + lx * s + ly * c;
      // drawText at (x + dx, y + dy), rotated about that point.
      const wantX = x + dx + k * (m0[0]! * c - m0[1]! * s);
      const wantY = y + dy + k * (m0[0]! * s + m0[1]! * c);
      expect(pageX).toBeCloseTo(wantX, 2);
      expect(pageY).toBeCloseTo(wantY, 2);
    });
  });

  it('a standard font has no outlines here, so the halo falls back to text copies', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([400, 400]);
    const svg = vi.spyOn(PDFPage.prototype, 'drawSvgPath');
    const text = vi.spyOn(PDFPage.prototype, 'drawText');
    drawTextHalo(page, '97.5', { x: 10, y: 10, size: 7, font, color: rgb(1, 1, 1), rotate: degrees(0) }, OFFSETS);
    expect(svg).not.toHaveBeenCalled();
    expect(text).toHaveBeenCalledTimes(OFFSETS.length);
  });
});
