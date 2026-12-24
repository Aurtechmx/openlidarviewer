/**
 * groundWarningDeliverables.test.ts: every deliverable from one run states the
 * ground the same way. When the run cannot vouch that the class 2 that built
 * the surface is the producer's as delivered, the report, the export
 * provenance, the DEM package README and the contour deliverable all say
 * "Used" class 2, never "Trusted". A run on the producer's class 2 keeps
 * "Trusted".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyseContours, type AnalyseContoursParams, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { groundWarningFor } from '../src/terrain/ground/terrainExecution';
import { buildExportProvenance, provenanceJson } from '../src/terrain/export/exportProvenance';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { buildContourDeliverableFromResult } from '../src/terrain/export/contourDeliverableBuild';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { textOf } from './helpers/zipReader';

const BASE = {
  cellSizeM: 1, verticalAxis: 'z', horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
  verticalScaleKnown: true, horizontalScaleKnown: true, crs: 'EPSG:26912', verticalDatum: 'NAVD88', intervalM: 0.5,
} as AnalyseContoursParams;

/** A gentle slope where every ground candidate is class 2, so the class 2 path runs. */
function class2Run(): AnalyseContoursResult {
  const p: number[] = [];
  for (let y = 0; y < 30; y += 0.5) for (let x = 0; x < 30; x += 0.5) p.push(x + 0.1, y + 0.1, Math.fround(x * 0.1 + y * 0.05));
  const n = p.length / 3;
  const cls = Uint8Array.from({ length: n }, (_, i) => (i % 7 === 0 ? 5 : 2));
  return analyseContours(Float32Array.from(p), { ...BASE, classification: cls });
}

const TRUSTED = /^Trusted \d[\d,]* ASPRS class 2 \(ground\) point\(s\)/;
const USED = /^Used \d[\d,]* ASPRS class 2 \(ground\) point\(s\)/;

describe('groundWarningFor', () => {
  const w = 'Trusted 1,234 ASPRS class 2 (ground) point(s) as the DTM surface; SMRF ground re-derivation skipped (every ground node is a measured cell).';
  it('says Used when the ground is derived, and leaves the rest of the sentence', () => {
    expect(groundWarningFor(w, true)).toBe('Used 1,234 ASPRS class 2 (ground) point(s) as the DTM surface; SMRF ground re-derivation skipped (every ground node is a measured cell).');
  });
  it('keeps Trusted on producer ground, and leaves other warnings alone', () => {
    expect(groundWarningFor(w, false)).toBe(w);
    expect(groundWarningFor('Removed 3 outlier ground cell(s).', true)).toBe('Removed 3 outlier ground cell(s).');
  });
});

describe('one run, every deliverable', () => {
  const r = class2Run();

  it('the core states the class 2 path as trusted', () => {
    expect(r.execution?.ground.source).toBe('class-2');
    expect(r.warnings.some((w) => TRUSTED.test(w))).toBe(true);
  });

  it('the export provenance (GeoJSON, contour JSON metadata) follows the frame', () => {
    const derived = buildExportProvenance(r, { verticalUnitToMetres: 1, groundIsDerived: true });
    expect(derived.warnings.some((w) => USED.test(w))).toBe(true);
    expect(derived.warnings.some((w) => TRUSTED.test(w))).toBe(false);
    expect((provenanceJson(derived).warnings as string[]).some((w) => TRUSTED.test(w))).toBe(false);
    const producer = buildExportProvenance(r, { verticalUnitToMetres: 1, groundIsDerived: false });
    expect(producer.warnings.some((w) => TRUSTED.test(w))).toBe(true);
    expect(buildExportProvenance(r, { verticalUnitToMetres: 1 }).warnings.some((w) => TRUSTED.test(w))).toBe(true);
  });

  it('the DEM package README says Used, as the report does', () => {
    const readme = (groundIsDerived: boolean): string =>
      textOf(buildDemPackage(r, { basename: 'site', verticalUnitToMetres: 1, generationDateIso: '2026-01-01T00:00:00.000Z', groundIsDerived }), 'site-README.txt');
    const derived = readme(true);
    expect(derived).toMatch(/ {2}- Used \d[\d,]* ASPRS class 2 \(ground\) point\(s\)/);
    expect(derived).not.toMatch(/Trusted \d[\d,]* ASPRS class 2/);
    expect(readme(false)).toMatch(/ {2}- Trusted \d[\d,]* ASPRS class 2 \(ground\) point\(s\)/);
  });

  it('the terrain report and the DEM README name the same count', () => {
    const report = buildTerrainReportContent(r, { verticalUnitToMetres: 1, groundIsDerived: true });
    const fromReport = report.warnings.find((w) => USED.test(w));
    expect(fromReport).toBeDefined();
    const readme = textOf(buildDemPackage(r, { basename: 'site', verticalUnitToMetres: 1, generationDateIso: '2026-01-01T00:00:00.000Z', groundIsDerived: true }), 'site-README.txt');
    expect(readme).toContain(`  - ${fromReport}`);
  });

  it('the Contour Studio deliverable provenance says Used', () => {
    const zip = buildContourDeliverableFromResult(r, {
      decision: validatedDecision(DTM_CLAIMS), basename: 'site', isGeographic: false,
      softwareVersion: '0.7.2', metricVersion: 'v0.4.1', generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      exportPermit: null, verticalUnitToMetres: 1, groundIsDerived: true,
    });
    const text = textOf(zip, 'site_Provenance.json');
    expect(text).toMatch(/Used \d[\d,]* ASPRS class 2/);
    expect(text).not.toMatch(/Trusted \d[\d,]* ASPRS class 2/);
  });

  it('the panel passes the frame\'s ground fact to every export that writes the warnings', () => {
    const src = readFileSync('src/ui/AnalysePanel.ts', 'utf8');
    // Report, contour formats, Contour Studio deliverable and map sheet.
    expect(src.split('groundIsDerived: this._contourFrame?.groundIsDerived !== false').length - 1).toBe(4);
    // The DEM package reads its frame once, when the export starts.
    const dem = src.slice(src.indexOf('private async _exportDemPackage('));
    expect(dem.indexOf('const frame = this._contourFrame')).toBeGreaterThan(0);
    expect(dem.indexOf('groundIsDerived: frame?.groundIsDerived !== false')).toBeGreaterThan(dem.indexOf('const frame = this._contourFrame'));
    expect(readFileSync('src/ui/mapSheetBuild.ts', 'utf8')).toContain('groundIsDerived: env.groundIsDerived,');
  });
});
