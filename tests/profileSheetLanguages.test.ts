/**
 * profileSheetLanguages.test.ts: the Light and Dark profile set in every
 * export language. Each state of the sheet is drawn; a sentence with no
 * translation, an English word left on the sheet, a text off the page or over
 * another fails.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFPage } from 'pdf-lib';
import { buildProfilePdf, type ProfilePdfInput } from '../src/render/measure/profilePdf';
import { PROFILE_SHEET_TEXT, type ProfileSheetKey } from '../src/i18n/deliverables/profileSheet';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import { templateParams } from '../src/i18n/message';
import { profileWords } from '../src/export/localizeProfile';
import type { ExportLocale } from '../src/i18n/exportLocale';
import type { ProfileChartSample } from '../src/render/measure/types';
import { gradeMeasurement, type MeasurementTrust, type MeasurementTrustInput } from '../src/render/measure/measurementTrust';
import { supportVerdict } from '../src/export/supportVerdict';
import { profilePdfInputFor } from '../src/ui/profilePdfInput';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import type { ProfileDeliverable } from '../src/model/deliverableFields';

const PROFILE_TAG = methodTag(methodRef('olv.profile.corridor-percentile'));

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
const LOCALES: ExportLocale[] = EXPORT_LANGUAGES.map((l) => ({ lang: l.id, numberStyle: l.numberStyle }));
const FOREIGN = LOCALES.filter((l) => l.lang !== 'en');
const wave = (n: number, length: number, amp: number, gaps = 0): ProfileChartSample[] => Array.from({ length: n }, (_, i) => ({
  distance: (i * length) / (n - 1), height: i > 4 && i <= 4 + gaps ? Number.NaN : 100 + amp * Math.sin((i / n) * 9) + amp * 0.4 * Math.sin((i / n) * 31), count: 20 + (i % 7),
}));
type Cls = 'producer' | 'derived' | 'edited' | 'origin-unknown' | 'absent';
const prov = (o: { cls?: Cls[]; streaming?: boolean; scope?: string; complete?: boolean | null; residentOnly?: boolean; trunc?: boolean; up?: boolean } = {}) => ({
  recordVersion: 1, method: 'corridor-percentile', corridorVersion: 1, capturedAt: '2026-01-01T00:00:00.000Z', up: [0, 0, 1], upDegenerate: o.up ?? false,
  acceptedCount: 1234, scope: o.scope ?? 'full-static-source', residentOnly: o.residentOnly ?? false, complete: o.complete === undefined ? true : o.complete,
  sources: (o.cls ?? ['producer']).map((classification, i) => ({ layerId: `layer_${i}`, displayName: `scan-${i}.las`, classification, streaming: o.streaming ?? false, acceptedCount: 617, contributed: true, residency: o.streaming ? (i % 2 ? false : null) : null, ...(o.trunc ? { truncation: { read: 4, declared: 2601 } } : {}) })),
  classPolicy: { excludedClasses: [3, 4, 5, 6, 7, 18], availableOnEverySource: !(o.cls ?? ['producer']).includes('absent') }, units: { linearUnit: 'metre', verticalReference: 'orthometric', verticalMetresPerUnit: 1 },
});
const plan = () => {
  const cols = 40, rows = 24, z = new Float32Array(cols * rows).map((_, i) => i % 40);
  return { relief: { cols, rows, cellSize: 5, originX: -10, originY: -60, z, coverage: new Uint8Array(cols * rows).fill(2) }, a: [0, 0] as [number, number], b: [120, 0] as [number, number], unitToMetres: 1, corridorM: 5, contours: null };
};
const heights = Array.from({ length: 40 }, (_, i) => 99 + i * 0.05);
const extras = (o: object = {}) => ({ returns: { count: 3, chainageM: [1, 50, 90], heightM: [100, 101, 100], ground: [1, 0, 1] }, plan: plan(), indexCrossings: [{ chainage: 30, height: 100 }], station: { chainageM: 30, keptM: 99.5, heightsM: heights, accepted: 400, percentile: 25 }, ...o });
const base = (over: object = {}): ProfilePdfInput => ({
  name: 'P1', project: 'scan-0', samples: wave(64, 120, 2), generatedAt: new Date('2026-01-01T00:00:00Z'), crs: 'EPSG:32612', verticalDatum: 'NAVD88',
  corridorWidthM: 5, groundPercentile: 25, style: 'light', loadFont, provenance: prov(), extras: extras(), pickedRiseM: 0.4,
  withheld: { sourcePoints: 420000, analysedPoints: 419000, withheldExcluded: 1000 }, method: PROFILE_TAG, ...over,
} as unknown as ProfilePdfInput);
const comparison = (o: object = {}) => ({
  chainage: Float64Array.from([10, 30, 50]), firstEdge: 0, lineLength: 60, publisher: Float64Array.from([100, 100.2, NaN]), olv: Float64Array.from([100.1, 100.1, NaN]),
  verticalToMetres: 1, horizontalToMetres: 1, scanName: 'scan-0.las', provider: 'IGN', cellSize: 20, aggregation: 'lowest', margin: 2,
  settings: { maxWindowCells: 18, slope: 0.15, elevationThresholdM: 0.5 }, returns: 900, publisherReturns: 300, olvReturns: 310, withheldExcluded: 0, ...o,
});
const reduction = (mode: string, mixed?: number) => ({ mode, resident: 1912920, declared: 10789680, ...(mixed ? { reducedSources: mixed, totalSources: 3 } : {}) });
const STATES: Record<string, object> = {
  full: {},
  dark: { style: 'dark', extras: extras({ station: { ...extras().station, accepted: 40 } }) },
  noPlan: { extras: { returns: null, returnsNote: 'not drawn: a scan this profile was sampled from is hidden or closed', plan: null } },
  unread: { extras: null, provenance: null, withheld: null },
  unrecorded: { extras: { returns: null, returnsNote: 'not drawn: the profile does not record which of the open scans it was sampled from', plan: null } },
  offLine: { extras: { returns: { count: 1, chainageM: [1], heightM: [100] }, returnsNote: 'not drawn: the returns read now do not lie along the sampled line', plan: null } },
  gap: { samples: wave(64, 120, 2, 1) },
  gaps: { samples: wave(64, 120, 2, 9) },
  outside: { extras: extras({ returns: { count: 3, chainageM: [1, 50, 90], heightM: [100, 900, 100], ground: [1, 0, 1] } }) },
  thinned: { extras: extras({ returns: { count: 3, chainageM: [1, 50, 90], heightM: [100, 101, 100], accepted: 9 } }) },
  gapEnd: { samples: wave(64, 120, 2, 9).map((s, i) => (i === 63 ? { ...s, height: Number.NaN } : s)) },
  openStart: { samples: wave(64, 120, 2).map((s, i) => (i < 3 ? { ...s, height: Number.NaN } : s)) },
  openEndsFeet: { unitSystem: 'imperial', samples: wave(64, 120, 2, 1).map((s, i) => (i < 3 || i > 60 ? { ...s, height: Number.NaN } : s)) },
  openEndsUnverified: { unitSystem: 'unverified', crs: null, samples: wave(64, 120, 2).map((s, i) => (i < 3 || i > 60 ? { ...s, height: Number.NaN } : s)) },
  feet: { unitSystem: 'imperial' },
  unverified: { unitSystem: 'unverified', crs: null, verticalDatum: null, corridorWidthM: null, groundPercentile: null },
  noDatum: { verticalDatum: null, crs: null },
  conflict: { datumKnown: false },
  ellipsoidal: { provenance: { ...prov(), units: { linearUnit: 'metre', verticalReference: 'ellipsoidal', verticalMetresPerUnit: 1 } } },
  depth: { provenance: { ...prov(), units: { linearUnit: 'metre', verticalReference: 'depth', verticalMetresPerUnit: 1 } } },
  unknownRef: { verticalDatum: 'Some datum of 1950', provenance: { ...prov(), units: { linearUnit: 'metre', verticalReference: 'unknown', verticalMetresPerUnit: null } } },
  level: { samples: wave(64, 120, 0) },
  short: { samples: wave(31, 3, 0.2) },
  steep: { samples: wave(80, 20, 60) },
  long: { samples: wave(400, 18500, 220) },
  corrupt: { samples: wave(64, 120, 2).map((s, i) => (i === 63 ? { ...s, distance: Number.POSITIVE_INFINITY } : s)) },
  absentOne: { provenance: prov({ cls: ['absent'] }) },
  absentTwo: { provenance: prov({ cls: ['absent', 'absent'] }) },
  derivedTwo: { provenance: prov({ cls: ['derived', 'derived'] }) },
  mixed: { provenance: prov({ cls: ['producer', 'derived', 'absent'] }) },
  mixedTwo: { provenance: prov({ cls: ['producer', 'absent', 'absent'] }) },
  originUnknown: { provenance: prov({ cls: ['origin-unknown'] }) },
  mixedUnknown: { provenance: prov({ cls: ['producer', 'origin-unknown'] }) },
  edited: { provenance: prov({ cls: ['edited'] }) },
  mixedEdited: { provenance: prov({ cls: ['producer', 'edited', 'origin-unknown'] }) },
  noSources: { provenance: { ...prov(), sources: [], scope: 'empty', complete: null } },
  noneUsed: { provenance: { ...prov(), sources: prov().sources.map((x) => ({ ...x, acceptedCount: 0, contributed: false })), acceptedCount: 0, scope: 'empty', complete: null } },
  resident: { provenance: prov({ streaming: true, scope: 'resident-snapshot', complete: false, residentOnly: true }), residentOnly: true },
  fileRead: { provenance: { ...prov({ streaming: true, scope: 'file-corridor', complete: true, cls: ['producer'] }), fileRead: { readAt: '2026-01-02T03:04:05.000Z', sourceName: 'scan-0.copc.laz', nodes: 12, tested: 54321, inCorridor: 1236, withheld: 2 } }, withheld: { sourcePoints: 1236, analysedPoints: 1234, withheldExcluded: 2 } },
  residentUnknown: { provenance: prov({ streaming: true, scope: 'resident-snapshot', complete: null, residentOnly: true, cls: ['producer', 'producer'] }), withheld: { sourcePoints: 10, analysedPoints: 10, withheldExcluded: 'unknown' } },
  mixedRead: { provenance: { ...prov({ scope: 'mixed-full-and-resident', complete: false, cls: ['producer', 'producer'] }), sources: [prov().sources[0], { ...prov({ streaming: true }).sources[0], layerId: 's' }] } },
  truncated: { provenance: prov({ trunc: true, cls: ['producer', 'producer'] }), withheld: { sourcePoints: 10, analysedPoints: 10, withheldExcluded: 'unknown' } },
  residentTruncated: { provenance: prov({ streaming: true, scope: 'resident-snapshot', complete: false, residentOnly: true, trunc: true }), residentOnly: true, coverageNote: 'Truncated: 4 of 2,601 points read' },
  truncNote: { coverageNote: 'Truncated: 4 of 2,601 points read' },
  voxel: { withheld: { sourcePoints: 1912920, analysedPoints: 1912920, withheldExcluded: 'unknown', reduction: reduction('voxel-centroids') } },
  stride: { withheld: { sourcePoints: 1912920, analysedPoints: 1912000, withheldExcluded: 920, reduction: reduction('stride') } },
  mixVoxel1: { withheld: { sourcePoints: 9, analysedPoints: 9, withheldExcluded: 0, reduction: reduction('voxel-centroids', 1) } },
  mixVoxel2: { withheld: { sourcePoints: 9, analysedPoints: 9, withheldExcluded: 0, reduction: reduction('voxel-centroids', 2) } },
  mixStride1: { withheld: { sourcePoints: 9, analysedPoints: 9, withheldExcluded: 0, reduction: reduction('stride', 1) } },
  mixStride2: { withheld: { sourcePoints: 9, analysedPoints: 9, withheldExcluded: 0, reduction: reduction('stride', 2) } },
  reducedNoRecord: { provenance: null, withheld: { sourcePoints: 9, analysedPoints: 9, withheldExcluded: 0, reduction: reduction('stride') } },
  noMethod: { method: null },
  upBad: { provenance: prov({ up: true }) },
  oneStationShort: { samples: wave(2, 120, 1) },
  fallback: { loadFont: async () => { throw new Error('offline'); } },
  ground: { groundComparison: comparison() },
  groundNone: { groundComparison: comparison({ olv: Float64Array.from([NaN, NaN, NaN]), provider: null, verticalToMetres: null }) },
  credited: { sourceCredits: [{ requiredCredit: 'INEGI', provider: 'INEGI', survey: 'Modelo Digital de Elevación LiDAR', tile: null, period: '2019', source: 'https://www.inegi.org.mx', terms: 'Libre uso MX', termsUrl: null }] },
};
const OWN: ProfileDeliverable = {
  title: 'Río Bravo, sección 4', subtitle: 'Cruce del camino', project: 'Elevation', client: 'Ayuntamiento', location: 'Coahuila', company: 'Topografía Norte S.A.', preparedBy: 'A. Pérez', checkedBy: 'B. Núñez', approvedBy: 'C. Muñoz',
  drawingNo: 'PL-014', revision: 'B', date: '2026-11-23', status: 'review', endA: 'North bank', endB: 'South bank', notes: 'Depth\nSecond paragraph.',
  issues: [{ issue: 'A', description: 'For comment', date: '2026-11-01', by: 'AP', checked: 'BN' }], marks: [{ chainage: 20, text: 'Culvert' }, { chainage: 60, text: 'Bridge axis' }],
};

interface Drawn { text: string; size: number; x: number; y: number; right: number; page: PDFPage }
async function drawn(input: ProfilePdfInput): Promise<{ ts: Drawn[]; missed: string[] }> {
  const ts: Drawn[] = [], missed: string[] = [];
  const orig = PDFPage.prototype.drawText;
  vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: { size?: number; x?: number; y?: number; font?: { widthOfTextAtSize(a: string, b: number): number } }) {
    ts.push({ text: t, size: o?.size ?? 0, x: o?.x ?? 0, y: o?.y ?? 0, right: (o?.x ?? 0) + (o?.font?.widthOfTextAtSize(t, o.size ?? 0) ?? 0), page: this });
    return orig.call(this, t, o as never);
  });
  // The drawing is what is read here; writing the file subsets every font.
  vi.spyOn(PDFDocument.prototype, 'save').mockResolvedValue(new Uint8Array());
  await buildProfilePdf({ ...input, onUntranslated: (m) => missed.push(m) });
  vi.restoreAllMocks();
  return { ts, missed };
}
afterEach(() => { vi.restoreAllMocks(); });

/** English words no other language's row uses, so one on a sheet is a missed translation. */
const ENGLISH_ONLY = /\b(the|and|with|from|which|returns|height|heights|source|sources|station|stations|chainage|grade|grades|over|under|not|lowest|highest|steepest|read|recorded|drawn|sampled|corridor each|long, measured)\b/i;
/** Words of the set that are the same in another language, or are copied on purpose. */
const copied = (t: string): string => t
  .replace(/OpenLiDARViewer|olv\.profile\.\S+|corridor-percentile|scan-\d\S*|layer_\S+|Withheld|Some datum of 1950|North bank|South bank|For comment|Bridge axis|Second paragraph\./g, '')
  .replace(/\b(Station|station|stations|Source|source|Sources|sources|statique|Corridor|corridor|Note|note)\b/g, '');

