/**
 * measureLayerUnits.ts
 *
 * The unit frame each measurement is read out in. Render space keeps every
 * layer's source units, so a measurement taken on a US-survey-foot scan holds
 * feet and one taken on a metre scan holds metres. Its lengths, areas, volumes,
 * grade and frame refusals must use the factors of the layer it was taken on,
 * never those of whichever scan is active.
 *
 * The active scan's frame comes from the live spatial context; any other open
 * layer, and a stream open beside the layers, is resolved from its own CRS (a
 * remembered override included), as the per-scan export frame does. A layer id
 * that no open layer or stream carries, or that more than one carries, has no
 * frame: its work reads as unverified.
 *
 * The frame also carries the layer's own resolved up axis and its basis
 * (`app/layerUpFrames.ts`: Z for a survey format, Z for a PLY or OBJ under a
 * CRS, the format rule for a mesh with none), so a height reads along the axis
 * its layer was captured in, not along whichever up the active scan gave the
 * scene. A layer with no resolved axis (a glTF under a CRS) withholds every
 * axis-dependent figure with the reason.
 */

import { meshUpOf } from '../model/meshUp';
import type { PointCloud } from '../model/PointCloud';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { MeasureController } from '../render/measure/MeasureController';
import { CROSS_FRAME_MEASUREMENT, UNRESOLVED_UNIT_FRAME, ownerNotOpen, sameUnitFrame, type MeasureUnitFrame, type Measurement } from '../render/measure/types';
import { measureUnitFrameOf, scanCrsOf } from './measurementExportFrame';
import { measurementHorizontalIdentity, measurementVerticalIdentity } from '../model/compatibilityFrame';
import { spatialContextFrom } from '../geo/SpatialContext';
import { layerCrsFromContext, resolveLayerUpFrame } from '../geo/frame/layerUpFrame';
import { measureUpFieldsOf, type LayerFrameCrs } from './layerUpFrames';
import { float32SourceOf, positionStepsResolver, stepLayersOf } from './measurementPositionSteps';
import { trueNorthAt } from '../export/sheetKit/trueNorth';
import { streamRecordOf } from '../io/previewRecord';
import { streamCrsOf, type StreamingCrsSource } from './exportCrsResolver';

/** The slice of the app a layer's unit frame is resolved from. */
export interface LayerUnitSource {
  /** Viewer id of the active scan, or null. */
  readonly activeId: () => string | null;
  /** Viewer ids of the open static layers. */
  readonly clouds: () => readonly string[];
  readonly cloud: (viewerId: string) => PointCloud | undefined;
  readonly stableIdFor: (viewerId: string) => string | null;
  readonly crs: LayerFrameCrs;
  /** A layer's placement offset into the project frame, or null when unplaced. Optional for narrow seams. */
  readonly projectOffset?: (viewerId: string) => readonly [number, number, number] | null;
  /** The open streamed source, or null. Optional for narrow seams. */
  readonly streaming?: () => (Pick<StreamingSource, 'renderOrigin' | 'sourceFloat32'> & Partial<StreamingCrsSource>) | null;
  /**
   * Re-align navigation up after a CRS change: assigning, replacing or clearing
   * a CRS can move a layer's resolved up axis. Optional for narrow seams.
   */
  readonly realignUp?: () => void;
}

/** The binding the CRS subscription drives. */
export interface MeasureUnitFrames {
  /** The active scan's CRS changed (or the active scan did): re-feed the controller. */
  onCrsChange(): void;
}

/**
 * Feed the controller the active scan's frame and a resolver for every other
 * layer. Frames are memoised per layer until the set of open layers, the active
 * scan or a CRS changes; the controller reads them on every overlay frame.
 */
