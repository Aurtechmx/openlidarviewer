/**
 * localFrameVerticalDatumFiles.test.ts: with no world origin the heights in an
 * export are recentred, so every statement of the vertical datum says so and
 * names the source datum, in every export language: the text stamps (DXF, SVG,
 * PNG, DEM README), the SVG title block, the map sheet, the terrain report and
 * the JSON metadata. The DEM passport marks the local frame in display-only
 * fields, so its Science ID and analysis digest stay as they were. A placed
 * export keeps the plain datum.
 */
import { describe, it, expect } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { titleLines } from '../src/terrain/contour/svgContours';
import { notPlacedProvenance, provenanceJson, provenanceLines, type ExportProvenance } from '../src/terrain/export/exportProvenance';
import { mapSheetFacts } from '../src/render/measure/mapSheetPdf';
import { buildTerrainReportContent, type TerrainReportContentOptions } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { reportWords } from '../src/terrain/export/reportWords';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { buildContourDeliverableFromResult, type DeliverableBuildOptions } from '../src/terrain/export/contourDeliverableBuild';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { exportDigests } from '../src/science/exportDigestRecord';
import { reproducibilityLine, verifyScientificArtifactPassport, type ScientificArtifactPassport } from '../src/science/scientificArtifactPassport';
import { MAP_STATES, mapInput } from './helpers/mapSheetStates';
import { REPORT_OPTS, terrainState } from './helpers/terrainReportStates';
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';
import { DEM_PKG_OPTS } from './helpers/demPackageFixture';

const ES = { lang: 'es', numberStyle: 'point' } as const;
const RECENTRED = (d: string): string => `heights recentred in the local frame (source: ${d})`;
const datumLine = (lines: readonly string[]): string =>
  lines.find((l) => l.trim().startsWith('Vertical datum'))!.trim().replace(/^Vertical datum\s+/, '');

describe('the text stamps (DXF, SVG metadata, PNG Description, DEM README)', () => {
  const placed = MAP_STATES.provenance!.provenance!;
  const local = notPlacedProvenance(placed);

  it('in the local frame say the heights are recentred and name the source datum', () => {
    expect(datumLine(provenanceLines(local))).toBe(RECENTRED(placed.verticalDatum));
    expect(datumLine(provenanceLines(placed, { notPlaced: true }))).toBe(RECENTRED(placed.verticalDatum));
  });

  it('placed keep the plain datum', () => {
    expect(datumLine(provenanceLines(placed))).toBe(placed.verticalDatum);
  });

  it('an unknown datum stays unknown in the local frame', () => {
    const unknown = notPlacedProvenance({ ...placed, verticalDatum: 'unknown', datumKnown: false } as ExportProvenance);
    expect(datumLine(provenanceLines(unknown))).toBe('unknown');
  });
});

describe('the SVG title block', () => {
  const r = analyseContours([{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 1 }, { x: 0, y: 4, z: 2 }, { x: 4, y: 4, z: 3 }], { cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'NAVD88' } as never);
  const placed = MAP_STATES.provenance!.provenance!;
  it('says the heights are recentred in the local frame and keeps the plain datum when placed', () => {
    expect(titleLines(r.model, notPlacedProvenance(placed), 'm', 1)).toContain(`Vertical datum: ${RECENTRED(placed.verticalDatum)}`);
    expect(titleLines(r.model, placed, 'm', 1)).toContain(`Vertical datum: ${placed.verticalDatum}`);
  });
});

describe('the contour map sheet', () => {
  const placed = MAP_STATES.provenance!.provenance!;
  const local = notPlacedProvenance(placed);

  it('the vertical row says the heights are recentred in the local frame and is plain when placed', () => {
    expect(mapSheetFacts(mapInput({ provenance: local, worldOrigin: null }), 0).datum).toBe(RECENTRED(placed.verticalDatum));
    expect(mapSheetFacts(mapInput({ provenance: placed }), 0).datum).toBe(placed.verticalDatum);
  });

  it('the styled sheet says it in Spanish', () => {
    const missed: string[] = [];
    const said = mapSheetWords(ES, (m) => missed.push(m)).translate(RECENTRED('NAVD88'));
    expect(missed).toEqual([]);
    expect(said).toBe('alturas recentradas en el marco local (origen: NAVD88)');
  });
});

describe('the terrain report', () => {
  const opts = (o: Partial<TerrainReportContentOptions> = {}): TerrainReportContentOptions => ({ ...REPORT_OPTS, ...o });
  const rows = (c: ReturnType<typeof buildTerrainReportContent>) => c.sections.flatMap((s) => s.rows);

  it('in the local frame says the heights are recentred in its row and its provenance', () => {
    const c = buildTerrainReportContent(terrainState(), opts({ notPlaced: true }));
    expect(rows(c).find((r) => r.label === 'Vertical datum')!.value).toBe(RECENTRED('EPSG:5703'));
    expect(datumLine(c.provenanceLines)).toBe(RECENTRED('EPSG:5703'));
  });

  it('placed keeps the plain datum', () => {
    const c = buildTerrainReportContent(terrainState(), opts());
    expect(rows(c).find((r) => r.label === 'Vertical datum')!.value).toBe('EPSG:5703');
    expect(c.provenanceLines.join('\n')).not.toContain('recentred');
  });

  it('says it in Spanish, and a placed Spanish report does not', () => {
    const w = reportWords(ES);
    const said = w.say('X_datumNotPlaced', { u_d: 'EPSG:5703' });
    expect(said).toBe('alturas recentradas en el marco local (origen: EPSG:5703)');
    const { content: t, missed } = localizeTerrainReport(buildTerrainReportContent(terrainState(), opts({ notPlaced: true })), ES);
    expect(missed).toBeNull();
    expect(rows(t).some((r) => r.value === said)).toBe(true);
    expect(t.provenanceLines.some((l) => l.endsWith(said))).toBe(true);
    const placed = localizeTerrainReport(buildTerrainReportContent(terrainState(), opts()), ES).content;
    expect(placed.provenanceLines.join('\n')).not.toContain('recentradas en el marco local');
  });
});

