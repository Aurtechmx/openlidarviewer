/**
 * groundPointsWiring.ts: the ground points export for the active scan.
 *
 * Reads the scan's own local LAS or LAZ file, not the points held for display,
 * so every selected row is a source record as stored.
 */
import type { PointCloud } from '../model/PointCloud';
import type { SessionSourceDeps } from './projectFrame';
import { sha256Hex } from './comparePair';
import { mercatorGridOfCrs } from '../geo/CrsValidation';
import { cloudFileOf } from '../io/sourceFiles';
import { readLasFileHeader } from '../io/lasRecordWalk';
import { triggerDownload } from '../io/download';
import { SPACING_LADDER, spacingInRecordUnits } from '../terrain/export/groundGrid';
import { buildGroundPointsOutput, selectGroundPoints } from '../terrain/export/groundPointsExport';
import { openGroundPointsDialog } from '../ui/groundPointsDialog';

export interface GroundPointsShell {
  readonly activeCloud: () => PointCloud | null;
  readonly stableIdFor: (cloud: PointCloud) => string | null;
  readonly sourceIdentity?: SessionSourceDeps;
  readonly toast: (message: string) => void;
}

const UNIT_LABEL: Record<string, string> = { metre: 'm', foot: 'ft', 'us-survey-foot': 'US ft' };

export async function exportGroundPoints(shell: GroundPointsShell): Promise<void> {
  const cloud = shell.activeCloud();
  const file = cloud ? cloudFileOf(cloud) : undefined;
  if (!cloud || !file || !/\.(las|laz)$/i.test(file.name)) {
    shell.toast('Ground points are read from a local LAS or LAZ scan. A streamed scan is not supported.');
    return;
  }
  let header;
  try {
    ({ header } = await readLasFileHeader(file));
  } catch (e) {
    shell.toast(`${file.name} cannot be read record by record: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  const crs = header.crs;
  if (!crs) return shell.toast('The file names no coordinate reference system, so a grid spacing has no known unit.');
  if (crs.isGeographic) return shell.toast('The file is in geographic coordinates (degrees); a metric grid needs a projected coordinate system.');
  if (crs.linearUnit === 'unknown') return shell.toast('The horizontal unit of the file\'s coordinate system is not known, so a grid spacing cannot be given in it.');
  const q = (k: number) => ({ scale: header.scale[k]!, offset: header.offset[k]! });
  const ladder = SPACING_LADDER.filter((s) => spacingInRecordUnits(s, q(0), q(1)).ok);
  if (ladder.length === 0) return shell.toast('None of the offered spacings is a whole number of the file\'s coordinate steps.');
  // A Mercator grid's metre is not a ground metre, so a spacing on it is in source units.
  const unitLabel = mercatorGridOfCrs(crs) !== null ? 'source units' : UNIT_LABEL[crs.linearUnit] ?? crs.linearUnit;

  openGroundPointsDialog({
    sourceName: file.name,
    unitLabel,
    ladder,
    preview: (req, signal, progress) =>
      selectGroundPoints({ file, ...req, signal, onProgress: (pass, done, total) => progress(pass, total > 0 ? done / total : 0) }),
    save: async (selection, opts) => {
      const stable = shell.stableIdFor(cloud);
      const d = await shell.sourceIdentity?.digest(stable).catch(() => null);
      const sha = sha256Hex(d?.sha256);
      const id = __BUILD_IDENTITY__;
      const out = await buildGroundPointsOutput({
        selection,
        frame: opts.frame,
        sourceName: file.name,
        sourceSha256: sha,
        ...(sha ? {} : { sourceSha256Note: d?.note ?? 'not computed' }),
        ...(opts.footprint ? { footprint: opts.footprint } : {}),
        createdAt: new Date().toISOString(),
        software: { app: 'OpenLiDARViewer', version: id.version, commit: id.commit },
        ...(opts.attribution ? { attribution: opts.attribution } : {}),
        ...(opts.license ? { license: opts.license } : {}),
      });
      const stem = file.name.replace(/\.(las|laz)$/i, '');
      triggerDownload(new Blob([out.zip as BlobPart], { type: 'application/zip' }), `${stem}-ground-points.zip`);
    },
  });
}
