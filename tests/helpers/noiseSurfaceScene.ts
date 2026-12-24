/**
 * noiseSurfaceScene.ts: a flat 20 by 20 cell ground at 100 with a 4 by 4 cell
 * roof 3 units above it, plus the returns a test adds. The cell centred on
 * (15.5, 15.5) holds no return of its own.
 */
import { analyseContours, type AnalyseContoursParams, type AnalyseContoursResult } from '../../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../../src/terrain/TerrainContracts';

/** x, y, height, class. */
export type SceneReturn = readonly [number, number, number, number];

export const ROOF_NOISE: SceneReturn = [10.5, 10.5, 140, 18];
export const OPEN_NOISE: SceneReturn = [2.5, 2.5, 130, 18];
export const LONE_NOISE: SceneReturn = [15.5, 15.5, 120, 7];
export const LOW_NOISE: SceneReturn = [4.5, 4.5, 80, 7];

export function sceneReturns(extra: readonly SceneReturn[]): SceneReturn[] {
  const out: SceneReturn[] = [];
  for (let x = 0; x < 20; x++) for (let y = 0; y < 20; y++) if (x !== 15 || y !== 15) out.push([x + 0.5, y + 0.5, 100, 2]);
  for (let x = 8; x < 12; x++) for (let y = 8; y < 12; y++) out.push([x + 0.5, y + 0.5, 103, 6]);
  return [...out, ...extra];
}

export function noiseScene(
  extra: readonly SceneReturn[],
  opts: { readonly classes?: boolean; readonly yUp?: boolean; readonly params?: Partial<AnalyseContoursParams> } = {},
): AnalyseContoursResult {
  const returns = sceneReturns(extra);
  const points: TerrainPoint[] = returns.map(([x, y, z]) => (opts.yUp ? { x, y: z, z: y } : { x, y, z }));
  return analyseContours(points, {
    cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1,
    ...(opts.yUp ? { verticalAxis: 'y' as const } : {}),
    ...(opts.classes === false ? {} : { classification: Uint8Array.from(returns, (p) => p[3]) }),
    ...opts.params,
  });
}

/** The grid index of the cell holding a plan position. */
export function cellOf(r: AnalyseContoursResult, x: number, y: number): number {
  const { cols, originH1, originH2, cellSizeM } = r.dtm;
  return Math.floor((y - originH2) / cellSizeM) * cols + Math.floor((x - originH1) / cellSizeM);
}
