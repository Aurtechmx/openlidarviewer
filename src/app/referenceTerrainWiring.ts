/**
 * referenceTerrainWiring.ts: open an elevation raster and compare it with the
 * terrain on screen.
 *
 * Reads the Analyse panel's current result and the scan's coordinate system.
 * The raster is read by `io/referenceGrid.ts` and never opened as a scan or an
 * image. A comparison that ends after the terrain changed is dropped.
 */
import type { SpatialContext } from '../geo/SpatialContext';
import {
  coordinateEpochOf, ESRI_DEFAULT_NODATA, importReferenceGrid, probeReferenceGrid, referenceBudget, ReferenceGridError, wholeWindow, windowOrigin, windowOver,
  type HeightSurface, type ReferenceImportOptions, type ReferenceProbe, type ReferenceWindow,
} from '../io/referenceGrid';
import { analysedBasisLine, isSampledBasis } from '../terrain/export/analysedBasis';
import { basisWarnings } from '../process/runRecord';
import { currentTerrainGrid, type CurrentPlacement } from '../terrain/change/currentTerrainGrid';
import { comparisonIssues, compareWithReference, type ComparisonIssue, type CurrentGrid } from '../terrain/change/referenceComparison';
import { describeVerticalReference } from '../geo/frameCompatibility';
import { safeEntryName } from '../export/safeText';
import { triggerDownload } from '../io/download';
import { SOURCE_NOT_SUPPLIED_NOTE } from '../science/exportDigestRecord';
import { referenceDifferenceZip } from '../terrain/change/referenceDifferenceExport';
import { terrainRunReads } from './projectFrame';
import { checkpointInputOf, unitSymbol, type CheckpointTerrainInput, type TerrainResultPanel } from './checkpointWiring';
import { openReferenceTerrainDialog, type ReferenceChoice, type ReferencePreview, type ReferenceRead, type ReferenceRunResult, type TerrainBasis } from '../ui/referenceTerrainDialog';

export type ReferenceTerrainInput = Pick<CheckpointTerrainInput, 'result' | 'worldOriginX' | 'worldOriginY' | 'worldOriginZ' | 'sceneUpAxis' | 'filename' | 'isStale' | 'onResultChange' | 'analysedBasis' | 'exportDigests'>;

export interface ReferenceTerrainShell {
  readonly input: () => Promise<ReferenceTerrainInput | null>;
  /** The coordinate system of the open scan and its WKT. */
  readonly frame: () => { readonly context: SpatialContext; readonly wkt: string | null };
  readonly toast: (message: string) => void;
  /** Reads an ASCII grid; in a worker by default. */
  readonly readAscii?: ReferenceImportOptions['readAscii'];
}

/** The part of the app shell this feature reads. */
export interface ReferenceTerrainHost {
  readonly panel: () => Promise<TerrainResultPanel>;
  readonly crs: { readonly context: () => SpatialContext; readonly current: () => { readonly wkt?: string } | null };
  readonly toast: (message: string) => void;
}

const STALE = 'The terrain on screen changed. Close this dialog and open it again to compare with the current terrain.';

const count = (n: number): string => n.toLocaleString('en-US');
const place = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 4 });
const size = (w: ReferenceWindow): string => `${count(w.width)} by ${count(w.height)} cells`;

export function openReferenceTerrain(host: ReferenceTerrainHost): Promise<void> {
  return openReferenceComparison({
    input: () => host.panel().then(checkpointInputOf),
    frame: () => ({ context: host.crs.context(), wkt: host.crs.current()?.wkt ?? null }),
    toast: host.toast,
  });
}

/** Open the dialog, or say why the terrain on screen cannot be compared with a file. */
export async function openReferenceComparison(shell: ReferenceTerrainShell): Promise<void> {
  const inp = await shell.input();
  if (!inp) { shell.toast('Run terrain analysis first. A reference terrain is compared with its current result.'); return; }
  if (inp.sceneUpAxis === 'y') { shell.toast('A reference terrain is compared on Z-up scans.'); return; }
  const { worldOriginX: x, worldOriginY: y, worldOriginZ: z } = inp;
  if (x === null || y === null || z === null) { shell.toast('The terrain has no world position, so a reference file cannot be placed on it.'); return; }
  const { context, wkt } = shell.frame();
  const at: CurrentPlacement = { origin: { x, y, z }, context, crsWkt: wkt, coordinateEpoch: coordinateEpochOf(wkt) };
  openReferenceTerrainDialog({
    scanLabel: inp.filename ?? 'the open scan',
    terrain: terrainBasisOf(inp),
    preview: (files, signal) => previewReference(inp, at, files, signal, shell.readAscii),
    onTerrainChange: (changed) => inp.onResultChange?.(() => { if (inp.isStale()) changed(); }) ?? (() => {}),
  });
}

