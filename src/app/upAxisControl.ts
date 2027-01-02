/**
 * upAxisControl.ts: what the Coordinate system section and the open notice say
 * about the up axis of a PLY or OBJ with no coordinate system. Null for a scan
 * whose format or coordinate system settles it (`geo/frame/layerUpFrame.ts`).
 */

import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { hasHorizontalCrs } from '../geo/frame/layerUpFrame';
import { chosenMeshUp, type MeshUpAxis, type MeshUpSource } from '../model/meshUp';

export interface UpAxisControl {
  /** What the points show; absent when the scan has too few to read. */
  readonly reading: MeshUpAxis | 'unclear' | undefined;
  readonly chosen: MeshUpAxis | null;
}

/** The control with its action. With null the axis is read from the points again. */
export interface UpAxisSection extends UpAxisControl {
  readonly choose: (axis: MeshUpAxis | null) => void;
}

export function upAxisControlOf(scan: object, crs: ResolvedCrs | null): UpAxisControl | null {
  const s = scan as MeshUpSource & { readonly sourceFormat?: string };
  if ((s.sourceFormat !== 'ply' && s.sourceFormat !== 'obj') || hasHorizontalCrs(crs)) return null;
  return { reading: s.metadata?.upReading, chosen: chosenMeshUp(s) };
}

/** What a scan that was just opened says about its up axis, and the other axis on offer. */
export interface UpAxisNotice {
  readonly text: string;
  readonly label: string;
  readonly onClick: () => void;
}

/** That notice, or null when the scan has too few points to read, where the format's own rule applies, or the axis was chosen. */
export function upAxisNotice(c: UpAxisSection): UpAxisNotice | null {
  if (c.chosen || c.reading === undefined) return null;
  if (c.reading === 'z') return { text: 'Up axis read from the points: Z.', label: 'Use Y up', onClick: () => c.choose('y') };
  const text = c.reading === 'y' ? 'Up axis read from the points: Y.' : 'Up axis not clear from the points, read as Y.';
  return { text, label: 'Use Z up', onClick: () => c.choose('z') };
}
