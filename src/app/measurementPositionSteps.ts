/**
 * measurementPositionSteps.ts: the step a measurement's positions are known at,
 * read from the layer(s) it was taken on.
 *
 * A measurement names its layers (`pickLayers`, else its owner). Each layer's
 * buffer holds the points less that layer's placement offset, so the step is
 * read there; a measurement spanning layers is held at the coarser of them. A
 * layer whose file stores 32-bit coordinates adds the step of those values. A
 * measurement that names no layer was taken on the only open one; with none or
 * several to choose from, or when it names a layer that is not open, it is
 * read with no offset, as an unplaced scan holds it. The active layer never
 * stands in for the owner.
 */
import type { Measurement } from '../render/measure/types';
import { coarserSteps, positionSteps, type AxisSteps, type Float32Source } from '../render/measure/geometry';
import type { SourceFloat32Step } from '../model/PointCloud';

/** An open layer as the step read needs it. */
export interface StepLayer {
  readonly stableId: string | null;
  readonly projectOffset: readonly [number, number, number] | null;
  /** The file's 32-bit coordinates, or null when it stores finer ones. */
  readonly float32?: Float32Source | null;
}

/** The slice of a static cloud, or of a streamed source, that states its 32-bit coordinates. */
type StepCloud = { readonly sourceOrigin: readonly [number, number, number]; readonly metadata?: { readonly sourceFloat32?: SourceFloat32Step } | null };
type StepStream = { readonly renderOrigin: readonly [number, number, number]; readonly sourceFloat32?: SourceFloat32Step };

/** The 32-bit coordinates of a static cloud's file, else of the streamed source, or null. */
export function float32SourceOf(cloud: StepCloud | null | undefined, stream?: StepStream | null): Float32Source | null {
  const step = cloud?.metadata?.sourceFloat32;
  if (cloud) return step ? { ...step, origin: cloud.sourceOrigin } : null;
  return stream?.sourceFloat32 ? { ...stream.sourceFloat32, origin: stream.renderOrigin } : null;
}

/** The open layers of a viewer, as the step read needs them. */
export function stepLayersOf(
  view: { clouds(): readonly string[]; cloud(id: string): StepCloud | null | undefined; projectOffset(id: string): readonly [number, number, number] | null },
  stableIdFor: (viewerId: string) => string | null,
): StepLayer[] {
  return view.clouds().map((id) => ({ stableId: stableIdFor(id), projectOffset: view.projectOffset(id), float32: float32SourceOf(view.cloud(id)) }));
}

/** The step at `m`'s points in one layer. A `source-local` owner's points are already in the layer's own frame. */
function stepsIn(m: Measurement, offset: readonly [number, number, number] | null, float32: Float32Source | null | undefined): AxisSteps | null {
  const local = !(m.pickLayers && m.pickLayers.length > 0) && m.owner?.frame === 'source-local';
  return positionSteps(m.points, offset && !local ? [offset[0], offset[1], offset[2]] : null, float32);
}

/**
 * A resolver from a measurement to the step its positions are known at.
 * `streamed` is the open streamed source's, read when no static layer is open.
 */
export function positionStepsResolver(layers: readonly StepLayer[], streamed: Float32Source | null = null): (m: Measurement) => AxisSteps | null {
  return (m) => {
    const ids = m.pickLayers && m.pickLayers.length > 0 ? m.pickLayers : m.owner?.layerId ? [m.owner.layerId] : [];
    const own = ids.length === 0 && layers.length === 1 ? layers : layers.filter((l) => l.stableId !== null && ids.includes(l.stableId));
    if (own.length === 0) return positionSteps(m.points, null, layers.length === 0 && ids.length === 0 ? streamed : null);
    let steps: AxisSteps | null = null;
    for (const l of own) {
      const s = stepsIn(m, l.projectOffset, l.float32);
      if (!s) return null;
      steps = coarserSteps(steps, s);
    }
    return steps;
  };
}

/**
 * A resolver for measurements that all belong to the active scan, as the report
 * and the site file write: the step is read at that scan's placement offset.
 */
export function activeScanPositionSteps(
  offset: readonly [number, number, number] | null,
  float32: Float32Source | null = null,
): (m: Measurement) => AxisSteps | null {
  return (m) => stepsIn(m, offset, float32);
}