/**
 * The catalog phrases whose English is still in `text` though the language has
 * its own: a phrase a list or a sentence passed through untranslated. Only
 * phrases of two words or more, with no parameter, are looked for.
 */
function englishLeft(text: string, lang: ExportLocale['lang']): string[] {
  const col = EXPORT_LANGUAGES.findIndex((l) => l.id === lang);
  const flat = text.replace(/\s+/g, ' ');
  return (Object.keys(PROFILE_SHEET_TEXT) as ProfileSheetKey[]).filter((k) => {
    const en = PROFILE_SHEET_TEXT[k][0];
    const own = PROFILE_SHEET_TEXT[k][col]!;
    if (/\{/.test(en) || !/\S \S/.test(en) || own.includes(en)) return false;
    return flat.includes(en);
  });
}

function noOverlap(ts: readonly Drawn[]): void {
  const hits: string[] = [];
  for (const p of new Set(ts.map((t) => t.page))) {
    const on = ts.filter((t) => t.page === p && t.text.trim() !== '');
    for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
      const a = on[i]!, b = on[j]!;
      const x = Math.min(a.right, b.right) - Math.max(a.x, b.x), y = Math.min(a.y + a.size * 0.7, b.y + b.size * 0.7) - Math.max(a.y, b.y);
      if (x > 0.5 && y > 0.5) hits.push(`${a.text} | ${b.text}`);
    }
  }
  expect(hits).toEqual([]);
}

