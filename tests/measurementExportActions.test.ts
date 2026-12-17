// What these tests would catch:
//
//  - A measurement export written at render-frame coordinates. Measurement
//    points are local residuals; the export frame's origin has to be added back
//    or a UTM scan lands near (0, 0) in the output file.
//  - The export frame read after the serializer import resolves, so a scan swap
//    during the lazy import would pair one scan's origin with another's points.
//  - The units caveat dropped on a scan whose linear scale is unknown, which
//    labels render units as metres in both the GeoJSON note and the CSV
//    evidence column.
//  - An empty measurement set producing a download of an empty file rather than
//    no download at all.
//  - The vertical unit factor lost on the way to the serializer, which silently
//    reverts a compound CRS (metre eastings, foot heights) to one factor.
//  - The integrity report built with a live clock instead of the injected one,
//    which makes the signed report non-reproducible.

import { resolveExportDigests } from '../src/export/exportDigests';
import { measurementCsvProvenance, provenanceSidecarName } from '../src/export/exportProvenanceLines';
import { CLASS_ORIGIN_UNKNOWN_TEXT } from '../src/export/clearedClassNote';
import { describe, it, expect, vi } from 'vitest';
import {
  exportMeasurementsFile,
  exportMeasurementIntegrityReport,
  csvSavedMessage,
  type MeasurementExportActionDeps,
} from '../src/app/measurementExportActions';
import type { Measurement } from '../src/render/measure/types';
import type { MeasurementExportContext } from '../src/export/measurementExport';
import { UTM13 } from './helpers/geoJsonLonLat';

const UTM12 = { ...UTM13, name: 'WGS 84 / UTM zone 12N', epsg: 32612 };

function distance(id: string, a: [number, number, number], b: [number, number, number]): Measurement {
  return { id, kind: 'distance', name: `Distance ${id}`, points: [a, b] };
}

interface Recorded {
  deps: MeasurementExportActionDeps;
  downloads: Array<{ filename: string; text: string }>;
  geoJsonCalls: Array<{ measurements: readonly Measurement[]; ctx: MeasurementExportContext }>;
  csvCalls: Array<{ measurements: readonly Measurement[]; ctx: MeasurementExportContext }>;
  reportArgs: unknown[][];
  order: string[];
}

