/**
 * validationJsonUnit.test.ts — Validation.json names the unit of its figures.
 *
 * The hold-out residuals are converted to metres when the frame states a
 * vertical scale, and stay in the source Z unit when it does not. The file
 * wrote rmse, mae, p95, bias and nmad bare, so in a foot package (README:
 * "Vertical unit: ft") a metre RMSE of 0.049 read as 0.049 ft.
 */
import { describe, it, expect } from 'vitest';
import { analyseContours, type AnalyseContoursParams } from '../src/terrain/contour/analyseContours';
import { validationDeliverableJson } from '../src/terrain/export/contourDeliverableJson';
import { buildContourPackageManifest } from '../src/terrain/contourStudio/contourPackageManifest';
import { validatedDecision } from './helpers/exportDecisions';

const FT = 0.3048;

/** A gentle slope with small deterministic roughness; z in metres. */
function slopeMetres(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x <= 30; x += 0.5) {
    for (let y = 0; y <= 30; y += 0.5) pts.push(x, y, 10 + x * 0.04 + ((x * 3 + y * 7) % 4) * 0.01);
  }
  return new Float32Array(pts);
}

/** The same points with Z written in international feet. */
function slopeFeetZ(): Float32Array {
  const m = slopeMetres();
  const out = new Float32Array(m.length);
  for (let i = 0; i < m.length; i += 3) {
    out[i] = m[i]; out[i + 1] = m[i + 1]; out[i + 2] = m[i + 2] / FT;
  }
  return out;
}

const BASE: AnalyseContoursParams = { cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', horizontalUnitToMetres: 1 };

describe('Validation.json names the unit of its error figures', () => {
  it('a foot-Z scan with a stated vertical scale writes unit "m", and the figures are metres', () => {
    const feet = analyseContours(slopeFeetZ(), { ...BASE, verticalUnitToMetres: FT, verticalScaleKnown: true });
    const metres = analyseContours(slopeMetres(), { ...BASE, verticalUnitToMetres: 1, verticalScaleKnown: true });
    const jf = validationDeliverableJson(feet.validation, true);
    const jm = validationDeliverableJson(metres.validation, true);
    expect(jf.unit).toBe('m');
    expect(jm.unit).toBe('m');
    // Same terrain, so the metre figures agree; read as feet they would be 3.28x smaller.
    expect(jf.rmse as number).toBeGreaterThan(0);
    expect(Math.abs((jf.rmse as number) - (jm.rmse as number)) / (jm.rmse as number)).toBeLessThan(0.05);
  });

  it('a scan with no stated vertical scale says its figures are in source Z units', () => {
    const r = analyseContours(slopeFeetZ(), { ...BASE, verticalScaleKnown: false });
    expect(validationDeliverableJson(r.validation, true).unit).toBe('source Z units');
  });

  it('a report that does not say which unit it holds writes "unknown", never "m"', () => {
    const r = analyseContours(slopeMetres(), { ...BASE, verticalUnitToMetres: 1, verticalScaleKnown: true });
    const { residualUnit: _drop, ...bare } = r.validation;
    expect(validationDeliverableJson(bare).unit).toBe('unknown');
  });

  it('the README entry for Validation.json points at the unit field', () => {
    const m = buildContourPackageManifest({
      projectName: 'Feet site',
      decision: validatedDecision(),
      available: {
        pdf: false, analyticalGeojson: false, cartographicGeojson: false, nativeGeojson: false, cartographicDxf: false,
        dtm: false, hillshade: false, support: false, uncertainty: false,
        validationJson: true, provenanceJson: false, studioJson: false,
      },
      provenance: { crs: 'EPSG:2229', verticalDatum: 'EPSG:5703', horizontalUnit: 'ftUS', verticalUnit: 'ft', software: 'OpenLiDARViewer', softwareVersion: '0.7.2' },
      citation: 'Cite OpenLiDARViewer.',
    });
    const line = m.readme.split('\n').find((l) => l.includes('Validation.json'));
    expect(line).toMatch(/"unit" field/);
  });
});
