/**
 * groundPointsWiring.ts: the ground points export for the active scan.
 *
 * Reads the scan's own local LAS or LAZ file, not the points held for display,
 * so every selected row is a source record as stored.
 */
import type { PointCloud } from '../model/PointCloud';
import { resolveLayerCrs, type CrsService } from '../geo/CrsService';
import { sha256Hex } from './comparePair';
import { mercatorGridOfCrs } from '../geo/CrsValidation';
import { sourceDigestOf } from '../export/exportDigests';
import { cloudFileOf } from '../io/sourceFiles';
import { readLasFileHeader } from '../io/lasRecordWalk';
import { triggerDownload } from '../io/download';
import { SPACING_LADDER, spacingInRecordUnits } from '../terrain/export/groundGrid';
import { buildGroundPointsOutput, groundCrsRefusal, otherSystemNote, selectGroundPoints } from '../terrain/export/groundPointsExport';
import { openGroundPointsDialog } from '../ui/groundPointsDialog';

export interface GroundPointsShell {
  readonly activeCloud: () => PointCloud | null;
  readonly crsService: Pick<CrsService, 'resolveFor'>;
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
  if (!crs) {
    const { source, epsg } = resolveLayerCrs(shell.crsService, cloud);
    return shell.toast(source === 'user-override' && epsg !== undefined
      ? `The file names no coordinate reference system, so a grid spacing has no known unit. This export does not use EPSG:${epsg}, which is set in the Inspector. To give the file a system, export the scan as LAS in a projected system and open the result.`
      : 'The file names no coordinate reference system, so a grid spacing has no known unit.');
  }
  const crsRefusal = groundCrsRefusal(crs);
  if (crsRefusal !== null) return shell.toast(crsRefusal);
  const q = (k: number) => ({ scale: header.scale[k]!, offset: header.offset[k]! });
  const ladder = SPACING_LADDER.filter((s) => spacingInRecordUnits(s, q(0), q(1)).ok);
  if (ladder.length === 0) return shell.toast('None of the offered spacings is a whole number of the file\'s coordinate steps.');
  // A Mercator grid's metre is not a ground metre, so a spacing on it is in source units.
  const unitLabel = mercatorGridOfCrs(crs) !== null ? 'source units' : UNIT_LABEL[crs.linearUnit] ?? crs.linearUnit;

  const otherSystem = (): string | null => otherSystemNote(crs, resolveLayerCrs(shell.crsService, cloud));
  const crsNote = otherSystem();

  openGroundPointsDialog({
    sourceName: file.name,
    unitLabel,
    ladder,
    crsNote: crsNote && `${crsNote} To use another projected system, export the scan as LAS in that system and open the result.`,
    preview: (req, signal, progress) =>
      selectGroundPoints({ file, ...req, signal, onProgress: (pass, done, total) => progress(pass, total > 0 ? done / total : 0) }),
    save: async (selection, opts) => {
      // By the scan it was read from: its layer ID is gone, or names another file, once the scan is closed or replaced.
      const d = await sourceDigestOf({ key: cloud, streamed: false }, undefined, opts.signal).catch(() => null);
      if (opts.signal?.aborted) return;
      const sha = sha256Hex(d?.sha256);
      const id = __BUILD_IDENTITY__;
      const out = await buildGroundPointsOutput({
        selection,
        frame: opts.frame,
        sourceName: file.name,
        sourceSha256: sha,
        ...(sha ? {} : { sourceSha256Note: d?.note ?? 'not computed' }),
        ...(opts.footprint ? { footprint: opts.footprint } : {}),
        crsNote: otherSystem(),
        createdAt: new Date().toISOString(),
        software: { app: 'OpenLiDARViewer', version: id.version, commit: id.commit },
        ...(opts.attribution ? { attribution: opts.attribution } : {}),
        ...(opts.license ? { license: opts.license } : {}),
      });
      if (opts.signal?.aborted) return;
      const stem = file.name.replace(/\.(las|laz)$/i, '');
      triggerDownload(new Blob([out.zip as BlobPart], { type: 'application/zip' }), `${stem}-ground-points.zip`);
    },
    notSaved: () => shell.toast(`The ground points of ${file.name} were not saved: the dialog was closed while the ZIP was being made.`),
  });
}