describe('the GeoJSON metadata and Provenance.json', () => {
  const placed = MAP_STATES.provenance!.provenance!;
  it('keep verticalDatum and add the recentred wording only in the local frame', () => {
    const local = provenanceJson(notPlacedProvenance(placed));
    expect(local.verticalDatum).toBe(placed.verticalDatum);
    expect(local.verticalDatumText).toBe(RECENTRED(placed.verticalDatum));
    expect(local.crsOrigin).toEqual(placed.crsOrigin);
    const plain = provenanceJson(placed);
    expect(plain.verticalDatum).toBe(placed.verticalDatum);
    expect('verticalDatumText' in plain).toBe(false);
  });
});

function points(): Float32Array {
  const p: number[] = [];
  for (let i = 0; i < 30; i += 0.5) for (let j = 0; j < 30; j += 0.5) p.push(i, j, 4 * Math.exp(-((i - 15) ** 2 + (j - 15) ** 2) / 80));
  return new Float32Array(p);
}
const result = () => analyseContours(points(), {
  intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
  shapeStyle: 'generalized', crs: 'EPSG:6346', horizontalEpsg: 6346, verticalEpsg: 5703, verticalDatum: 'NAVD88',
} as Parameters<typeof analyseContours>[1]);
const DIGESTS = exportDigests(null, { source: 'las-vlr', name: 'NAD83(2011) / UTM zone 17N', epsg: 6346, verticalEpsg: 5703 });
const ORIGIN = { x: 548950, y: 4118490, z: 600 };
const text = (b: Uint8Array | null): string => new TextDecoder().decode(b!);

describe('the Complete (ZIP) Provenance.json', () => {
  const build = (worldOrigin: DeliverableBuildOptions['worldOrigin']) => buildContourDeliverableFromResult(result(), {
    decision: validatedDecision(DTM_CLAIMS), basename: 'east', worldOrigin, isGeographic: false,
    linearUnit: 'metre', verticalUnitToMetres: 1, softwareVersion: '0.7.2', metricVersion: 'v0.4.4',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null,
  } as DeliverableBuildOptions);
  it('carries the recentred wording in the local frame only', () => {
    const local = JSON.parse(text(extractEntry(build(null), 'east_Provenance.json'))) as Record<string, unknown>;
    expect(JSON.stringify(local)).toContain(RECENTRED('NAVD88'));
    const placed = JSON.parse(text(extractEntry(build(ORIGIN), 'east_Provenance.json'))) as Record<string, unknown>;
    expect(JSON.stringify(placed)).not.toContain('recentred');
  });
});

describe('the DEM (ZIP)', () => {
  const pkg = (worldOrigin: typeof ORIGIN | null) => buildDemPackage(result(), { basename: 'east', generationDateIso: DEM_PKG_OPTS.generationDateIso, worldOrigin, digests: DIGESTS });
  const passportOf = (zip: Uint8Array): ScientificArtifactPassport => JSON.parse(text(extractEntry(zip, 'east-dtm.tif.olv-passport.json'))) as ScientificArtifactPassport;

  it('the README provenance block says the heights are recentred, and placed keeps NAVD88', () => {
    expect(datumLine(text(extractEntry(pkg(null), 'east-README.txt')).split('\n'))).toBe(RECENTRED('NAVD88'));
    expect(datumLine(text(extractEntry(pkg(ORIGIN), 'east-README.txt')).split('\n'))).toBe('NAVD88');
  });

  it('the passport marks the local frame and its reproducibility line says the CRS is the source CRS, not placed', () => {
    const local = passportOf(pkg(null));
    expect(local.analysis.crs!.localFrame).toBe(true);
    expect(local.analysis.crs!.horizontal).toBe('EPSG:6346');
    expect(local.analysis.crs!.verticalDatum).toBe('NAVD88');
    expect(reproducibilityLine(local)).toContain('CRS source CRS EPSG:6346, not placed (local frame) / heights recentred in the local frame (source: NAVD88)');
    expect(verifyScientificArtifactPassport(local)).toBe('VERIFIED');
  });

  it('a placed passport has no local-frame marker and its line is plain', () => {
    const placed = passportOf(pkg(ORIGIN));
    expect('localFrame' in placed.analysis.crs!).toBe(false);
    expect(reproducibilityLine(placed)).toContain('CRS EPSG:6346 / NAVD88');
    expect(verifyScientificArtifactPassport(placed)).toBe('VERIFIED');
  });

  it('the marker is display only: the Science ID and analysis digest are the same placed and local', () => {
    const local = passportOf(pkg(null));
    const placed = passportOf(pkg(ORIGIN));
    expect(local.scienceId).toBe(placed.scienceId);
    expect(local.analysis.sha256).toBe(placed.analysis.sha256);
  });
});
