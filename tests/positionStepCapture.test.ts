/**
 * A file that stores 32-bit coordinates holds positions a step apart, and a
 * figure below that step is withheld. The step is a fact of the scan, so an
 * export reads it with the other scan facts: closing the scan while the source
 * file is hashed must not turn a withheld figure into a plain number.
 */
import { describe, expect, it } from 'vitest';
import { exportMeasurementIntegrityReport, exportMeasurementsFile, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import * as report from '../src/export/measurementReport';
import * as serializers from '../src/export/measurementExport';
import { UTM13 } from './helpers/geoJsonLonLat';

const ORIGIN: [number, number, number] = [400000, 3200000, 500];
/** Y values 0.25 m apart. */
const STEP = { step: [0.03125, 0.25, 2 ** -15], zero: [0, 0, 0] };

/** One open scan with a 0.25 m distance on it. The hash of its file ends when `hashed` is called. */
function scan(streamed: boolean) {
  let open = true;
  let hashed: () => void = () => {};
  const hash = new Promise<void>((r) => { hashed = r; });
  const files: string[] = [];
  const write = (_name: string, text: string): void => { files.push(text); };
  const resolveExportDigests = async () => { await hash; return {}; };
  const deps = {
    measure: {
      getMeasurements: () => [{ id: 'm1', kind: 'distance', name: 'Gap', closed: false, points: [[0, 0, 0], [0, 0.25, 0]] }],
      worldUp: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, crsKnown: true, geographicCrs: false,
    },
    geo: () => ({ origin: ORIGIN, crsName: UTM13.name, name: 'site.ply', crs: UTM13 }),
    layers: {
      view: {
        clouds: () => (open && !streamed ? ['cloud_1'] : []),
        getCloud: () => (open && !streamed ? { name: 'site.ply', sourceOrigin: ORIGIN, metadata: { crs: UTM13, sourceFloat32: STEP } } : undefined),
        layerProjectOffset: () => null,
        get streamingCloud() { return open && streamed ? { renderOrigin: ORIGIN, sourceFloat32: STEP } : null; },
      },
      stableIdFor: () => 'layer-a',
    },
    upAxis: () => 'z', baseName: (n: string) => n.replace(/\.[^.]+$/, ''), downloadText: write, downloadCsv: write,
    loadMeasurementReport: async () => ({ ...report, resolveExportDigests }),
    loadMeasurementExport: async () => ({ ...serializers, resolveExportDigests }),
    activeClassificationEpoch: () => 0, activeScanBasis: () => null, appVersion: '0', now: () => '2027-01-02T09:00:00.000Z', notify: () => {},
  } as unknown as MeasurementExportActionDeps;
  return { deps, files, hashed: () => hashed(), close: () => { open = false; } };
}

/** Start `press`, close the scan or not while its file is hashed, and return the first file written. */
async function written(streamed: boolean, close: boolean, press: (deps: MeasurementExportActionDeps) => Promise<void>): Promise<string> {
  const s = scan(streamed);
  const run = press(s.deps);
  await new Promise((r) => setTimeout(r, 0));
  if (close) s.close();
  s.hashed();
  await run;
  return s.files[0]!;
}

describe.each([['stays open', false], ['is closed while its file is hashed', true]])('a distance below the stored step, when the scan %s', (_what, close) => {
  it('has no value in the integrity report', async () => {
    const [finding] = (JSON.parse(await written(false, close, exportMeasurementIntegrityReport)) as { findings: { value: number | null; caveats?: string[] }[] }).findings;
    expect(finding!.value).toBeNull();
    expect(finding!.caveats!.join(' ')).toContain('32-bit coordinates about 250.00 mm apart');
  });

  it('has no value in the CSV of a streamed scan', async () => {
    const [head, row] = (await written(true, close, (deps) => exportMeasurementsFile('csv', deps))).split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
    expect(row!.split(',')[head!.split(',').indexOf('length_m')]).toBe('');
    expect(row).toContain('32-bit coordinates about 250.00 mm apart');
  });
});