export function bindMeasureUnitFrames(measure: MeasureController, src: LayerUnitSource): MeasureUnitFrames {
  const memo = new Map<string, MeasureUnitFrame>();
  let memoKey = '';
  const resolve = (layerId: string): MeasureUnitFrame | null => {
    const ids = src.clouds();
    const stream = src.streaming?.();
    const streamId = streamRecordOf(stream)?.layerId ?? '';
    // A streamed scan with no static layer open: its own work records no layer,
    // or the stream's record, and reads in the live frame. Work that names
    // another scan is of one that is not open.
    if (ids.length === 0) return stream && layerId !== streamId ? UNRESOLVED_UNIT_FRAME : null;
    // Layer ids are bound after a load resolves, so the binding is part of the key.
    const key = `${src.activeId() ?? ''}|${ids.map((id) => `${id}=${src.stableIdFor(id) ?? ''}`).join(',')}|${streamId}`;
    if (key !== memoKey) {
      memo.clear();
      memoKey = key;
    }
    const hit = memo.get(layerId);
    if (hit) return hit;
    const matches = ids.filter((id) => src.stableIdFor(id) === layerId);
    let out: MeasureUnitFrame = UNRESOLVED_UNIT_FRAME;
    if (stream && streamId === layerId) {
      // Work on a stream beside static layers reads in the stream's own frame, a
      // system set by hand on it included. It is a LAS or LAZ, so Z-up.
      // The stream is never placed in the project frame, so picks on it and on
      // a static layer share no coordinates, whatever their CRS: its horizontal
      // identity is its own.
      const crs = streamCrsOf(src.crs, stream as StreamingCrsSource);
      out = {
        ...measureUnitFrameOf(spatialContextFrom(crs), crs.wkt, crs), ...measureUpFieldsOf(resolveLayerUpFrame({ format: 'las', crs })),
        horizontalIdentity: `stream:${streamId}`,
      };
    } else if (matches.length === 1) {
      const id = matches[0]!;
      const c = src.cloud(id);
      // The up axis is the layer's resolved frame (format, then its own CRS),
      // the rule terrain, conversion and navigation share: a PLY under a
      // projected CRS reads its height along Z, as its terrain does.
      const active = id === src.activeId();
      const resolved = active ? src.crs.current?.() : c ? scanCrsOf(src.crs, c) : null;
      const context = active ? src.crs.context() : spatialContextFrom(resolved ?? null);
      if (c || active) {
        const up = c ? measureUpFieldsOf(resolveLayerUpFrame({
          format: c.sourceFormat, crs: resolved === undefined ? layerCrsFromContext(context) : resolved, ...meshUpOf(c),
        })) : {};
        out = { ...measureUnitFrameOf(context, resolved?.wkt, resolved), ...up, horizontalIdentity: measurementHorizontalIdentity(resolved), verticalIdentity: measurementVerticalIdentity(resolved) };
      }
    }
    memo.set(layerId, out);
    return out;
  };
  measure.setUnitResolver((layerId) => {
    const f = resolve(layerId);
    // With a second scan open the frame carries where the layer is placed, read
    // live: placing a layer does not change the layer set.
    if (!f || !src.projectOffset || src.clouds().length + (src.streaming?.() ? 1 : 0) < 2) return f;
    const base = layerBase(layerId, src);
    return base ? { ...f, base } : f;
  });
  // A grid bearing states true north, worked from the projection (OLV's
  // definition for the code, else the CRS's WKT).
  measure.setTrueNorthResolver(trueNorthAt);
  measure.setWorldBaseResolver((m) => measurementWorldBase(m, src));
  // Read live, not memoised: a layer can be placed without the layer set changing.
  const offsetOf = src.projectOffset;
  if (offsetOf) {
    measure.setPositionStepResolver((m) =>
      positionStepsResolver(stepLayersOf({ ...src, projectOffset: offsetOf }, src.stableIdFor), float32SourceOf(null, src.streaming?.()))(m));
  }
  return {
    onCrsChange() {
      memo.clear();
      const crs = src.crs.current?.();
      const f = measureUnitFrameOf(src.crs.context(), crs?.wkt, crs);
      // One notification, after the frame, the layer up axis and the re-cut of
      // results derived along the old axis have all settled: a subscriber is
      // never told about the new frame while a profile or volume still holds
      // the old cut.
      measure.holdChange(() => {
        measure.setUnitToMetres(f.unitToMetres);
        // An unreadable vertical unit reaches the controller as an invalid
        // factor, so it withholds every height rather than riding the horizontal.
        measure.setVerticalUnitToMetres(f.verticalUnitInvalid ? Number.NaN : f.verticalUnitToMetres ?? 1);
        measure.setVerticalUnitKnown(f.verticalUnitKnown);
        measure.setCrsKnown(f.crsKnown);
        measure.setGeographicCrs(f.geographic, f.verticalRefused);
        measure.setProjectedCrs(f.projected, f.projectedEpsg ?? null, f.projectedWkt ?? null, f.projectedUnitConflict ?? null);
        measure.setVerticalReference(f.verticalReference ?? 'unknown');
        // A CRS assigned, replaced or cleared can move a layer's up axis, so
        // navigation re-aligns first and the cached frames above are dropped;
        // owned work then re-reads its layer's frame and re-cuts what moved.
        src.realignUp?.();
        measure.restampVerticalReferences();
        measure.refreshUnitFrames();
      });
    },
  };
}