/** The files of the scans the analysis read. The name in `filename` has no extension and stands in for a run that recorded none. */
function terrainFilesOf({ result, filename }: ReferenceTerrainInput): string[] {
  const read = (terrainRunReads(result)?.names ?? []).filter((n) => n !== null);
  return read.length > 0 || !filename ? read : [filename];
}

/** What the terrain was built from, as its other results state it, and whether that is less or more than the whole scan. */
function terrainBasisOf({ analysedBasis: b, result }: ReferenceTerrainInput): TerrainBasis {
  const sampledGrid = result.dtm.coverageMode === 'sampled';
  const notes = [...(b ? basisWarnings(b) : []), ...(sampledGrid && !isSampledBasis(b) ? ['The terrain grid was made from a sample of the points.'] : [])];
  const lead = b?.area ? 'Terrain points' : 'Terrain built from';
  const points = b ? `${lead}: ${analysedBasisLine(b).replace(/\.?$/, '.')}` : 'How many points the terrain was built from is not recorded.';
  return {
    basis: [points, ...notes].join(' '),
    limited: !b || isSampledBasis(b) || notes.length > 0,
  };
}

/** Read what the file states and what stands in the way of comparing it. No height is read. */
export async function previewReference(inp: ReferenceTerrainInput, at: CurrentPlacement, files: readonly File[], signal: AbortSignal, readAscii?: ReferenceImportOptions['readAscii']): Promise<ReferencePreview | { readonly refusal: string }> {
  let probe: ReferenceProbe;
  try {
    probe = await probeReferenceGrid(files, signal);
  } catch (e) {
    if (signal.aborted) return { refusal: 'Reading was cancelled.' };
    if (e instanceof ReferenceGridError) return { refusal: e.message };
    throw e;
  }
  const dtm = currentTerrainGrid(inp.result, 'dtm', at) as CurrentGrid;
  const windows = readChoices(probe, dtm);
  const gridFor = (surface: HeightSurface | null): CurrentGrid | { readonly refusal: string } => currentTerrainGrid(inp.result, surface ?? 'dtm', at);
  const windowOf = (c: ReferenceChoice): ReferenceWindow => windows.find((w) => w.read.id === c.read)?.window ?? wholeWindow(probe);

  const issues = (c: ReferenceChoice): ComparisonIssue[] => {
    const current = gridFor(c.surface);
    const w = windowOf(c);
    const o = windowOrigin(probe, w);
    const missing = c.missing === null ? probe.missing : { ...probe.missing, settled: true };
    const reference = { ...probe, missing, originX: o.x, originY: o.y, cols: w.width, rows: w.height, surface: c.surface };
    return 'refusal' in current
      ? [{ code: 'surface.mismatch', label: 'Surface', detail: current.refusal }, ...comparisonIssues({ ...dtm, surface: c.surface }, reference)]
      : comparisonIssues(current, reference);
  };

  const run = async (c: ReferenceChoice, stop: AbortSignal, line: (text: string) => void): Promise<ReferenceRunResult> => {
    const stale: ReferenceRunResult = { state: 'stale', message: STALE };
    if (inp.isStale()) return stale;
    const current = gridFor(c.surface);
    if ('refusal' in current) return { state: 'refused', message: current.refusal };
    try {
      line(`Reading ${probe.source.name}.`);
      const reference = await importReferenceGrid(probe, {
        window: windowOf(c),
        surface: c.surface,
        ...(c.missing === null ? {} : { missingValue: c.missing === 'default' ? ESRI_DEFAULT_NODATA : null }),
        concurrentBytes: current.cols * current.rows * 5,
        signal: stop,
        ...(readAscii ? { readAscii } : {}),
      });
      if (inp.isStale()) return stale;
      line('Subtracting the heights.');
      const outcome = await compareWithReference(current, reference, stop);
      if (inp.isStale()) return stale;
      if (outcome.state === 'refused') return { state: 'refused', message: outcome.issues.map((i) => i.detail).join(' ') };
      const { value } = outcome;
      const save = async (dropped: AbortSignal): Promise<string> => {
        // The wait also lets the dialog show that it is saving.
        const [digests] = await Promise.all([inp.exportDigests?.() ?? null, new Promise((go) => { setTimeout(go, 0); })]);
        if (dropped.aborted || inp.isStale()) throw new Error(STALE);
        const zip = referenceDifferenceZip({
          value, reference, terrain: current, terrainFiles: terrainFilesOf(inp), terrainBasis: terrainBasisOf(inp).basis,
          digests: digests ?? { sourceSha256: null, sourceSha256Note: SOURCE_NOT_SUPPLIED_NOTE },
          software: `OpenLiDARViewer ${__APP_VERSION__}`,
        });
        const name = safeEntryName(`${inp.filename || 'terrain'}-minus-${reference.source.name.replace(/\.[^.]+$/, '')}.zip`);
        triggerDownload(new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), name);
        return name;
      };
      return { state: 'ready', name: probe.source.name, value, reference, save };
    } catch (e) {
      if (stop.aborted) return { state: 'cancelled', message: 'Cancelled. Nothing was compared.' };
      if (e instanceof ReferenceGridError) return { state: 'refused', message: e.message };
      throw e;
    }
  };

  return { name: probe.source.name, facts: factsOf(probe), notes: probe.notes, asksMissing: !probe.missing.settled, reads: windows.map((w) => w.read), issues, run };
}

