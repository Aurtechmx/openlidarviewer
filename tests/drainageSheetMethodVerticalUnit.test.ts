/**
 * drainageSheetMethodVerticalUnit.test.ts: the drainage sheet's Method record
 * names the unit the scan's heights are in. A foot scan's sheet prints its
 * heights in ft, so the record says ft and that the catchment figures were
 * converted to metres; a metre scan's record says metres.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFPage } from 'pdf-lib';
import { buildFlowDrainageSheetPdf, type FlowDrainageSheetOptions } from '../src/export/flowDrainageSheetPdf';
import { catchmentFrom } from '../src/simulation/flowPulse/flowPulseRunner';
import { RAINFALL_DEFAULT } from '../src/simulation/flowPulse/rationalDischarge';
import { t } from '../src/simulation/flowPulse/watershed/watershedStrings';
import type { ReportLanguage } from '../src/simulation/flowPulse/watershed/watershedReportModel';
import { verticalUnitLabel } from '../src/units/units';
import { buildValley } from './support/watershedValley';
import { encodeStoredPng } from './support/storedPng';

const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
const loadFont = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, name)));
const v = buildValley();
const outlet = v.model.sections[0]!.outlet;
afterEach(() => { vi.restoreAllMocks(); });

/** The Method record's vertical unit value as drawn: the text right after the row's label. */
async function methodVerticalValue(metresPerUnit: number, lang: ReportLanguage): Promise<string> {
  const texts: string[] = [];
  const draw = PDFPage.prototype.drawText;
  vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, text: string, p?: Parameters<PDFPage['drawText']>[1]) {
    texts.push(text);
    return draw.call(this, text, p);
  });
  const o: FlowDrainageSheetOptions = {
    basename: 'valley', dtm: v.dtm, verticalToMetres: metresPerUnit, verticalUnitLabel: verticalUnitLabel(metresPerUnit),
    rainfall: RAINFALL_DEFAULT, catchment: { mask: catchmentFrom(v.result, outlet), outletCell: outlet },
    generationDateIso: '2026-11-07T00:00:00.000Z', locale: { lang, numberStyle: 'point' },
  };
  await buildFlowDrainageSheetPdf(v.result, o, { loadFont, encodePng: encodeStoredPng });
  vi.restoreAllMocks();
  const i = texts.lastIndexOf(t(lang, 'method.vertical'));
  expect(i, 'Method record vertical unit row').toBeGreaterThanOrEqual(0);
  return texts[i + 1]!;
}

const LANGS: readonly ReportLanguage[] = ['en', 'es', 'pt', 'fr', 'de'];

describe('drainage sheet Method record vertical unit', () => {
  it('says metres for a metre scan', async () => {
    expect(await methodVerticalValue(1, 'en')).toBe('metres');
  });

  const CASES = [['international foot', 0.3048], ['US survey foot', 1200 / 3937]] as const;
  const PAIRS = CASES.flatMap(([n, f]) => LANGS.map((lang) => [n, lang, f] as const));
  it.each(PAIRS)('says ft and names the metre conversion for a %s scan, in %s', async (_n, lang, f) => {
    const value = await methodVerticalValue(f, lang);
    if (lang === 'en') expect(value).toBe('ft, catchment figures converted to metres');
    expect(value.startsWith('ft,'), `${lang}: ${value}`).toBe(true);
    expect(value).not.toBe(t(lang, 'method.verticalMetres'));
  }, 60_000);
});
