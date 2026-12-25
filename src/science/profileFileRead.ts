/**
 * profileFileRead.ts: the record of one profile corridor read from its file,
 * and the one sentence every surface states it with.
 *
 * The record says what was read. It makes no statement about accuracy.
 */

/** What one read of a corridor from the file covered. The object itself is the identity of the read. */
export interface ProfileFileRead {
  /** When the read finished, as an ISO timestamp. */
  readonly readAt: string;
  readonly sourceName: string;
  /** Octree nodes read: every node whose cube meets the corridor. */
  readonly nodes: number;
  /** Records those nodes hold, each tested against the corridor. */
  readonly tested: number;
  /** Records in the corridor, end caps and Withheld records included. */
  readonly inCorridor: number;
  /** Of those, the ones flagged Withheld and left out. */
  readonly withheld: number;
}

const count = (n: number): string => Math.round(n).toLocaleString('en-US');

/** "2026-01-02 03:04 UTC" of a record's time. */
export const fileReadTime = (r: ProfileFileRead): string => `${r.readAt.slice(0, 16).replace('T', ' ')} UTC`;

/** What was read, in one sentence. The sheet's catalog holds it in each export language. */
export function describeFileRead(r: ProfileFileRead): string {
  return `Read from the file: nodes ${count(r.nodes)}; records tested ${count(r.tested)}; in the corridor ${count(r.inCorridor)}; Withheld left out ${count(r.withheld)}`;
}

/** What a profile that shows loaded points says about an earlier read of the file. */
export function describeFileReadHistory(r: ProfileFileRead): string {
  return `This corridor was read from the file on ${fileReadTime(r)}. The profile shows the loaded points until it is read again.`;
}

/** The line under a profile's chart: the read it is drawn from, or an earlier one. Null when there is neither. */
export function fileReadNote(s: { readonly profileProvenance?: { readonly fileRead?: ProfileFileRead }; readonly profileFileRead?: ProfileFileRead }): string | null {
  const live = s.profileProvenance?.fileRead;
  return live ? `${describeFileRead(live)}.` : s.profileFileRead ? describeFileReadHistory(s.profileFileRead) : null;
}
