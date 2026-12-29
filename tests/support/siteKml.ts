/**
 * siteKml.ts: the Site KML button, pressed with the dependencies main.ts hands
 * it, read from its source, over scans open in the app's own viewer.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as kmlActions from '../../src/app/kmlActions';
import { activeSpatialUpAxis } from '../../src/app/layerUpFrames';
import { ownershipViewOf } from '../../src/app/measurementOwnership';
import { exportGeoContext, type ReportExportDeps } from '../../src/app/reportExport';
import { loadKmlExport } from '../../src/lazyChunks';
import type { PointCloud } from '../../src/model/PointCloud';
import type { ScanScene } from './scanScene';

const main = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'main.ts'), 'utf8');
/** The object main.ts writes for the site KML. */
const WIRING = /\nconst kmlDeps: KmlActionDeps = (\{[\s\S]*?\n\});\n/.exec(main)?.[1] ?? '';

/** Press Site KML: the file, what the button and the export refuse, and the messages. `anyway`: also with the button off. */
export async function siteKml(s: ScanScene, over: Partial<kmlActions.KmlActionDeps> = {}, anyway = false) {
  const files: { name: string; text: string }[] = [];
  const refused: string[] = [];
  const said: string[] = [];
  const activeCloud = (): PointCloud | null => (s.active() ? s.viewer.getCloud(s.active()!) ?? null : null);
  const scans = { get activeId() { return s.active(); }, activeCloud };
  const scope: Record<string, unknown> = {
    ...kmlActions, ownershipViewOf, loadKmlExport, scans, viewer: s.viewer, crsService: s.crs, runtime: { layerIdentity: s.identity },
    viewBookmarks: { savedViews: s.savedViews }, baseName: (name: string) => name.replace(/\.[^.]+$/, ''),
    exportGeoContext: () => exportGeoContext({ getViewer: () => s.viewer, scans, crsCurrent: () => s.crs.current() } as unknown as ReportExportDeps),
    activeUpAxis: () => activeSpatialUpAxis({ activeCloud, streaming: () => !!s.viewer.streamingCloud, crs: s.crs }),
    downloadText: (name: string, text: string) => { files.push({ name, text }); },
    dropZone: { task: { setError: (m: string) => { refused.push(m); } } }, showLassoToast: (m: string) => { said.push(m); },
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const wired = new Function(...Object.keys(scope), `return ${WIRING};`)(...Object.values(scope)) as kmlActions.KmlActionDeps; // NOSONAR S1523: the text is src/main.ts of this repository
  const deps = { ...wired, ...over };
  const status = kmlActions.siteKmlStatus(deps);
  if (status.ready || anyway) await kmlActions.exportSiteKml(deps);
  const text = files[0]?.text ?? '';
  const placemarks = [...text.matchAll(/<Placemark>[\s\S]*?<\/Placemark>/g)].map((m) => m[0]);
  const at = (p: string): string => [/<longitude>([^<]*)/, /<latitude>([^<]*)/].map((r) => r.exec(p)?.[1]).join(', ');
  return {
    status, refused, said, file: files[0]?.name,
    names: placemarks.map((p) => /<name>([^<]*)/.exec(p)![1]!),
    views: Object.fromEntries(placemarks.filter((p) => p.includes('<LookAt>')).map((p) => [/<name>([^<]*)/.exec(p)![1]!, at(p)])),
    points: Object.fromEntries(placemarks.filter((p) => p.includes('<Point>')).map((p) => [/<name>([^<]*)/.exec(p)![1]!, /<coordinates>([^<]*)/.exec(p)![1]!.trim().split(',').slice(0, 2).join(', ')])),
    about: /<Document>[\s\S]*?<description>([\s\S]*?)<\/description>/.exec(text)?.[1] ?? '',
  };
}
