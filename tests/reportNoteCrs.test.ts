/**
 * The coordinate system a report prints beside the position of a note.
 *
 * A note is stored with the name its scan's system had when it was placed, and
 * the user can set another system for the scan after that. The report is written
 * in one system, the one it states for the scan, so every position in it carries
 * that name. The stored note keeps its own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PDFPage } from 'pdf-lib';
import { effectiveCrsName, generateReportPdf } from '../src/app/reportExport';
import { createAnnotation } from '../src/render/annotate/types';
import * as reportEngine from '../src/report';
import { buildAnnotationRows } from '../src/report/ReportAnnotationSection';
import { gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

beforeAll(installPage);

/** Place a note on the active scan `east` units in from its corner, stored with the name the scan's system has at the click. */
function pin(s: MixedScene, title: string, east: number): void {
  const [ox, oy, oz] = s.scans.activeCloud()!.sourceOrigin, crs = effectiveCrsName(s.crs.current());
  const localPosition = { x: east + 0.25, y: 5.25, z: 0.75 }, worldPosition = { x: ox + east + 0.25, y: oy + 5.25, z: oz + 0.75 };
  s.annotations.push(createAnnotation({ title, type: 'note', localPosition, worldPosition, ...(crs ? { crs } : {}) }));
}

const scanWithNote = (): MixedScene => {
  const s = openMixedScene();
  s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33));
  pin(s, 'Crack', 5);
  return s;
};
const setLocal = (s: MixedScene): void => {
  s.crs.setOverride({ override: { epsg: null, kind: 'local', localUnit: 'metre' }, detected: s.scans.activeCloud()!.metadata?.crs ?? undefined, source: 'las-vlr' });
};

/** The system beside each note of the report, by the rows its section is built from. */
const systems = async (s: MixedScene): Promise<(string | undefined)[]> => buildAnnotationRows((await s.report()).annotations).map((r) => r.crs);

describe('the position of a note in a report', () => {
  it('is named by the system the note was placed in while the scan keeps it', async () => {
    const s = scanWithNote();
    expect((await s.report()).metadata.crsName).toBe('WGS 84 / UTM zone 33N');
    expect(await systems(s)).toEqual(['WGS 84 / UTM zone 33N']);
  });

  it('is named by the system set for the scan after the note was placed', async () => {
    const s = scanWithNote();
    s.setCrs(32631);
    pin(s, 'Drain', 8);
    expect(s.annotations.map((n) => n.crs)).toEqual(['WGS 84 / UTM zone 33N', 'EPSG:32631']);
    expect((await s.report()).metadata.crsName).toBe('EPSG:32631');
    expect(await systems(s)).toEqual(['EPSG:32631', 'EPSG:32631']);
  });

  it('has no system when the scan is set to local coordinates', async () => {
    const s = scanWithNote();
    setLocal(s);
    expect((await s.report()).metadata.crsName).toBeUndefined();
    expect(await systems(s)).toEqual([undefined]);
  });

  it('takes the system of the scan when the note was placed before the scan had one', async () => {
    const s = openMixedScene();
    s.open(gridTile('a.las', [500_000, 4_500_000, 100], undefined));
    pin(s, 'Crack', 5);
    expect(s.annotations[0]!.crs).toBeUndefined();
    s.setCrs(32631);
    expect(await systems(s)).toEqual(['EPSG:32631']);
  });

  it('keeps the system of its scan beside a stream in another one', async () => {
    const s = scanWithNote();
    s.setCrs(32631);
    s.stream(UTM33);
    s.annotations[0] = { ...s.annotations[0]!, owner: { layerId: 'layer-a.las', frame: 'source-local' } };
    expect(await systems(s)).toEqual(['EPSG:32631']);
  });

  it('leaves the stored note as it is', async () => {
    const s = scanWithNote();
    s.setCrs(32631);
    const before = structuredClone(s.annotations);
    await s.report();
    expect(s.annotations).toEqual(before);
  });
});

describe('the printed report', () => {
  /** Every line of the PDF that states the place of a note, and the one that names the system of the scan. */
  async function printed(s: MixedScene): Promise<{ crs: string; positions: string[] }> {
    const texts: string[] = [], draw = PDFPage.prototype.drawText;
    PDFPage.prototype.drawText = function (this: PDFPage, text: string, options?: Parameters<typeof draw>[1]) { texts.push(text); draw.call(this, text, options); };
    try {
      await generateReportPdf('technical-report', { ...s.reportDeps, loadReportEngine: async () => reportEngine }, () => {});
    } finally {
      PDFPage.prototype.drawText = draw;
    }
    return { crs: texts[texts.indexOf('CRS') + 1]!, positions: texts.filter((t) => t.startsWith('Position (')) };
  }

  it('names one system for the scan and for every note', async () => {
    const s = scanWithNote();
    s.setCrs(32631);
    pin(s, 'Drain', 8);
    expect(await printed(s)).toEqual({
      crs: 'EPSG:32631',
      positions: ['Position (world · EPSG:32631): 500005.250, 4500005.250, 100.750', 'Position (world · EPSG:32631): 500008.250, 4500005.250, 100.750'],
    });
    setLocal(s);
    expect((await printed(s)).positions).toEqual(['Position (world): 500005.250, 4500005.250, 100.750', 'Position (world): 500008.250, 4500005.250, 100.750']);
  });

  it('is printed with that system when the scan keeps the one the note was placed in', async () => {
    const s = openMixedScene();
    s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM31));
    pin(s, 'Crack', 5);
    expect((await printed(s)).positions).toEqual(['Position (world · WGS 84 / UTM zone 31N): 500005.250, 4500005.250, 100.750']);
  });
});
