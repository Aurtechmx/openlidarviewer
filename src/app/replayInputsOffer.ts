/**
 * replayInputsOffer.ts: the replay inputs of the area terrain on screen, as a
 * review package can hold them, or the reason it cannot.
 *
 * The points are not kept after a run. They are read from the scan again when
 * the author asks for them, and must match the digests in the receipt.
 */
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import { methodTag } from '../science/methodRegistry';
import { areaReceiptBytes, buildAreaReceipt, parseAreaReceipt } from '../terrain/export/areaReceipt';
import { receiptPlanProblem } from '../terrain/export/areaReceiptPlan';
import { areaRereadOf, areaRunOf } from '../terrain/export/areaRunFacts';
import { holdsPrivateText } from '../review/analysisRecords';
import type { PackageFile } from '../review/buildPackage';
import type { ReplayInputs } from '../review/assemblePackage';
import { RECEIPT_MAX_BYTES, REPLAY_MAX_ROWS, REPLAY_PATHS } from '../review/replayEntry';
import { encodeReplayXyz, replayBytes } from '../review/replayInputs';
import { terrainMethodsOf } from './areaReceiptReplay';
import { replayMemoryProblem } from './packageReplay';

export interface ReplayInputsOffer {
  /** Why they cannot be included, or null when they can. */
  readonly unavailable: string | null;
  readonly rows: number;
  readonly bytes: number;
  /** What they disclose, for the author. */
  readonly lines: readonly string[];
  /** Read the points again. Rejects when the scan gives other points. */
  readonly inputs: (signal?: AbortSignal) => Promise<ReplayInputs>;
}

/** The scan the package lists for the terrain, with the whole-file SHA-256 the package states. */
interface ReplaySource {
  readonly id: string;
  /** Fingerprint of the open file's head and root page. */
  readonly headFingerprint: string | null;
  readonly sha256: string | null;
  readonly sha256Note?: string;
}

const n = (v: number, digits = 0): string => v.toLocaleString('en-US', { maximumFractionDigits: digits });

/** Null when the terrain is not of an analysed area. */
export function replayInputsOffer({ dtm, execution }: Pick<AnalyseContoursResult, 'dtm' | 'execution'>, source: ReplaySource | null, software: string): ReplayInputsOffer | null {
  const run = areaRunOf(dtm);
  if (!run) return null;
  const reread = areaRereadOf(dtm);
  const { area } = run;
  const rows = area.pointsUsed + area.marginPoints;
  const receipt = buildAreaReceipt({ run, dtm, sourceSha256: source?.sha256 ?? null, sourceSha256Note: source?.sha256Note ?? 'not computed', software });
  const bytes = areaReceiptBytes(receipt);

  const problem = (): string | null => {
    if (!source || !area.source.digest || source.headFingerprint !== area.source.digest) return 'Its scan is not open.';
    if (!reread || !execution) return 'This run does not record how to read its points again.';
    try {
      const plan = receiptPlanProblem(parseAreaReceipt(new TextDecoder().decode(bytes)));
      if (plan) return plan.detail;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    if (holdsPrivateText(receipt)) return 'Its receipt holds a local path or a private web address.';
    if (rows > REPLAY_MAX_ROWS || bytes.length > RECEIPT_MAX_BYTES) return 'It is larger than a package may hold.';
    return replayMemoryProblem(rows, receipt);
  };

  const [x0, y0, x1, y1] = area.bounds;
  const d = area.marginDistance;
  return {
    unavailable: problem(),
    rows,
    bytes: replayBytes(rows) + bytes.length,
    lines: [
      `The package then holds the coordinates and classes of ${n(rows)} points: ${n(area.pointsUsed)} inside the area and ${n(area.marginPoints)} in the margin round it.`,
      `They give the location: X ${n(x0 - d, 1)} to ${n(x1 + d, 1)}, Y ${n(y0 - d, 1)} to ${n(y1 + d, 1)} in the scan’s coordinate system.`,
      `The receipt holds the name “${area.name}”, its outline, the scan’s file name, the settings and the results.`,
      'With them the terrain can be computed again without the scan.',
    ],
    inputs: async (signal) => {
      if (!source || !reread || !execution) throw new Error('the points cannot be read again');
      const points = await reread(signal);
      const file = (key: keyof typeof REPLAY_PATHS, content: Uint8Array, mediaType = 'application/octet-stream'): PackageFile => ({ path: REPLAY_PATHS[key], type: 'replay', mediaType, bytes: content });
      return {
        entry: { kind: 'area-terrain', algorithm: terrainMethodsOf(execution).map(methodTag), sourceId: source.id, rows, ...REPLAY_PATHS },
        files: [file('receipt', bytes, 'application/json'), file('xyz', encodeReplayXyz(points.xyz)), file('classes', points.classification), file('inside', points.inside)],
      };
    },
  };
}
