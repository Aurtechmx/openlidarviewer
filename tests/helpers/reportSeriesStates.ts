/**
 * reportSeriesStates.ts: a report series over the map sheet's own test scene,
 * shared by the series tests.
 */
import { PDFDocument, PDFFont, PDFPage } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { vi } from 'vitest';
import { padExtent } from '../../src/terrain/contour/mapSheetSeriesPlan';
import type { ReportSeriesInput, SeriesEntry, SeriesFinding, SeriesPicture } from '../../src/render/measure/mapSheetSeriesPdf';
import type { MapSheetInput } from '../../src/render/measure/mapSheetPdf';
import type { ZoneSummaryPayload } from '../../src/terrain/export/zoneSummaryPayload';
import { MAP_STATES, MEASUREMENTS, mapInput } from './mapSheetStates';

export const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));

const finding = (over: Partial<SeriesFinding> = {}): SeriesFinding => ({
  type: 'issue', issue: { severity: 'high', status: 'open' }, note: 'Bank undercut at the outlet.', position: null, dates: null, measurement: null, at: [30, 30], recordedOn: null, measuredOn: null, group: null, ...over,
});

/** A group of cells over the ground from (30, 20) to (58, 41). */
export const GROUP: NonNullable<SeriesFinding['group']> = {
  bounds: [30, 20, 57, 40], levelCounts: [200, 1000, 134], measured: 1234, interpolated: 100, maxResidual: 1.2345, zUnit: 'm', box: { minX: 30, minY: 20, maxX: 58, maxY: 41 },
};

/** A 24-bit PNG of one colour with a dark lower left quarter. */
function png(w: number, h: number): Uint8Array {
  const raw = Buffer.alloc((w * 3 + 1) * h, 170);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; if (y > h / 2) raw.fill(60, y * (w * 3 + 1) + 1, y * (w * 3 + 1) + 1 + Math.floor(w / 2) * 3); }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

export const picture = async (w: number, h: number): Promise<SeriesPicture> => ({ bytes: png(w, h), type: 'png', mark: [0.4, 0.6] });

export const planFinding = (id: string, title: string, over: Partial<SeriesFinding> = {}, half = 5): SeriesEntry => {
  const f = finding(over);
  const [x, y] = f.at;
  return { id, title, finding: f, zone: null, view: null, window: padExtent({ minX: x - half, minY: y - half, maxX: x + half, maxY: y + half }, 0) };
};

export const viewFinding = (id: string, title: string, over: Partial<SeriesFinding> = {}, view: Partial<NonNullable<SeriesEntry['view']>> = {}): SeriesEntry =>
  ({ id, title, finding: finding(over), zone: null, window: null, view: { projection: 'perspective', otherDisplay: null, picture, ...view } });

export const ZONE: ZoneSummaryPayload = {
  zoneId: 'zone-1', complete: true, pastSource: true, units: 'm', selected: 1200, measured: 1100, interpolated: 80, missing: 20,
  allValid: { count: 1180, min: 101.25, max: 131.5, mean: 116.125 }, measuredOnly: { count: 1100, min: 101.25, max: 131, mean: 116 },
} as unknown as ZoneSummaryPayload;

export const zoneEntry = (id: string, title: string, payload: ZoneSummaryPayload = ZONE): SeriesEntry =>
  ({ id, title: `Zone: ${title}`, finding: null, view: null, zone: { payload, name: title, ring: [[20, 15], [55, 12], [60, 45], [25, 40]] }, window: padExtent({ minX: 20, minY: 12, maxX: 60, maxY: 45 }, 0) });

