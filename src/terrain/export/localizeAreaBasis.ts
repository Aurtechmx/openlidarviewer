/**
 * localizeAreaBasis.ts: areaBasisLine in the export language, clause by clause
 * from the run's own record. An area's name and the file reader's message are
 * copied; the clip box, which has no name, is written in the export language.
 */
import type { RunBasisKey } from '../../i18n/deliverables/runBasis';
import { CLIP_AREA_NAME, type AnalysedArea } from './analysedBasis';

/** The words of the document the line stands in. `u_` parameters are copied; the others are figures. */
interface BasisWords {
  say(key: RunBasisKey, params?: Readonly<Record<string, string>>): string;
}

const fmt = (n: number): string => n.toLocaleString('en-US');
const height = (h: number): string => h.toLocaleString('en-US', { maximumFractionDigits: 3 });

export function areaBasisIn(a: AnalysedArea, w: BasisWords): string {
  const box = a.heightRange !== undefined && a.name === CLIP_AREA_NAME;
  const name = { u_a: a.name };
  const counts = { ...name, n: fmt(a.pointsInside), m: fmt(a.pointsUsed) };
  const head = a.heightRange
    ? w.say(box ? 'aHeadBox' : 'aHeadHeights', { ...counts, h: height(a.heightRange[0]), k: height(a.heightRange[1]) })
    : w.say('aHead', counts);
  const line = [
    head + (a.withheldExcluded > 0 ? w.say('aWithheld', { n: fmt(a.withheldExcluded) }) : ''),
    w.say(a.heightRange ? 'aEdgeBox' : 'aEdgePolygon'),
    ...(a.excludedClasses.length > 0 ? [w.say('aClasses', { u_c: a.excludedClasses.join(', ') })] : []),
    w.say('aMargin', { n: fmt(a.marginPoints), m: fmt(a.marginCells) }),
    w.say('aNotClaimed'),
  ].join(w.say('aSep'));
  const past = a.pastSource ? `. ${w.say(box ? 'aPastBox' : 'aPast', name)}` : '';
  if (a.complete) return line + past;
  const read = { ...name, n: fmt(a.nodesRead), m: fmt(a.nodesRequired), u_why: String(a.problems[0]) };
  const incomplete = a.problems.length > 1
    ? w.say(box ? 'aIncompleteMoreBox' : 'aIncompleteMore', { ...read, k: fmt(a.problems.length - 1) })
    : w.say(box ? 'aIncompleteBox' : 'aIncomplete', read);
  return `${line}${past}. ${incomplete}`;
}