/**
 * The one unit frame a chain total may be computed in, or the refusal: values
 * taken on scans with different units have no common factor to sum under.
 */
export function chainUnitFrame(frames: readonly MeasureUnitFrame[]): { frame: MeasureUnitFrame } | { refusal: string } {
  const first = frames[0];
  if (!first) return { frame: UNRESOLVED_UNIT_FRAME };
  const up = (f: MeasureUnitFrame): string => (f.up ? f.up.join(',') : 'scene');
  if (frames.some(ownerNotOpen)) return { refusal: 'not combined: a selected measurement was taken on a scan that is not open' };
  if (frames.some((f) => f.crossFrameRefusal)) return { refusal: CROSS_FRAME_MEASUREMENT };
  if (frames.some((f) => f.heightRefusal)) return { refusal: 'not combined: a selected measurement has points on scans whose heights are not in one frame' };
  if (frames.some((f) => f.upConflict === true || up(f) !== up(first))) return { refusal: 'not combined: the selected measurements sit on layers with different up axes' };
  if (frames.some((f) => f.upRefusal)) return { refusal: 'not combined: a selected measurement sits on a layer with no resolved up axis' };
  if (frames.every((f) => sameUnitFrame(f, first))) return { frame: first };
  return { refusal: 'not combined: the selected measurements were taken on scans with different units' };
}

/** The slice of the app a layer's place in its CRS is read from. */
type LayerPlaceSource = Pick<LayerUnitSource, 'clouds' | 'cloud' | 'stableIdFor' | 'projectOffset' | 'streaming'>;

/** Where a layer's render zero sits in its CRS: file origin less placement offset (`local`: the file origin alone). Undefined when it is not open. */
function layerBase(layerId: string, src: LayerPlaceSource, local = false): [number, number, number] | undefined {
  const stream = streamRecordOf(src.streaming?.());
  const viewerId = src.clouds().find((id) => src.stableIdFor(id) === layerId);
  const origin = viewerId ? src.cloud(viewerId)?.sourceOrigin : stream?.layerId === layerId ? stream.sourceOrigin : undefined;
  if (!origin) return undefined;
  const offset = local || !viewerId ? null : src.projectOffset?.(viewerId) ?? null;
  return [0, 1, 2].map((i) => origin[i]! - (offset?.[i] ?? 0)) as [number, number, number];
}

/**
 * The CRS offset of `m`'s points: file origin less placement offset of each
 * layer they were picked on (a `source-local` owner's points are in its own
 * file frame). Null when those layers place it differently or one is closed;
 * undefined when `m` records no layer.
 */
export function measurementWorldBase(
  m: Pick<Measurement, 'pickLayers' | 'owner'>,
  src: LayerPlaceSource,
): [number, number, number] | null | undefined {
  const picked = m.pickLayers && m.pickLayers.length > 0;
  const ids = picked ? m.pickLayers! : m.owner?.layerId ? [m.owner.layerId] : [];
  if (ids.length === 0) return undefined;
  const local = !picked && m.owner?.frame === 'source-local';
  let base: [number, number, number] | null = null;
  for (const layerId of ids) {
    const b = layerBase(layerId, src, local);
    if (!b) return null;
    if (base && b.some((c, i) => Math.abs(c - base![i]!) > 1e-6)) return null;
    base = b;
  }
  return base;
}
