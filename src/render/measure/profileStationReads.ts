/**
 * profileStationReads.ts: the returns between a profile's line ends, held as
 * the station sampler reads them, and one station rebuilt from them.
 *
 * The section's own points keep the chainage in float32 and the coordinates of
 * a placed layer in float64. `sampleProfile` reads float32 coordinates and a
 * float64 chainage, so a return on a station boundary could change station. A
 * station is stated only when its count and its height come back exactly, so
 * the reads keep the sampler's numbers.
 *
 * Held in memory with the open section. Nothing here is exported or saved.
 */
import { profileChainageFeedsStation, profileCorridorBin, profileEndSlack } from './profileCorridor';
import { quantileSorted } from '../../terrain/quantile';
import type { ProfileFrame } from './profileGeometry';
import type { ProfileChartSample } from './types';

/** The returns between the line ends, and what the sampler leaves out of them. */
export interface ProfileStationReads {
  /** Chainage of each return the sampler uses, in the section's units. */
  readonly chainage: Float64Array;
  /** Its height along up in the project frame, no datum added. */
  readonly height: Float64Array;
  /** Chainages of the returns left out by class. */
  readonly leftByClass: Float64Array;
  /** Chainages of the returns left out as Withheld; null when a source does not say. */
  readonly withheld: Float64Array | null;
}

/** A float64 list that grows without one boxed number per value. */
export class Float64List {
  private _a = new Float64Array(256);
  private _n = 0;
  get length(): number { return this._n; }
  push(v: number): void {
    if (this._n === this._a.length) {
      const next = new Float64Array(this._n * 2);
      next.set(this._a);
      this._a = next;
    }
    this._a[this._n++] = v;
  }
  finish(): Float64Array { return this._a.slice(0, this._n); }
}

/** Collects {@link ProfileStationReads} while a corridor is walked. */
export class StationReadsBuilder {
  private readonly _chainage = new Float64List();
  private readonly _height = new Float64List();
  private readonly _class = new Float64List();
  private readonly _withheld = new Float64List();
  private readonly _length: number;
  private readonly _slack: number;

  constructor(frame: ProfileFrame) {
    this._length = frame.horizontalLength;
    this._slack = profileEndSlack(frame);
  }

  push(chainage: number, height: number, left: 'class' | 'withheld' | null): void {
    if (!profileChainageFeedsStation(chainage, this._length, this._slack)) return;
    if (left === 'withheld') this._withheld.push(chainage);
    else if (left === 'class') this._class.push(chainage);
    else {
      this._chainage.push(chainage);
      this._height.push(height);
    }
  }

  finish(withheldKnown: boolean): ProfileStationReads {
    return {
      chainage: this._chainage.finish(), height: this._height.finish(),
      leftByClass: this._class.finish(), withheld: withheldKnown ? this._withheld.finish() : null,
    };
  }
}

/** Where a series puts its stations. */
export interface StationBins {
  readonly length: number;
  readonly samples: number;
  readonly slack: number;
}

/** Indices of the chainages that feed station `index`, by the sampler's own bins. */
export function stationMembers(bins: StationBins, index: number, chainage: ArrayLike<number>, use?: (i: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < chainage.length; i++) {
    if (profileCorridorBin(chainage[i]!, bins.length, bins.samples, bins.slack) === index && (!use || use(i))) out.push(i);
  }
  return out;
}

/** Station heights reduced as `sampleProfile` reduces them: sorted, then the type 7 quantile. */
export function reduceStation(heights: ArrayLike<number>, percentile: number): { readonly sorted: Float64Array; readonly height: number } {
  const sorted = Float64Array.from(heights).sort();
  return { sorted, height: sorted.length > 0 ? quantileSorted(sorted, percentile / 100) : Number.NaN };
}

/** One height of a station with its rank, 1 for the smallest. */
export interface RankedHeight {
  readonly rank: number;
  readonly height: number;
}

/** What one station was made from. */
export interface StationAccount {
  /** `used`: rebuilt exactly. `empty`: no return feeds it. `unstated`: what was read does not give the recorded station. */
  readonly state: 'used' | 'empty' | 'unstated';
  /** Indices into the reads of the returns used; empty unless `used`. */
  readonly members: readonly number[];
  /** The heights the station height lies between, the same one twice when it is a return's own. */
  readonly between: readonly [RankedHeight, RankedHeight] | null;
  readonly leftByClass: number;
  /** Null when a source does not say which of its returns are Withheld. */
  readonly withheld: number | null;
}

const UNSTATED: StationAccount = { state: 'unstated', members: [], between: null, leftByClass: 0, withheld: null };

/** Account for station `index` of `samples`, or say it cannot be stated. */
export function accountForStation(
  samples: readonly ProfileChartSample[],
  index: number,
  percentile: number | null,
  frame: ProfileFrame,
  reads: ProfileStationReads,
): StationAccount {
  const at = samples[index];
  if (!at || at.count == null || !(frame.horizontalLength > 0)) return UNSTATED;
  const bins: StationBins = { length: frame.horizontalLength, samples: samples.length, slack: profileEndSlack(frame) };
  const members = stationMembers(bins, index, reads.chainage);
  if (members.length !== at.count) return UNSTATED;
  const left = {
    leftByClass: stationMembers(bins, index, reads.leftByClass).length,
    withheld: reads.withheld && stationMembers(bins, index, reads.withheld).length,
  };
  if (members.length === 0) return Number.isFinite(at.height) ? UNSTATED : { state: 'empty', members, between: null, ...left };
  if (percentile === null) return UNSTATED;
  const { sorted, height } = reduceStation(members.map((i) => reads.height[i]!), percentile);
  if (height !== at.height) return UNSTATED;
  const rank = Math.min(1, Math.max(0, percentile / 100)) * (sorted.length - 1);
  const ranked = (i: number): RankedHeight => ({ rank: i + 1, height: sorted[i]! });
  return { state: 'used', members, between: [ranked(Math.floor(rank)), ranked(Math.ceil(rank))], ...left };
}
