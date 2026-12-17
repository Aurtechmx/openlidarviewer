/**
 * streamedClouds.ts: resident snapshots of a streamed scan, and the inputs a
 * terrain sample was drawn from, so an export can say which source files it
 * describes. Keyed weakly.
 */
import { creditsOfLayers, type SourceCredit } from '../model/sourceCredit';

const streamed = new WeakSet<object>();
const partial = new WeakMap<object, readonly string[]>();

/**
 * Mark `cloud` as a resident snapshot of a streamed scan. `partialChannels`
 * names the channels it leaves out because not every loaded chunk carries them.
 */
export function markStreamedCloud(cloud: object, partialChannels: readonly string[] = []): void {
  streamed.add(cloud);
  if (partialChannels.length > 0) partial.set(cloud, partialChannels);
}

/** The channels a streamed snapshot leaves out because not every loaded chunk carries them. */
export function streamedPartialChannels(cloud: object): readonly string[] {
  return partial.get(cloud) ?? [];
}

export function isStreamedCloud(cloud: object): boolean {
  return streamed.has(cloud);
}

/**
 * What a terrain sample was drawn from: each static cloud's positions array
 * and whether streamed nodes joined. Keyed weakly by the sample, the core
 * computed from it, the result built from that core and its copies, so an
 * export can name its source files.
 */
export interface AnalysisInputs {
  readonly files: readonly object[];
  readonly streamed: boolean;
  /** Credits of the layers it was drawn from, as they were then. */
  readonly credits?: readonly SourceCredit[];
}

const inputs = new WeakMap<object, AnalysisInputs>();

export function recordAnalysisInputs(key: object, value: AnalysisInputs | undefined): void {
  if (value) inputs.set(key, value);
}

/** Add the credits of the layers a sample was drawn from to its recorded inputs. */
export function recordAnalysisCredits(key: object, layers: ReadonlyArray<object | null | undefined>): void {
  const had = inputs.get(key), credits = creditsOfLayers(layers);
  if (had && credits.length > 0) inputs.set(key, { ...had, credits });
}

export function analysisInputsOf(key: object): AnalysisInputs | undefined {
  return inputs.get(key);
}