export function seriesInput(entries: readonly SeriesEntry[], over: Partial<ReportSeriesInput> = {}): ReportSeriesInput {
  return {
    title: 'Culvert visit', preparedBy: 'A. Person', generatedAt: new Date('2026-11-20T12:00:00Z'), sheet: 'a4', orientation: 'landscape', style: 'light', build: 'v0.7.2',
    policy: { kind: 'each' }, gridLabels: false, methodPage: false,
    scan: { name: 'site.laz', crs: 'WGS 84 / UTM zone 12N', verticalDatum: 'NAVD88', geographic: false, unit: 'm', verticalUnit: 'm', verticalUnitAssumed: false, points: { loaded: 1_000_000, declared: 1_000_000 }, pointsHidden: false, otherScans: false },
    terrain: mapInput(MAP_STATES.ready), unitToMetres: 1, entries, selected: entries.map((e) => e.id), ...over,
  };
}

/** The map of a scan with its own units. The run states its heights as the app does: "ft" for either foot. */
export const mapInUnits = (linearUnit: MapSheetInput['linearUnit'], verticalUnitLabel: 'm' | 'ft'): MapSheetInput =>
  mapInput({ linearUnit, provenance: { ...MAP_STATES.ready!.provenance!, verticalUnitLabel } });

/** Scan names of survey length, with and without places to break them. */
export const LONG_NAMES = [
  'USGS_LPC_CA_NoCAL_Wildfires_B5b_QL1_2018_w2276n1958.laz', 'swisssurface3d_2022_2600-1198_2056_5728.copc.laz',
  'Site_2026-11-20_lower_reach_left_bank_flight_03_merged_and_classified_v7_final.copc.laz', `${'riverbanksurvey'.repeat(6)}.laz`,
];

export const LINKED = { ...MEASUREMENTS[0]!, points: MEASUREMENTS[0]!.points };
export const LONG_NOTE = Array.from({ length: 160 }, (_, i) => `Sentence ${i + 1} on the state of the bank and the stones.`).join(' ');

export interface Drawn { readonly text: string; readonly size: number; readonly x: number; readonly y: number; readonly right: number; readonly rotated: boolean; readonly page: PDFPage }

/** Runs `make` and returns every text it draws, with its place. */
export async function textsOf<T>(make: () => Promise<T>): Promise<{ readonly ts: Drawn[]; readonly result: T }> {
  const ts: Drawn[] = [];
  const orig = PDFPage.prototype.drawText;
  const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: { size?: number; x?: number; y?: number; rotate?: unknown; font?: PDFFont }) {
    ts.push({ text: t, size: o?.size ?? 0, x: o?.x ?? 0, y: o?.y ?? 0, right: (o?.x ?? 0) + (o?.font?.widthOfTextAtSize(t, o.size ?? 0) ?? 0), rotated: o?.rotate !== undefined, page: this });
    return orig.call(this, t, o as never);
  });
  try { return { ts, result: await make() }; } finally { spy.mockRestore(); }
}

/** The page numbers a saved PDF holds, for a check that it opens. */
export const pageCount = async (bytes: Uint8Array): Promise<number> => (await PDFDocument.load(bytes)).getPageCount();

/** Text past the page margins, or over another text. Tick, spot and marker labels on the map are left out. */
export function layoutFaults(ts: readonly Drawn[]): string[] {
  const out = ts.filter((t) => !t.rotated && t.text.trim() !== '' && (t.right > t.page.getWidth() - 27.5 || t.x < 27.5 || t.y < 27.5 || t.y + t.size * 0.7 > t.page.getHeight() - 27.5)).map((t) => `past the margin: ${t.text}`);
  const mark = (t: Drawn): boolean => t.rotated || t.text.trim() === '' || /^[\d\s.,−-]+( [EN])?$|^[A-Z]$/.test(t.text);
  for (const p of new Set(ts.map((t) => t.page))) {
    const on = ts.filter((t) => t.page === p && !mark(t));
    on.forEach((a, i) => on.slice(i + 1).forEach((b) => {
      const x = Math.min(a.right, b.right) - Math.max(a.x, b.x), y = Math.min(a.y + a.size * 0.7, b.y + b.size * 0.7) - Math.max(a.y, b.y);
      if (x > 0.5 && y > 0.5) out.push(`${a.text} | ${b.text}`);
    }));
  }
  return out;
}