function deps(over: Partial<MeasurementExportActionDeps> = {}): Recorded {
  const downloads: Recorded['downloads'] = [];
  const geoJsonCalls: Recorded['geoJsonCalls'] = [];
  const csvCalls: Recorded['csvCalls'] = [];
  const reportArgs: unknown[][] = [];
  const order: string[] = [];

  const base: MeasurementExportActionDeps = {
    measure: {
      getMeasurements: () => [distance('m1', [1, 2, 3], [4, 5, 6])],
      worldUp: [0, 0, 1],
      unitToMetres: 1,
      verticalUnitToMetres: 1,
      crsKnown: true,
    geographicCrs: false,
    },
    geo: () => {
      order.push('geo');
      return { origin: [400_000, 3_800_000, 100], crsName: 'WGS 84 / UTM zone 12N', name: 'site/scan.laz', crs: UTM12 };
    },
    upAxis: () => 'z',
    baseName: (n) => n.replace(/^.*\//, '').replace(/\.[^.]+$/, ''),
    downloadText: (filename, text) => {
      downloads.push({ filename, text });
    },
    loadMeasurementExport: async () => {
      order.push('import');
      return {
        measurementsToGeoJSON: (measurements, ctx) => {
          geoJsonCalls.push({ measurements, ctx });
          return '{"geojson":true}';
        },
        measurementsToCsv: (measurements, ctx) => {
          csvCalls.push({ measurements, ctx });
          return 'id,name\n';
        },
        measurementCsvProvenance,
        provenanceSidecarName,
        resolveExportDigests,
      };
    },
    loadMeasurementReport: async () => ({
      resolveExportDigests,
      integrityReportFile: (...args: unknown[]) => {
        reportArgs.push(args);
        return { filename: 'scan-integrity.json', text: '{"report":true}' };
      },
    } as unknown as Awaited<ReturnType<MeasurementExportActionDeps['loadMeasurementReport']>>),
    activeClassificationEpoch: () => 7,
    appVersion: '0.6.6',
    notify: () => undefined,
    now: () => '2026-01-02T03:04:05.000Z',
    ...over,
  };
  return { deps: base, downloads, geoJsonCalls, csvCalls, reportArgs, order };
}

describe('exportMeasurementsFile — landing local points in the source frame', () => {
  it('adds the export origin back, so a UTM scan exports at UTM coordinates', async () => {
    const r = deps();
    await exportMeasurementsFile('geojson', r.deps);
    const { toOutput } = r.geoJsonCalls[0].ctx;
    expect(toOutput([1, 2, 3])).toEqual([400_001, 3_800_002, 103]);
    // A missed origin would put this measurement at the projection's false
    // easting rather than on the survey.
    expect(toOutput([0, 0, 0])).toEqual([400_000, 3_800_000, 100]);
  });

  it('reads the export frame before the serializer import resolves', async () => {
    const r = deps();
    await exportMeasurementsFile('csv', r.deps);
    expect(r.order).toEqual(['geo', 'import']);
  });

  it('carries the CRS label and the up axis into the serializer context', async () => {
    const r = deps();
    await exportMeasurementsFile('geojson', r.deps);
    const ctx = r.geoJsonCalls[0].ctx;
    expect(ctx.crsName).toBe('WGS 84 / UTM zone 12N');
    expect(ctx.up).toEqual([0, 0, 1]);
    // The output frame is projected, never lon/lat, on this path.
    expect(ctx.geographic).toBe(false);
  });

  it('marks a geographic frame unverified for metric columns', async () => {
    // Every fixture set geographicCrs: false, so the guard that stops a lon/lat
    // scan exporting degree differences under `length_m` was never exercised;
    // reverting it to a `geographic: false` literal left the suite green.
    const r = deps({
      measure: {
        getMeasurements: () => [distance('m1', [1, 2, 3], [4, 5, 6])],
        worldUp: [0, 0, 1],
        unitToMetres: 1,
        verticalUnitToMetres: 1,
        crsKnown: true,
        geographicCrs: true,
      },
    });
    await exportMeasurementsFile('csv', r.deps);
    const ctx = r.csvCalls[0].ctx;
    expect(ctx.geographic).toBe(true);
    expect(ctx.unitsVerified, 'a geographic frame was treated as metre-verified').toBe(false);
  });

  it('keeps a separate vertical factor for a compound CRS', async () => {
    const r = deps({
      measure: {
        getMeasurements: () => [distance('m1', [0, 0, 0], [10, 0, 0])],
        worldUp: [0, 0, 1],
        unitToMetres: 1,
        verticalUnitToMetres: 0.3048,
        crsKnown: true,
    geographicCrs: false,
      },
    });
    await exportMeasurementsFile('csv', r.deps);
    const ctx = r.csvCalls[0].ctx;
    expect(ctx.unitToMetres).toBe(1);
    expect(ctx.verticalUnitToMetres).toBeCloseTo(0.3048, 12);
  });

  it('marks units unverified when the scan has no known linear scale', async () => {
    const r = deps({
      measure: {
        getMeasurements: () => [distance('m1', [0, 0, 0], [1, 1, 1])],
        worldUp: [0, 1, 0],
        unitToMetres: 1,
        verticalUnitToMetres: 1,
        crsKnown: false,
    geographicCrs: false,
      },
    });
    await exportMeasurementsFile('geojson', r.deps);
    // The inert factor of 1 makes the metre columns nominal; the flag is what
    // makes the file say so.
    expect(r.geoJsonCalls[0].ctx.unitsVerified).toBe(false);
  });

  it('marks units verified when the scan resolves a real linear scale', async () => {
    const r = deps();
    await exportMeasurementsFile('geojson', r.deps);
    expect(r.geoJsonCalls[0].ctx.unitsVerified).toBe(true);
  });

  it('names the file after the scan, and both formats keep their own extension', async () => {
    const r = deps();
    await exportMeasurementsFile('geojson', r.deps);
    await exportMeasurementsFile('csv', r.deps);
    expect(r.downloads.map((d) => d.filename)).toEqual([
      'scan-measurements.geojson',
      'scan-measurements.csv',
      'scan-measurements.provenance.txt',
    ]);
    expect(r.downloads[0].text).toBe('{"geojson":true}');
    expect(r.downloads[1].text).toBe('id,name\n');
  });

  it('writes the CSV through the spreadsheet CSV writer; GeoJSON and the sidecar stay plain text', async () => {
    const csvFiles: Array<{ filename: string; text: string }> = [];
    const r = deps({ downloadCsv: (filename, text) => { csvFiles.push({ filename, text }); } });
    await exportMeasurementsFile('geojson', r.deps);
    await exportMeasurementsFile('csv', r.deps);
    expect(csvFiles).toEqual([{ filename: 'scan-measurements.csv', text: 'id,name\n' }]);
    expect(r.downloads.map((d) => d.filename)).toEqual(['scan-measurements.geojson', 'scan-measurements.provenance.txt']);
  });

  it('writes a provenance sidecar beside the CSV, and the CSV itself stays plain', async () => {
    const r = deps({
      activeScanBasis: () => ({ pointBasis: 'Point basis: display sample (500 of 2,000 points)', classesEdited: true }),
    });
    await exportMeasurementsFile('csv', r.deps);
    expect(r.downloads[0].text).toBe('id,name\n');
    const side = r.downloads[1];
    expect(side.filename).toBe('scan-measurements.provenance.txt');
    const lines = side.text.trimEnd().split('\n');
    expect(lines[0]).toBe('OpenLiDARViewer measurement CSV provenance');
    expect(lines[1]).toMatch(/^Software: OpenLiDARViewer \d+\.\d+\.\d+\S* \(testtest\)$/);
    expect(lines).toContain('Source file: scan.laz');
    expect(lines.some((l) => l.startsWith('Source SHA-256: '))).toBe(true);
    expect(lines).toContain('CRS: WGS 84 / UTM zone 12N');
    expect(lines).toContain('Point basis: display sample (500 of 2,000 points)');
    expect(lines).toContain('Classes edited in app: yes');
  });

  it('names the CSV and its sidecar on the toast line after a CSV export', async () => {
    const notes: string[] = [];
    const r = deps({ notify: (m) => notes.push(m) });
    await exportMeasurementsFile('csv', r.deps);
    expect(notes).toEqual([
      'Requested downloads for scan-measurements.csv and scan-measurements.provenance.txt. Keep both files together. If your browser asked to allow multiple downloads, allow it.',
    ]);
    expect(csvSavedMessage('a.csv', 'a.provenance.txt')).toMatch(/^Requested downloads for a\.csv and a\.provenance\.txt\. /);
  });

  it('reads the sidecar basis from the export frame\'s source when no hook is given', async () => {
    const key = { pointCount: 400, sourceDeclaredPointCount: 4000, classificationProvenance: 'source', classHandEdits: true };
    const r = deps({
      geo: () => ({ origin: [0, 0, 0], crsName: 'WGS 84 / UTM zone 12N', name: 'site/scan.laz', source: { key, streamed: false } }),
      activeClassificationEpoch: () => 3,
    });
    await exportMeasurementsFile('csv', r.deps);
    const lines = r.downloads[1].text.trimEnd().split('\n');
    expect(lines).toContain('Point basis: display sample (400 of 4,000 points)');
    expect(lines).toContain('Classes edited in app: yes');
  });

  it('says the origin is unknown, never "no", for codes an earlier build changed', async () => {
    const sidecar = async (key: object, epoch: number): Promise<string[]> => {
      const r = deps({
        geo: () => ({ origin: [0, 0, 0], crsName: 'WGS 84 / UTM zone 12N', name: 'site/scan.laz', source: { key, streamed: false } }),
        activeClassificationEpoch: () => epoch,
      });
      await exportMeasurementsFile('csv', r.deps);
      return r.downloads[1].text.trimEnd().split('\n');
    };
    const unknown = { pointCount: 400, classificationProvenance: 'source', classMark: { state: 'source', frame: 0, originUnknown: true } };
    const line = (lines: string[]) => lines.find((l) => l.startsWith('Classes edited in app:'));
    expect(line(await sidecar(unknown, 0))).toBe(`Classes edited in app: origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT})`);
    expect(line(await sidecar(unknown, 2))).toBe(`Classes edited in app: origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT})`);
    // Hand edits come from the class edit history, not the epoch.
    expect(line(await sidecar({ ...unknown, classHandEdits: true }, 2))).toBe(`Classes edited in app: origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT}); edited by hand since`);
    // Codes a file says were edited by hand in an earlier session are not "no" either.
    const earlier = { pointCount: 400, classificationProvenance: 'source', classMark: { state: 'source', frame: 0, edited: true } };
    expect(line(await sidecar(earlier, 0))).toBe('Classes edited in app: yes, in an earlier session (as the source file records)');
    expect(line(await sidecar({ pointCount: 400, classificationProvenance: 'source' }, 0))).toBe('Classes edited in app: no');
  });

  it('carries the heuristic warning in the sidecar for an auto-classified scan', async () => {
    const key = {
      pointCount: 400,
      classificationProvenance: 'derived',
      classMark: { state: 'derived', frame: 0, method: 'olv.class.derived-heuristic@3', filled: false },
    };
    const r = deps({
      geo: () => ({ origin: [0, 0, 0], crsName: 'WGS 84 / UTM zone 12N', name: 'site/scan.laz', source: { key, streamed: false } }),
      activeClassificationEpoch: () => 0,
    });
    await exportMeasurementsFile('csv', r.deps);
    const lines = r.downloads[1].text.trimEnd().split('\n');
    expect(lines).toContain('Classes: derived by the viewer (heuristic, olv.class.derived-heuristic@3), not survey-grade. Validate before use.');
  });

  it('says nothing about derived classes in the sidecar for a source-classified scan', async () => {
    const key = { pointCount: 400, classificationProvenance: 'source', classMark: { state: 'source', frame: 0 } };
    const r = deps({
      geo: () => ({ origin: [0, 0, 0], crsName: 'WGS 84 / UTM zone 12N', name: 'site/scan.laz', source: { key, streamed: false } }),
      activeClassificationEpoch: () => 0,
    });
    await exportMeasurementsFile('csv', r.deps);
    const lines = r.downloads[1].text.trimEnd().split('\n');
    expect(lines.some((l) => l.includes('derived by the viewer'))).toBe(false);
  });

  it('a GeoJSON export shows no sidecar toast', async () => {
    const notes: string[] = [];
    const r = deps({ notify: (m) => notes.push(m) });
    await exportMeasurementsFile('geojson', r.deps);
    expect(notes).toEqual([]);
  });

  it('a CSV with no active scan states the basis was not recorded', async () => {
    const r = deps({ activeScanBasis: () => null });
    await exportMeasurementsFile('csv', r.deps);
    const lines = r.downloads[1].text.trimEnd().split('\n');
    expect(lines).toContain('Point basis: not recorded (no active scan)');
    expect(lines).toContain('Classes edited in app: not recorded');
  });

  it('falls back to a generic stem when the frame carries no scan name', async () => {
    const r = deps({
      geo: () => ({ origin: [0, 0, 0], crsName: undefined, name: null }),
    });
    await exportMeasurementsFile('csv', r.deps);
    expect(r.downloads[0].filename).toBe('measurements-measurements.csv');
  });

  it('downloads nothing at all when no measurement is placed', async () => {
    const load = vi.fn();
    const r = deps({
      measure: {
        getMeasurements: () => [],
        worldUp: [0, 0, 1],
        unitToMetres: 1,
        verticalUnitToMetres: 1,
        crsKnown: true,
    geographicCrs: false,
      },
      loadMeasurementExport: load as unknown as MeasurementExportActionDeps['loadMeasurementExport'],
    });
    await exportMeasurementsFile('geojson', r.deps);
    expect(r.downloads).toEqual([]);
    // The serializer chunk is not even fetched for an empty set.
    expect(load).not.toHaveBeenCalled();
  });
});

describe('exportMeasurementIntegrityReport — a reproducible signed report', () => {
  it('stamps the injected timestamp, epoch and app version rather than a live clock', async () => {
    const r = deps();
    await exportMeasurementIntegrityReport(r.deps);
    const args = r.reportArgs[0];
    expect(args[6]).toBe('2026-01-02T03:04:05.000Z');
    expect(args[7]).toBe(7);
    expect(args[8]).toBe('0.6.6');
  });

  it('passes the scan stem and resolved CRS label through to the report', async () => {
    const r = deps();
    await exportMeasurementIntegrityReport(r.deps);
    const args = r.reportArgs[0];
    expect(args[4]).toBe('scan');
    expect(args[5]).toBe('WGS 84 / UTM zone 12N');
    expect(r.downloads[0]).toEqual({ filename: 'scan-integrity.json', text: '{"report":true}' });
  });

  it('propagates the same units-verified verdict the file export uses', async () => {
    const r = deps({
      measure: {
        getMeasurements: () => [distance('m1', [0, 0, 0], [1, 0, 0])],
        worldUp: [0, 0, 1],
        unitToMetres: 1,
        verticalUnitToMetres: 1,
        crsKnown: false,
    geographicCrs: false,
      },
    });
    await exportMeasurementIntegrityReport(r.deps);
    expect(r.reportArgs[0][9]).toBe(false);
  });

  it('uses a generic stem when the frame carries no scan name', async () => {
    const r = deps({
      geo: () => ({ origin: [0, 0, 0], crsName: undefined, name: null }),
    });
    await exportMeasurementIntegrityReport(r.deps);
    expect(r.reportArgs[0][4]).toBe('scan');
  });

  it('produces no report when no measurement is placed', async () => {
    const r = deps({
      measure: {
        getMeasurements: () => [],
        worldUp: [0, 0, 1],
        unitToMetres: 1,
        verticalUnitToMetres: 1,
        crsKnown: true,
    geographicCrs: false,
      },
    });
    await exportMeasurementIntegrityReport(r.deps);
    expect(r.reportArgs).toEqual([]);
    expect(r.downloads).toEqual([]);
  });
});
