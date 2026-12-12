/**
 * sheetFontsFallbackWarn.test.ts: when the sheet fonts cannot be loaded, the
 * sheet falls back to Helvetica and says so in the console, so a PDF set in a
 * standard font is not a silent surprise. The PDF itself is the same either way.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { embedSheetFonts } from '../src/export/sheetKit/fonts';

afterEach(() => { vi.restoreAllMocks(); });

describe('sheet font fallback', () => {
  it('warns once with the cause when the fonts do not load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cause = new Error('offline');
    const fonts = await embedSheetFonts(await PDFDocument.create(), () => Promise.reject(cause));
    expect(fonts.fallback).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('OpenLiDARViewer: sheet fonts did not load; Helvetica used.', cause);
  });
});
