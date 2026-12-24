/**
 * lossPolicy.ts: whether a conversion may be written, given what it would
 * lose.
 *
 * Two checks run on the final details, before any output bytes are made:
 *
 *   - "Stop on information loss" refuses every change that cannot be undone
 *     from the written file and every one that could not be settled;
 *   - a list shown earlier is compared with the final one. A loss it does not
 *     name, known or open, or that affects more points than it said, withholds
 *     the file.
 *
 * Both only ever withhold a file. The opt-in refusals of the converter stay in
 * force beside them, whatever is asked for here.
 *
 * Pure data. No DOM, no I/O.
 */

import { isMaterial, type LossDetail } from './lossDetails';
import { lossLabel } from './lossText';

/** The label of the control that sets `strict`. */
export const STRICT_LOSS_OPT_IN = 'Stop on information loss';

/** Which data a list of details was read from. */
export type LossBasis =
  /** The file header: the fields the records hold, not their values. */
  | 'header'
  /** The points loaded in the viewer. */
  | 'loaded'
  /** Every point of the file. */
  | 'full';

/** A list of details shown before the conversion. */
export interface LossBaseline {
  readonly details: readonly LossDetail[];
  readonly basis: LossBasis;
  /** SHA-256 of the source bytes the list was read from, when it is known. */
  readonly sha256?: string | null;
}

/** How the information-loss checks apply to one conversion. */
export interface LossPolicy {
  /** Refuse every loss, whatever the opt-in boxes allow. */
  readonly strict?: boolean;
  /** List the losses and write nothing. */
  readonly assessOnly?: boolean;
  /** The list shown before, compared with the final one. */
  readonly baseline?: LossBaseline | null;
}

export type LossBlockCode = 'loss.strict' | 'loss.unresolved' | 'loss.changed' | 'source.changed';

/** Why a file was withheld: one entry per field. */
export interface LossBlock {
  readonly code: LossBlockCode;
  /** The field, or null when the reason is about the whole source. */
  readonly fieldCode: string | null;
  /** The count listed before; undefined when the field was not listed. */
  readonly before?: number | null;
  readonly after?: number | null;
}

/** The identity of a detail between two lists: the field, its names and what happens to it. */
export function detailKey(d: LossDetail): string {
  return `${d.fieldCode}|${d.kind}|${(d.fieldNames ?? []).join(',')}`;
}

/** One entry per key, holding the largest count; an unknown count wins over any number. */
export function mergeDetails(details: readonly LossDetail[]): LossDetail[] {
  const byKey = new Map<string, LossDetail>();
  for (const d of details) {
    const k = detailKey(d);
    const seen = byKey.get(k);
    if (!seen) { byKey.set(k, d); continue; }
    const larger = seen.count === null || (d.count !== null && d.count <= seen.count) ? seen : d;
    byKey.set(k, {
      ...larger,
      level: seen.level === 'warn' || d.level === 'warn' ? 'warn' : 'info',
      certainty: seen.certainty === 'pending' || d.certainty === 'pending' ? 'pending' : 'known',
      requiresApproval: seen.requiresApproval || d.requiresApproval,
      reversible: seen.reversible && d.reversible,
    });
  }
  return [...byKey.values()];
}

/** The blocks a strict write returns: every unsettled detail and every irreversible one. */
export function strictBlocks(details: readonly LossDetail[]): LossBlock[] {
  return mergeDetails(details).filter((d) => d.certainty === 'pending' || isMaterial(d))
    .map((d) => ({ code: d.certainty === 'pending' ? 'loss.unresolved' as const : 'loss.strict' as const, fieldCode: d.fieldCode, after: d.count }));
}

/** The open entry of a file whose fields cannot be named before it is read. */
export const SOURCE_NOT_READ = 'source.not-read';

/**
 * The entry of the earlier list that names `d`. The same field and change, with
 * no field names of its own or with every name `d` has; else an open entry for
 * the group the field is in (`classification.meaning` for one class code), or
 * for a file that was not read.
 */
function listedAs(d: LossDetail, listed: readonly LossDetail[]): LossDetail | undefined {
  const names = d.fieldNames ?? [];
  return listed.find((b) => detailKey(b) === detailKey(d))
    ?? listed.find((b) => b.fieldCode === d.fieldCode && b.kind === d.kind && (!b.fieldNames?.length || (names.length > 0 && names.every((n) => b.fieldNames!.includes(n)))))
    ?? listed.find((b) => b.certainty === 'pending' && (b.fieldCode === SOURCE_NOT_READ || d.fieldCode.startsWith(`${b.fieldCode}.`)));
}

/**
 * The losses of `details` that the list shown before did not cover. A field
 * listed as pending, or with an unknown count, is settled by the final list.
 * Every other list names all it can lose, known or open, so a field it does
 * not name is a change whatever the list was read from.
 */
export function changedLosses(baseline: LossBaseline, details: readonly LossDetail[], sha256?: string | null): LossBlock[] {
  if (baseline.sha256 && sha256 && baseline.sha256 !== sha256) return [{ code: 'source.changed', fieldCode: null }];
  const listed = mergeDetails(baseline.details);
  return mergeDetails(details).filter(isMaterial).flatMap((d): LossBlock[] => {
    const before = listedAs(d, listed);
    if (!before) return [{ code: 'loss.changed', fieldCode: d.fieldCode, after: d.count }];
    if (before.certainty === 'pending' || before.count === null) return [];
    const grew = !isMaterial(before) || d.count === null || d.count > before.count;
    return grew ? [{ code: 'loss.changed', fieldCode: d.fieldCode, before: before.count, after: d.count }] : [];
  });
}

/** Every reason to withhold a file under `policy`. */
export function lossBlocks(policy: LossPolicy, details: readonly LossDetail[], sha256?: string | null): LossBlock[] {
  return [
    ...(policy.baseline ? changedLosses(policy.baseline, details, sha256) : []),
    ...(policy.strict ? strictBlocks(details) : []),
  ];
}

const count = (n: number | null | undefined): string => (n == null ? 'an unknown number' : n.toLocaleString('en-US'));

/** The refusal for a withheld file: every reason, then what to do. */
export function lossBlockMessage(blocks: readonly LossBlock[]): string {
  if (blocks.some((b) => b.code === 'source.changed')) {
    return 'The file was not written. The source file changed after its losses were listed. Check it again.';
  }
  const names = (code: LossBlockCode): string => [...new Set(blocks.filter((b) => b.code === code).map((b) => lossLabel(b.fieldCode!)))].join('; ');
  const changed = blocks.filter((b) => b.code === 'loss.changed')
    .map((b) => `${lossLabel(b.fieldCode!)} (${b.before === undefined ? 'not listed' : count(b.before)} before, ${count(b.after)} in the file)`);
  const parts = [
    changed.length > 0 ? `More is lost than the list showed: ${changed.join('; ')}. Check the list and convert again.` : '',
    names('loss.strict') ? `"${STRICT_LOSS_OPT_IN}" is on, and this conversion changes: ${names('loss.strict')}.` : '',
    names('loss.unresolved') ? `"${STRICT_LOSS_OPT_IN}" is on, and this could not be settled: ${names('loss.unresolved')}.` : '',
  ].filter(Boolean);
  return `The file was not written. ${parts.join(' ')}`;
}
