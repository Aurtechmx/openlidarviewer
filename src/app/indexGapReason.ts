/**
 * indexGapReason.ts: why the list of nodes of a COPC file is not whole
 * (`StreamingOctree.indexGap`), in the words a read of the file states, and
 * what settles it. Pure.
 */
import type { IndexGap } from '../render/streaming/StreamingOctree';

/** A problem of a read as it goes inside a sentence: without its internal code and its closing full stop. */
export const problemWords = (problem: string): string => problem.replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+: /g, '').replace(/[.\s]+$/, '');

/** The gap as a clause with no full stop, for a list of what was not read. */
export function indexGapClause({ cause, error }: IndexGap): string {
  const why = problemWords(error);
  switch (cause) {
    case 'loading':
      return 'the list of nodes in this file is still loading';
    case 'unread':
    case 'replaced': // The error says that the file changed and to reload.
      return `part of the list of nodes in this file could not be loaded: ${why}`;
    case 'limit':
      return `the list of nodes in this file is over the size limit and was read only in part: ${why}`;
    case 'fault':
      return `the list of nodes in this file is incomplete or contradicts itself: ${why}`;
  }
}

/** The sentence that says what settles the gap, after a space, or '' when nothing in the app does. */
export function indexGapRemedy(cause: IndexGap['cause']): string {
  if (cause === 'loading') return ' Try again when it has finished.';
  return cause === 'unread' ? ' Use Retry missing tiles in the streaming panel, then try again.' : '';
}
