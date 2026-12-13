/**
 * cellPlacement.ts: where a routed cell's centre sits in the scan's own
 * coordinates, by the one rule the Lab, the export package and the drainage
 * sheet share.
 *
 * A cell is placed only with both a world origin and the DTM's raster frame:
 * the frame is in source units, so it means nothing without the origin. With
 * either missing the position stays in local planar metres from (0, 0), and
 * `placed` is false so a caller never presents it as site coordinates. H1 is
 * east and H2 north for either scene up-axis; row 0 is the southern row.
 *
 * Pure: no DOM.
 */

/** The DTM's raster corner offset and cell size, in source units. */
interface CellPlacementFrame {
  readonly originH1: number;
  readonly originH2: number;
  readonly cellSize: number;
}

interface CellPlacement {
  /** True when the position is in the scan's coordinates; false for local metres from (0, 0). */
  readonly placed: boolean;
  /** Lower-left corner of the grid and the cell size on each axis. */
  readonly ox: number;
  readonly oy: number;
  readonly cellX: number;
  readonly cellY: number;
  /** The centre of the cell at `col`, `row`. */
  place(col: number, row: number): [number, number];
}

export function cellPlacement(
  worldOrigin: { readonly x: number; readonly y: number } | null | undefined,
  gridFrame: CellPlacementFrame | null | undefined,
  cellMetresX: number,
  cellMetresY: number,
): CellPlacement {
  const origin = worldOrigin && gridFrame ? worldOrigin : null;
  const frame = origin ? gridFrame ?? null : null;
  const ox = (origin?.x ?? 0) + (frame?.originH1 ?? 0);
  const oy = (origin?.y ?? 0) + (frame?.originH2 ?? 0);
  const cellX = frame?.cellSize ?? cellMetresX;
  const cellY = frame?.cellSize ?? cellMetresY;
  return {
    placed: origin != null,
    ox, oy, cellX, cellY,
    place: (col, row) => [ox + (col + 0.5) * cellX, oy + (row + 0.5) * cellY],
  };
}