/** The whole file, and the part under the terrain when that is less. Either can be refused for its size. */
function readChoices(probe: ReferenceProbe, terrain: CurrentGrid): Array<{ readonly read: ReferenceRead; readonly window: ReferenceWindow }> {
  const held = terrain.cols * terrain.rows * 5;
  const whole = wholeWindow(probe);
  const out = [{ read: { id: 'whole' as const, label: `The whole file, ${size(whole)}`, refusal: referenceBudget(probe, whole, held).reason }, window: whole }] as Array<{ read: ReferenceRead; window: ReferenceWindow }>;
  const under = windowOver(probe, { minX: terrain.originX, minY: terrain.originY, maxX: terrain.originX + terrain.cols * terrain.cellSize, maxY: terrain.originY + terrain.rows * terrain.cellSize });
  if (!under || (under.width === whole.width && under.height === whole.height && out[0]!.read.refusal === null)) return out;
  const budget = referenceBudget(probe, under, held);
  const window = budget.crop ?? under;
  out.push({ read: { id: 'crop', label: `${budget.crop ? 'The middle of the part' : 'Only the part'} under the terrain, ${size(window)}`, refusal: budget.crop ? null : budget.reason }, window });
  return out;
}

function systemText(c: SpatialContext): string {
  if (c.kind === 'unknown' || c.crsName === 'Unknown CRS') return 'Not stated';
  const code = c.epsg !== undefined && !c.crsName.includes(String(c.epsg)) ? ` (EPSG:${c.epsg})` : '';
  return `${c.crsName}${code}`;
}

function factsOf(p: ReferenceProbe): Array<readonly [string, string]> {
  const c = p.context;
  const type = p.format === 'geotiff' ? `GeoTIFF, ${p.sampleType} samples` : 'Esri ASCII Grid';
  const sign = p.offset < 0 ? '-' : '+';
  const scaled = p.scale !== 1 || p.offset !== 0 ? ` Height = stored value x ${p.scale} ${sign} ${Math.abs(p.offset)}.` : '';
  const prj = p.source.prj ? ` with ${p.source.prj}` : '';
  const noMarker = p.format === 'geotiff' ? 'No NoData value stated' : 'No NODATA_value stated';
  const { value } = p.missing;
  return [
    ['File', `${p.source.name}${prj}`],
    ['Format', `${type}.${scaled}`],
    ['Grid', `${count(p.cols)} by ${count(p.rows)} cells of ${place(p.cellSize)}`],
    ['Extent', `X ${place(p.originX)} to ${place(p.originX + p.cols * p.cellSize)}, Y ${place(p.originY)} to ${place(p.originY + p.rows * p.cellSize)}`],
    ['Coordinate system', systemText(c)],
    ['Height reference', c.verticalDatum || c.verticalEpsg !== undefined ? describeVerticalReference(c) : 'Not stated'],
    ['Height unit', c.verticalScaleKnown ? unitSymbol(c.verticalUnitToMetres!) ?? `${c.verticalUnitToMetres} m` : 'Not stated'],
    ['Cells with no height', value === null ? noMarker : `Marked ${value}`],
    ...(p.coordinateEpoch === null ? [] : [['Coordinate epoch', String(p.coordinateEpoch)] as const]),
  ];
}
