/**
 * streamedClouds.ts: resident snapshots of a streamed scan, and the inputs a
 * terrain sample was drawn from, so an export can say which source files it
 * describes. Keyed weakly.
 */
import { creditsOfLayers, type SourceCredit } from '../model/sourceCredit';

const streamed = new WeakSet<object>();

export function markStreamedCloud(cloud: object): void {
  streamed.add(cloud);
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
