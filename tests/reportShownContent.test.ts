/**
 * reportShownContent.test.ts
 *
 * The scan report's fixed sentences speak only about content the PDF shows,
 * and the inspection summary and the Scan quality section state one attribute
 * list: the same names, in the same order.
 */
import { describe, it, expect } from 'vitest';
import { buildInspectionSummary } from '../src/report/ReportFindings';
import { composeReportInputs, generateReport } from '../src/report';
import type { MetadataInputs } from '../src/report/ReportMetadataSection';
import type { ReportProvenanceFingerprint } from '../src/report/types';
import type { ScanQualityFacts } from '../src/report/ReportScanQuality';
import { extractTextOps } from './pdfTextOps';
import { classify, type ScanSignals } from '../src/diagnostics/provenance';

const metadata: MetadataInputs = {
  fileName: 'site.las', format: 'LAS',
  sourcePointCount: 160_000, width: 400, depth: 400, height: 0.2,
  density: 1, hasRgb: true, hasIntensity: true, hasClassification: true,
  crsName: 'WGS 84 / UTM zone 13N (EPSG:32613)', crsUnit: 'metre',
};

const als: ReportProvenanceFingerprint = {
  label: 'Aerial / airborne LiDAR (ALS)',
  confidence: 'medium',
  signals: ['Point density signature'],
  bounds: [{ label: 'Typical density (USGS QL2)', value: '>= 2 pts/m^2', source: 'USGS Lidar Base Specification' }],
  disclaimer: 'Expected ranges from the cited literature, not guarantees; validate against ground control if survey-grade accuracy is required.',
};

const facts: ScanQualityFacts = {
  crsKnown: true, datumKnown: false, crsName: 'WGS 84 / UTM zone 13N (EPSG:32613)', datumName: null,
  hasClassification: true, classificationDerived: false,
  attributes: [
    { name: 'RGB colour', present: true },
    { name: 'Intensity', present: true },
    { name: 'Classification', present: true },
    { name: 'GPS time', present: false },
  ],
};

async function reportText(
  templateId: 'scan-qa' | 'survey-summary' | 'technical-report',
  provenance: ReportProvenanceFingerprint = als,
): Promise<string[]> {
  const inputs = composeReportInputs({
    templateId, title: 'Site', metadata, provenance, scanQualityFacts: facts,
    visuals: [], annotations: [], measurements: [], unitSystem: 'metric',
  });
  const r = await generateReport(inputs);
  return (await extractTextOps(new Uint8Array(await r.blob.arrayBuffer()))).map((o) => o.text);
}

describe('inspection summary attributes', () => {
  it('states the Scan quality list when the report has one', () => {
    const s = buildInspectionSummary(metadata, als, facts.attributes);
    expect(s.findings.find((f) => f.label === 'Attributes')?.value).toBe('RGB colour, Intensity, Classification (absent: GPS time)');
  });

  it('uses the same names and order from the metadata alone', () => {
    const s = buildInspectionSummary({ ...metadata, hasIntensity: false });
    expect(s.findings.find((f) => f.label === 'Attributes')?.value).toBe('RGB colour, Classification (absent: Intensity)');
  });

  it('names no accuracy tier, since the summary never shows one', () => {
    expect(buildInspectionSummary(metadata, als).caveats.join(' ')).not.toMatch(/accuracy tier/);
  });
});

describe('report boilerplate matches what is printed', () => {
  it('the compact provenance prints no disclaimer about ranges it leaves out', async () => {
    for (const id of ['scan-qa', 'survey-summary'] as const) {
      const text = (await reportText(id)).join('\n');
      expect(text).not.toMatch(/Expected ranges/);
      expect(text).not.toMatch(/accuracy tier/);
    }
  }, 60_000);

  it('the full provenance keeps the disclaimer beside its ranges', async () => {
    const text = (await reportText('technical-report')).join('\n');
    expect(text).toMatch(/Typical density \(USGS QL2\)/);
    expect(text).toMatch(/Expected ranges from the cited literature/);
  }, 60_000);

  it('Scan QA states one attribute list', async () => {
    const text = (await reportText('scan-qa')).join('\n');
    expect(text).toMatch(/RGB colour, Intensity, Classification \(absent: GPS time\)/);
    expect(text).toMatch(/RGB colour, Intensity, Classification/);
    expect(text).not.toMatch(/classification, intensity, RGB/);
  }, 60_000);
});

/** An airborne density signature: 2 pts/m^2 over 16 ha. */
const alsSignals: ScanSignals = {
  sourceFormat: 'las', pointCount: 320_000, extent: [400, 400, 20], densityPerSqM: 2,
};

describe('a ruled-out airborne guess prints no ranges disclaimer', () => {
  it('the density signature alone reads as ALS with ranges', () => {
    const fp = classify(alsSignals);
    expect(fp.captureType).toBe('aerial-als');
    expect(fp.bounds.length).toBeGreaterThan(0);
  });

  it('a compact-object shape drops the ranges and their disclaimer', () => {
    const fp = classify({ ...alsSignals, isNonTerrain: true });
    expect(fp.bounds).toEqual([]);
    expect(fp.disclaimer).not.toMatch(/Expected ranges/);
    expect(fp.disclaimer).toBe('The capture method is not determined, so no accuracy ribbon is shown.');
  });

  it('a declared ground instrument drops them too', () => {
    const fp = classify({ ...alsSignals, declaredGroundInstrument: 'tripod station' });
    expect(fp.captureType).toBe('unknown');
    expect(fp.bounds).toEqual([]);
    expect(fp.disclaimer).not.toMatch(/Expected ranges/);
  });

  it('compact and full reports print no ranges sentence for it', async () => {
    const fp = classify({ ...alsSignals, isNonTerrain: true });
    for (const id of ['scan-qa', 'technical-report'] as const) {
      const text = (await reportText(id, fp)).join('\n');
      expect(text).toMatch(/Capture method not determined/);
      expect(text).not.toMatch(/Expected ranges/);
      expect(text).toMatch(/no accuracy ribbon is shown/);
    }
  }, 60_000);
});