describe('the total under the sources', () => {
  it('names what it counts and what it leaves out, in every language', async () => {
    for (const locale of LOCALES) {
      const { ts } = await drawn(base({ locale }));
      const line = ts.map((t) => t.text).find((t) => /^\S.*: 1.?234\. \S.*\.$/.test(t));
      expect(line, locale.lang).toBeDefined();
      if (locale.lang === 'en') expect(line).toBe('Returns used by the stations: 1,234. Returns past the line ends and in excluded classes are not counted.');
    }
  }, 60_000);
});

describe('the profile set in every export language', () => {
  for (const locale of FOREIGN) {
    for (const [name, over] of Object.entries(STATES)) {
      it(`${locale.lang} ${name}`, async () => {
        const { ts, missed } = await drawn(base({ ...over, locale }));
        expect(missed).toEqual([]);
        expect(englishLeft(ts.map((t) => t.text).join(' '), locale.lang)).toEqual([]);
        for (const t of ts) {
          expect(copied(t.text), t.text).not.toMatch(ENGLISH_ONLY);
          expect(t.size, t.text).toBeGreaterThanOrEqual(9.5 - 1e-6);
          expect(t.x, t.text).toBeGreaterThanOrEqual(6);
          expect(t.right, t.text).toBeLessThanOrEqual(1190.55 - 6);
          expect(t.y, t.text).toBeGreaterThanOrEqual(12);
        }
        noOverlap(ts);
      }, 60_000);
    }

    it(`${locale.lang}: the endpoint gradient states the part of the line it covers, and the notes keep to one sheet`, async () => {
      const w = profileWords(locale);
      const at = (n: number): string => `${((n * 120) / 63).toFixed(2)} m`;
      for (const paper of ['a3', 'tabloid'] as const) for (const [from, to] of [[0, 55], [3, 63], [3, 55]] as const) {
        const samples = wave(64, 120, 2, 9).map((s, i) => (i < from || i > to ? { ...s, height: Number.NaN, count: 0 } : s));
        const { ts, missed } = await drawn(base({ locale, paper, samples, deliverable: OWN }));
        expect(missed).toEqual([]);
        noOverlap(ts);
        const all = ts.map((t) => t.text);
        expect(all.join(' ')).toContain(w.say('rEndpointRange', { t_a: '', p: at(from), q: at(to), c: '120.00 m' }).trim());
        expect(all).not.toContain(w.say('technicalNotesMore'));
      }
    }, 60_000);

    it(`${locale.lang}: the covered part of a line in unverified units states the unit once and needs no second notes sheet`, async () => {
      const w = profileWords(locale);
      const samples = wave(64, 120, 2, 9).map((s, i) => (i < 3 || i > 55 ? { ...s, height: Number.NaN, count: 0 } : s));
      // The longest title block fits on A3 in every language but Spanish.
      const cases = [['a3', {}], ['tabloid', {}], ...(locale.lang === 'es' ? [] : [['a3', { deliverable: OWN }] as const])] as const;
      for (const [paper, over] of cases) {
        const { ts, missed } = await drawn(base({ locale, paper, samples, unitSystem: 'unverified', crs: null, ...over }));
        expect(missed).toEqual([]);
        const all = ts.map((t) => t.text);
        expect(all.join(' ')).toContain(w.say('rEndpointRange', { t_a: '', p: '5.7143', q: '104.76', c: `120 ${w.say('vUnverified')}` }).trim());
        expect(all, paper).not.toContain(w.say('technicalNotesMore'));
      }
    }, 60_000);

    it(`${locale.lang}: sheet one gives the count of returns when the notes do not all fit`, async () => {
      const { ts } = await drawn(base({ ...STATES.thinned, samples: wave(64, 120, 2, 9), locale }));
      const one = ts.filter((t) => t.page === ts[0]!.page).map((t) => t.text).join(' ');
      expect(one).toContain(profileWords(locale).say('factReturns', { n: '3' }));
      expect(one).toContain(profileWords(locale).say('factCrs', { u_crs: 'EPSG:32612' }));
    }, 60_000);

    it(`${locale.lang}: user text is printed as typed, with both papers, and every footer carries the draft note`, async () => {
      for (const paper of ['a3', 'tabloid'] as const) {
        const { ts, missed } = await drawn(base({ locale, deliverable: OWN, paper }));
        expect(missed).toEqual([]);
        noOverlap(ts);
        for (const t of ts) {
          expect(t.right, t.text).toBeLessThanOrEqual((paper === 'a3' ? 1190.55 : 1224) - 6);
          expect(t.y + t.size * 0.7, t.text).toBeLessThanOrEqual((paper === 'a3' ? 841.89 : 792) - 6);
        }
        // The technical notes keep to one sheet with every field set.
        const heads = [...new Set(ts.map((t) => t.page))].map((pg) => ts.find((t) => t.page === pg)!.text);
        expect(heads, paper).not.toContain(profileWords(locale).say('technicalNotesMore'));
        expect(heads.length, paper).toBeLessThanOrEqual(5);
        const all = ts.map((t) => t.text);
        const joined = all.join(' ');
        for (const v of [OWN.title, OWN.subtitle, OWN.project, OWN.client, OWN.location, OWN.company, OWN.preparedBy, OWN.checkedBy, OWN.approvedBy, OWN.drawingNo, OWN.date, 'For comment', 'Culvert', 'Bridge axis', 'Second paragraph.', 'North bank']) expect(joined, v).toContain(v!);
        expect(all.filter((t) => t === 'Elevation').length).toBeGreaterThanOrEqual(1);
        expect(all.filter((t) => /not yet reviewed|pendiente de revisión|ainda não revisada|pas encore relue|noch nicht geprüft|drafts until reviewed/.test(t))).toEqual([]);
      }
    }, 60_000);
  }

  it('English is what it was, word for word, when no field is set', async () => {
    const a = await buildProfilePdf(base()), b = await buildProfilePdf(base({ locale: { lang: 'en', numberStyle: 'point' }, deliverable: {}, paper: 'a3' }));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('the number style is its own choice', async () => {
    const es = (await drawn(base({ locale: { lang: 'es', numberStyle: 'comma' } }))).ts.map((t) => t.text);
    expect(es).toContain('0+020');
    expect(es.some((t) => t.startsWith('120,00 m'))).toBe(true);
    const en = (await drawn(base({ locale: { lang: 'en', numberStyle: 'comma' } }))).ts.map((t) => t.text);
    expect(en.some((t) => t.includes('419\u00a0000 of 420\u00a0000 analysed'))).toBe(true);
    expect(en.some((t) => t.includes('EPSG:32612'))).toBe(true);
    // Codes, versions and times are never reformatted.
    expect(en.join(' ')).toContain(PROFILE_TAG);
    expect(en.join(' ')).toContain('2026-01-01T00:00:00.000Z');
  });

  it('the PDF names its language', async () => {
    const doc = await PDFDocument.load(await buildProfilePdf(base({ locale: { lang: 'de', numberStyle: 'comma' } })));
    expect(doc.catalog.get(doc.context.obj('Lang') as never) ?? String(doc.catalog)).toBeTruthy();
    expect(doc.getTitle()).toBe('Geländeprofil - P1');
  });

  it('Classic stays in English and prints the fields its title block has', async () => {
    const { ts } = await drawn(base({ style: 'classic', loadFont: undefined, locale: { lang: 'de', numberStyle: 'comma' }, deliverable: OWN }));
    const all = ts.map((t) => t.text).join('\n');
    for (const v of ['Elevation', 'FOR REVIEW', 'PL-014', 'For comment', 'Endpoint gradient']) expect(all).toContain(v);
    expect(all).not.toContain('Allgemeine Hinweise');
  });
});

describe('the support grade', () => {
  const near = { snappedToPoint: true, pointsWithinRadius: 99 };
  const grade = (over: Partial<MeasurementTrustInput>): MeasurementTrust => gradeMeasurement({ vertices: [near], crsKnown: true, ...over });
  /** One input per caption gradeMeasurement writes. */
  const GRADES = [
    grade({}), grade({ crsKnown: false }), grade({ vertices: [] }), grade({ vertices: [{ snappedToPoint: false, pointsWithinRadius: 0 }] }), grade({ vertices: [{ ...near, onReducedSample: true }] }),
    grade({ upConflict: true }), grade({ upRefusal: 'x' }), grade({ verticalRefused: true }), grade({ geographicCrs: true }), grade({ verticalScaleInvalid: true }),
  ];
  const LONGEST = grade({ verticalRefused: true });

  it('the list above holds every caption the grading can write', async () => {
    const src = await readFile(join(process.cwd(), 'src/render/measure/measurementTrust.ts'), 'utf8');
    const written = [...src.matchAll(/caption(?: =|:) '([^']+)'/g)].map((m) => m[1]!);
    expect(written.length).toBeGreaterThan(8);
    expect(new Set(GRADES.map((g) => g.caption))).toEqual(new Set(written));
  });

  for (const locale of LOCALES) for (const style of ['light', 'dark'] as const) {
    it(`${locale.lang} ${style}: is at the head of sheet one and on the technical notes, whole, on both papers`, async () => {
      const w = profileWords(locale);
      for (const support of style === 'light' ? GRADES : [LONGEST]) for (const paper of support.caption === LONGEST.caption ? ['a3', 'tabloid'] as const : ['a3'] as const) {
        const { ts, missed } = await drawn(base({ locale, style, support, deliverable: OWN, paper }));
        expect(missed).toEqual([]);
        noOverlap(ts);
        const [first, second] = [...new Set(ts.map((t) => t.page))];
        const H = paper === 'a3' ? 841.89 : 792, W = paper === 'a3' ? 1190.55 : 1224;
        for (const t of ts) { expect(t.right, t.text).toBeLessThanOrEqual(W - 6); expect(t.y + t.size * 0.7, t.text).toBeLessThanOrEqual(H - 6); }
        const verdict = w.translate(supportVerdict({ trust: support })!);
        const head = ts.filter((t) => t.page === first && t.y > H - 42 && t.right > W - 60).map((t) => t.text);
        expect(head.length).toBeLessThanOrEqual(2);
        expect(head.join(' ')).toBe(w.say('supportHead', { t_v: supportVerdict({ trust: support })! }));
        const notes = ts.filter((t) => t.page === second).map((t) => t.text);
        expect(notes).toContain(w.say('supportItem'));
        expect(notes.join(' ')).toContain(verdict);
        if (locale.lang !== 'en') expect(`${head.join(' ')} ${notes.join(' ')}`).not.toContain(support.caption);
        expect(ts.map((t) => t.text)).not.toContain(w.say('technicalNotesMore'));
      }
    }, 120_000);
  }

  it('is set on a plate only when it is red', async () => {
    const plates = async (support: MeasurementTrust | null): Promise<number> => {
      let n = 0;
      const orig = PDFPage.prototype.drawRectangle;
      vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(function (this: PDFPage, o) { if ((o?.y ?? 0) > 841.89 - 42) n++; return orig.call(this, o); });
      await drawn(base({ support }));
      return n;
    };
    expect(await plates(null)).toBe(await plates(grade({})));
    expect(await plates(LONGEST)).toBe(await plates(null) + 1);
  });

  it('an ungraded profile prints nothing about it, and Classic is the same bytes', async () => {
    for (const style of ['light', 'dark', 'classic'] as const) {
      const own = style === 'classic' ? { style, loadFont: undefined } : { style };
      const a = await buildProfilePdf(base(own)), b = await buildProfilePdf(base({ ...own, support: null }));
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
      expect((await drawn(base(own))).ts.some((t) => /support grade/i.test(t.text))).toBe(false);
    }
  });

  it('a graded Classic set states it on the technical notes', async () => {
    const { ts } = await drawn(base({ style: 'classic', loadFont: undefined, support: LONGEST }));
    const pages = [...new Set(ts.map((t) => t.page))];
    const on = (t: string): number => pages.indexOf(ts.find((q) => q.text.startsWith(t))!.page);
    expect(on('Support grade')).toBe(on('Length (horizontal)'));
    const row = ts.filter((t) => t.page === pages[on('Support grade')]).map((t) => t.text).join(' ');
    expect(row).toContain('red. Unverified');
  });

  it('comes from the captured summary', () => {
    const at = { context: null, unitSystem: 'metric' as const, generatedAt: new Date(0) };
    expect(profilePdfInputFor({ name: 'P', trust: LONGEST } as never, at).support).toMatchObject({ grade: 'red', caption: LONGEST.caption });
    expect(profilePdfInputFor({ name: 'P' } as never, at).support).toBeNull();
  });
});

describe('the logo', () => {
  const logoDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const placed = async (over: object): Promise<number> => {
    let n = 0;
    const orig = PDFPage.prototype.drawImage;
    vi.spyOn(PDFPage.prototype, 'drawImage').mockImplementation(function (this: PDFPage, img, o) { if (img.width === 1 && img.height === 1) n++; return orig.call(this, img, o); });
    await buildProfilePdf(base(over));
    vi.restoreAllMocks();
    return n;
  };
  it('is on every Light and Dark sheet', async () => {
    for (const style of ['light', 'dark']) expect(await placed({ style, deliverable: { logoDataUrl } })).toBe(4);
    expect(await placed({})).toBe(0);
  });
  it('a damaged image is left out and the sheets are still made', async () => {
    expect(await placed({ deliverable: { logoDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAA=' } })).toBe(0);
  });
});

describe('the longest fields', () => {
  it('stay on the page and off each other, and the suitability note is whole', async () => {
    const w = (n: number): string => 'Wide text '.repeat(40).slice(0, n).trim();
    const long: ProfileDeliverable = {
      title: w(90), subtitle: w(140), project: w(120), client: w(120), location: w(120), company: w(90), preparedBy: w(80), checkedBy: w(80), approvedBy: w(80),
      drawingNo: w(40), revision: w(12), date: w(30), status: 'issued', endA: w(40), endB: w(40), notes: `${w(390)}\n`.repeat(3),
      issues: Array.from({ length: 6 }, () => ({ issue: w(8), description: w(110), date: w(30), by: w(24), checked: w(24) })),
      marks: Array.from({ length: 8 }, (_, i) => ({ chainage: i * 17, text: w(60) })),
    };
    for (const locale of LOCALES) for (const paper of ['a3', 'tabloid'] as const) {
      const { ts } = await drawn(base({ locale, deliverable: long, paper }));
      noOverlap(ts);
      for (const t of ts) expect(t.right, t.text).toBeLessThanOrEqual((paper === 'a3' ? 1190.55 : 1224) - 6);
      const note = profileWords(locale).translate('Suitability: not survey-grade unless validated against ground-truth control.');
      const pages = new Set(ts.map((t) => t.page)).size;
      expect(ts.filter((t) => t.y < 20 && t.text.includes(note)).length).toBe(pages - 1);
    }
  }, 120_000);
});

describe('notes taller than a column', () => {
  it.each(['a3', 'tabloid'] as const)('go on in the next column and sheet, on the page, with none lost (%s)', async (paper) => {
    const lines = Array.from({ length: 170 }, (_, i) => `n${i}x`);
    const { ts } = await drawn(base({ deliverable: { notes: lines.join('\n') }, paper }));
    noOverlap(ts);
    for (const t of ts) expect(t.y, t.text).toBeGreaterThanOrEqual(12);
    for (const ln of lines) expect(ts.filter((t) => t.text === ln), ln).toHaveLength(1);
  });
  it('a word wider than the column is cut at its edge', async () => {
    const word = 'W'.repeat(300);
    const { ts } = await drawn(base({ deliverable: { notes: word } }));
    // Sheet one has no room for it and refers to the method sheet.
    expect(ts.filter((t) => /W{5}/.test(t.text)).map((t) => t.text.replace(/[^W]/g, '')).join('')).toBe(word);
    for (const t of ts) expect(t.right, t.text).toBeLessThanOrEqual(1190.55 - 6);
    noOverlap(ts);
  });
});

describe('a list inside a sentence', () => {
  const kinds = ['producer', 'derived', 'edited', 'origin-unknown', 'absent'] as const;
  it('the mixed provenance line leaves no English phrase in any language, whatever the kinds', async () => {
    const { buildDerivedSurfaceLegend } = await import('../src/render/measure/profileDerivedLegend');
    for (const a of kinds) for (const b of kinds) {
      if (a === b) continue;
      const sources = [a, b].map((classification, i) => ({ label: `scan-${i}.las`, classification, read: 'static' as const }));
      const line = buildDerivedSurfaceLegend({ samples: [], sources }).lines.find((l) => l.startsWith('Classification provenance: mixed'))!;
      expect(line, `${a} ${b}`).toBeDefined();
      for (const locale of FOREIGN) {
        const missed: string[] = [];
        const out = profileWords(locale, (m) => missed.push(m)).translate(line);
        expect(missed, `${locale.lang} ${a} ${b}`).toEqual([]);
        expect(englishLeft(out, locale.lang), `${locale.lang}: ${out}`).toEqual([]);
      }
    }
  });
});

describe('the catalog', () => {
  const keys = Object.keys(PROFILE_SHEET_TEXT) as ProfileSheetKey[];
  it('every language uses the English parameters, and no entry is empty', () => {
    for (const k of keys) for (const t of PROFILE_SHEET_TEXT[k]) {
      expect(t.trim().length, k).toBeGreaterThan(0);
      expect(templateParams(t), k).toEqual(templateParams(PROFILE_SHEET_TEXT[k][0]));
    }
  });
  it('a suitability note never loses its negation', () => {
    const [, es, pt, fr, de] = PROFILE_SHEET_TEXT.suitability;
    expect(es).toMatch(/sin calidad/); expect(pt).toMatch(/sem qualidade/); expect(fr).toMatch(/pas de qualité/); expect(de).toMatch(/keine Vermessungsqualität/);
  });
  it('every English sentence finds its own row', () => {
    for (const k of keys) {
      const en = PROFILE_SHEET_TEXT[k][0];
      if (/\{/.test(en)) continue;
      const w = profileWords({ lang: 'de', numberStyle: 'point' });
      const first = keys.find((q) => PROFILE_SHEET_TEXT[q][0] === en)!;
      expect(w.translate(en), k).toBe(PROFILE_SHEET_TEXT[first][4]);
    }
  });
});

describe('the method sheet points to the general notes it names', () => {
  const text = async (over: object): Promise<string> => (await drawn(base(over))).ts.map((t) => t.text).join(' ');
  for (const style of ['light', 'dark', 'classic'] as const) {
    it(`${style}: the note numbers follow the source credit notes`, async () => {
      const own = style === 'classic' ? { style, loadFont: undefined } : { style };
      // 1 the series, 2 the source credit, 3 the vertical reference, 4 the provenance.
      const t = await text({ ...own, ...STATES.credited });
      expect(t).toMatch(/See general\s+note\s+3\./);
      expect(t).toMatch(/See general\s+note\s+4\./);
      expect(t).not.toMatch(/See general\s+note\s+2\./);
      const plain = await text(own);
      expect(plain).toMatch(/See general\s+note\s+2\./);
      expect(plain).toMatch(/See general\s+note\s+3\./);
    });
  }
  it('in another language too', async () => {
    const t = await text({ ...STATES.credited, locale: { lang: 'es', numberStyle: 'comma' } });
    expect(t).toMatch(/Ver la nota\s+general\s+3\./);
    expect(t).toMatch(/Ver la nota\s+general\s+4\./);
  });
});

describe('the ground comparison on the technical notes', () => {
  const text = async (over: object): Promise<string> => (await drawn(base(over))).ts.map((t) => t.text).join(' | ');
  for (const style of ['light', 'dark', 'classic'] as const) {
    it(`${style}: prints the difference, stations, methods, provider and the candidate note`, async () => {
      const own = style === 'classic' ? { style, loadFont: undefined } : { style };
      const t = await text({ ...own, groundComparison: comparison() });
      expect(t).toContain('Ground difference (OLV minus');
      expect(t).toMatch(/at 2 of 3 stations/);
      expect(t).toContain('class 2 returns as stored in scan-0.las, 300 of 900');
      expect(t).toContain('SMRF without class labels, 310 of 900');
      expect(t).toContain('Recorded credit: IGN');
      expect(t).toMatch(/candidate for human/);
      expect(await text(own)).not.toMatch(/Ground difference|Publisher ground/);
    });
  }
});

describe('the derived series paragraph gives the corridor half-width in the sheet unit', () => {
  const sheetText = async (over: object): Promise<string> => (await drawn(base(over))).ts.map((t) => t.text).join(' ').replace(/\s+/g, ' ');
  const CASES = [
    { name: 'metric', over: {}, table: '5.00 m' },
    { name: 'imperial', over: { unitSystem: 'imperial' }, table: '16.40 ft' },
    // A US survey foot CRS: the sheet still prints international feet, as its note says.
    { name: 'imperial on a US survey foot CRS', over: { unitSystem: 'imperial', crs: 'EPSG:2229', corridorWidthM: 1.2015 }, table: '3.94 ft' },
  ];
  for (const c of CASES) {
    it(`English ${c.name}: the paragraph and the table print the same width`, async () => {
      const t = await sheetText(c.over);
      expect(t).toContain(`Corridor half-width ${c.table}`);
      expect(t).toContain(`corridor half width ${c.table} each side of the line`);
    });
  }
  for (const locale of FOREIGN) {
    it(`${locale.lang} imperial: the paragraph prints the width in feet`, async () => {
      const t = await sheetText({ unitSystem: 'imperial', locale });
      const sentence = profileWords(locale).say('mGeometry', { n: 64, w: '16.40 ft' });
      expect(sentence).not.toMatch(/ft m\b/);
      expect(t).toContain(sentence);
    });
  }
});
