/**
 * reportOrientationInputs.ts (test helper, not a suite): a scan report's
 * inputs with a fixed export time, for the orientation tests and page images.
 */
import { composeReportInputs, type ReportInputs } from '../../src/report';
import { fingerprintFor } from '../../src/diagnostics/provenance';

export function reportInputs(templateId: ReportInputs['templateId'], theme?: 'sheet-light' | 'sheet-dark'): ReportInputs {
  const f = fingerprintFor('drone-lidar');
  const composed = composeReportInputs({
    templateId, title: 'Scan report', subtitle: 'site_scan_with_a_rather_long_file_name.laz',
    metadata: { fileName: 'site_scan_with_a_rather_long_file_name.laz', format: 'LAZ', sourcePointCount: 1_250_000, width: 120, depth: 80, height: 22.5, density: 130, hasRgb: true, hasIntensity: true, hasClassification: true },
    visuals: [],
    annotations: [],
    measurements: [],
    unitSystem: 'metric' as never,
    provenance: { label: f.label, confidence: f.confidence, signals: f.signals, bounds: f.bounds.map((b) => ({ label: b.label, value: b.value, source: b.source })), disclaimer: f.disclaimer },
    technicalNotes: 'Flown at 80 m above ground. Ground control was not used, so positions are as the receiver logged them.',
    ...(theme ? { branding: { theme } } : {}),
  });
  return {
    ...composed, cover: { ...composed.cover, exportedAt: '2026-11-07T12:00:00.000Z' },
    annotations: [{ title: 'Culvert inlet', type: 'note', note: 'Check the grate after the next storm and photograph the outlet.', position: { x: 512034.12, y: 2150123.45, z: 101.2 }, frame: 'world', createdAt: Date.UTC(2026, 10, 7, 11) }],
    measurements: [{ name: 'Fence line', kind: 'distance', value: '42.18 m', pointCount: 2 }, { name: 'Pad', kind: 'area', value: '318.40 m²', pointCount: 6 }],
  };
}

