/**
 * channelStationsCsv.ts: the main channel of a catchment, station by station,
 * for the Flow Pulse package.
 *
 * One row per channel cell from the divide end to the outlet: the flow
 * distance from the divide end, the ground (original DTM) and filled drainage
 * surface heights on one reference (above the outlet's filled level), how far
 * conditioning raised the cell (epsilon-free), and what the ground height
 * rests on. These are the values the watershed study's profile draws.
 *
 * Pure: no DOM.
 */
import { profileSupport, type MainChannel } from '../simulation/flowPulse/watershed/mainChannel';

const HEADER = 'station,distanceM,groundAboveOutletM,filledAboveOutletM,conditioningRiseM,support,col,row';

/** A height at 0.1 mm, or empty when it is not known. */
function height(v: number | undefined): string {
  return v !== undefined && Number.isFinite(v) ? String(Number(v.toFixed(4))) : '';
}

export function channelStationsCsv(ch: MainChannel, cols: number): string {
  const { distanceM, elevationM, groundM, riseM } = ch.profile;
  const lines = Array.from(ch.cells, (cell, k) => {
    const col = cell % cols;
    return [
      k, String(Number(distanceM[k]!.toFixed(3))), height(groundM?.[k]), height(elevationM[k]), height(riseM?.[k]),
      profileSupport(ch, k), col, (cell - col) / cols,
    ].join(',');
  });
  return [HEADER, ...lines].join('\n') + '\n';
}
