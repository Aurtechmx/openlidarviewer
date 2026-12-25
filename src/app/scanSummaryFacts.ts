/**
 * scanSummaryFacts.ts
 *
 * The facts the shell's scan summaries are built from: the inputs the Scan
 * Story and Export Health reduce, and the content of the "Project ready" card
 * with the camera preset it suggests. Each reads the open scan through what
 * the shell passes in, so neither needs the Viewer or the panels.
 */

import type { PointCloud } from '../model/PointCloud';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { DatasetIntelligence } from '../terrain/datasetIntelligence';
import type { AnalysePanel } from '../ui/AnalysePanel';
import type { ProjectInfo } from '../ui/ProjectCard';
import { groundMetresPermitted, verticalMetresPerUnit, type SpatialContext } from '../geo/SpatialContext';
import { basisStreamOf, densityStoryFields, footprintAreaM2, storyClassification, storyCoverageFields, type ScanStoryInputs } from '../intelligence/scanStory';
import { declaredLocalFrameName } from '../export/lonLatMapper';
import { georefKnown } from './kmlActions';
import { storedStepRow } from '../io/storedPositionStepText';
import { recommendCameraPreset, flatnessFromBounds, describeProjectSize, type ViewRecommendation } from '../render/camera/recommendView';

/** The analysis facts the Analyse panel gives a story. */
type StoryFacts = NonNullable<ReturnType<AnalysePanel['storyFacts']>>;

/** Where {@link gatherScanStoryInputs} reads the open scan. Accessors are read in order, each inside its own guard. */
export interface ScanStorySources {
  readonly cloud: PointCloud | null;
  readonly streaming: StreamingSource | null;
  /** The Analyse panel's facts, or null before a run or before the panel mounts. */
  readonly facts: () => StoryFacts | null;
  readonly datasetIntelligence: () => DatasetIntelligence | null;
  /** The resolved CRS (the user's assignment or override applied). */
  readonly crs: () => ResolvedCrs | null;
  /** Whether a streaming decoder runs with no static layer open. */
  readonly streamDecoderOnly: () => boolean;
}

/**
 * Gather the facts the fitness-for-use synthesis ({@link buildScanStory} /
 * {@link buildExportHealth}) reduces, from whatever the active scan already
 * exposes. Defensive throughout: any missing piece simply yields a thinner —
 * but never wrong — story, so the card/health surfaces work pre-analysis too.
 */
export function gatherScanStoryInputs(src: ScanStorySources): ScanStoryInputs {
  const { cloud, streaming } = src;
  let facts: StoryFacts | null = null;
  // Null-safe: the panel is lazy-mounted, so a story built before the first scan
  // (or before its chunk resolves) simply has no analysis facts yet.
  try { facts = src.facts(); } catch { /* not analysed */ }
  let di: DatasetIntelligence | null = null;
  try { di = src.datasetIntelligence(); } catch { /* no intelligence yet */ }

  let pointCount: number | undefined;
  let areaM2: number | undefined;
  // Footprint area in m², but only when the CRS's linear unit is known.
  // `footprintAreaM2` fails closed on an unknown unit — which would report a raw
  // span² as metres — so the Story / Health omit the area rather than claim a
  // wrong one; a foot-CRS scan otherwise reads ~10.76x too large.
  const areaCrs = src.crs();
  // The resolved CRS is the FALLBACK for georef; when this scan was analysed, the
  // authoritative quality.crsKnown / quality.datumKnown from storyFacts wins, so
  // the Story / Health never disagree with the panel's own CRS / Datum chips.
  let metaCrsKnown: boolean | undefined;
  let metaDatumKnown: boolean | undefined;
  let classification: ScanStoryInputs['classification'];
  try {
    if (cloud) {
      const b = cloud.bounds();
      areaM2 = footprintAreaM2(b.max[0] - b.min[0], b.max[1] - b.min[1], areaCrs);
      pointCount = cloud.pointCount;
      // The RESOLVED CRS, not the file's declaration: a CRS the user assigns
      // in the Coordinate system section (or a declared one they reject) has
      // to show here without reopening the file. A scan with an empty WKT
      // record otherwise stayed "Unknown" after the user assigned EPSG:5514,
      // and a declaration overridden to local coordinates stayed "Known".
      ({ crsKnown: metaCrsKnown, datumKnown: metaDatumKnown } = georefKnown(areaCrs));
      classification = storyClassification(cloud);
    } else if (streaming) {
      // Tight data AABB, not the octree cube — the cube overstates footprint
      // area (and understates density) for a partial-footprint scan.
      const lb = streaming.dataBounds();
      areaM2 = footprintAreaM2(lb[3] - lb[0], lb[4] - lb[1], areaCrs);
      pointCount = streaming.sourcePointCount ?? undefined;
      // The resolved CRS carries the streamed source's own declaration (COPC
      // VLRs / EPT srs), its vertical datum included, or the user's override.
      ({ crsKnown: metaCrsKnown, datumKnown: metaDatumKnown } = georefKnown(areaCrs));
      // Don't claim producer classification a streaming scan may not carry —
      // read the actual availability instead of hardcoding 'source'.
      classification = streaming.availableColorModes().includes('classification') ? 'source' : 'none';
    }
  } catch { /* a partial story is fine */ }

  return {
    pointCount,
    areaM2,
    surfaceTier: facts?.surfaceTier,
    products: facts?.products, dataAreaM2: facts?.dataAreaM2, dataAreaScanCount: facts?.dataAreaScanCount, terrainExportReadiness: facts?.exportReadiness, terrainBasisNote: facts?.basisNote, terrainBasisHold: facts?.basisHold, terrainBasisTruncatedScans: facts?.basisTruncatedScans, terrainAreaImported: facts?.basisImported, terrainBasisStream: basisStreamOf(cloud, streaming, src.streamDecoderOnly()), terrainStaleNote: facts?.staleNote, terrainVerdictNote: facts?.verdictNote, sourceStepCap: facts?.sourceStepCap, noContourReason: facts?.noContourReason,
    ...densityStoryFields(di?.density),
    groundVisibility: di?.groundVisibility.bucket,
    ...storyCoverageFields(di?.coverage.bucket, cloud, streaming, facts?.runCoverage),
    crsKnown: facts?.crsKnown ?? metaCrsKnown, localFrameName: declaredLocalFrameName(areaCrs),
    datumKnown: facts?.datumKnown ?? metaDatumKnown,
    classification,
    classConfidence: cloud?.classMark.support ?? null, // the active scan's own derive figure
  };
}

/** The "Project ready" card for a freshly opened scan, less its dismiss handler, and the camera preset it suggests. */
export function projectCardFacts(
  cloud: PointCloud,
  totalCount: number,
  context: () => SpatialContext,
): { card: Omit<ProjectInfo, 'onDismiss'>; rec: ViewRecommendation } {
  const b = cloud.bounds(); const sizeIn = (f: SpatialContext) => ({ storedStep: storedStepRow(cloud.metadata, f)?.text ?? null, ...describeProjectSize(b.min, b.max, { upAxis: f.upAxis, linearUnitKnown: groundMetresPermitted(f), linearUnitToMetres: f.linearUnitToMetres, verticalUnitToMetres: verticalMetresPerUnit(f, 'horizontal') ?? undefined, verticalUnitInvalid: f.verticalScaleState === 'invalid' }) });
  const c = context();
  // Suggest the camera preset best suited to the scan: a dismissible chip,
  // accepted in one click or ignored (it auto-hides). It shares the top-centre
  // lane with the card, so it waits for the card's own dismissal rather than
  // covering it. One lane, one owner.
  const rec = recommendCameraPreset({
    hasRgb: cloud.colors !== undefined,
    hasClassification: cloud.classification !== undefined,
    flatness: flatnessFromBounds(b.min, b.max, c.upAxis),
  });
  const card = {
    name: cloud.name,
    format: cloud.sourceFormat, interpretationLevel: cloud.metadata?.interpretationLevel, truncation: cloud.metadata?.truncation,
    shownCount: cloud.pointCount,
    totalCount,
    ...sizeIn(c), source: cloud, remeasure: () => sizeIn(context()), // the Size row follows a CRS change while the card is up
    hasRgb: cloud.colors !== undefined,
    hasIntensity: cloud.intensity !== undefined,
    hasClassification: cloud.classification !== undefined,
  };
  return { card, rec };
}
