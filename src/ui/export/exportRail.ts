/**
 * exportRail.ts
 *
 * The Export tab's point-cloud export as one vertical step track
 * (src/ui/litTrack.ts): the check, the format, the options, then the export.
 * The panel builds every control and hands them over in that order; this
 * module only places them on the rail and keeps the rail's marks in step with
 * the panel.
 *
 * The format and the options always hold a choice, so their dots are done.
 * The export is the one next step. The check's dot follows the health model's
 * own verdict: done when it reads ready, a notice otherwise. The verdict line
 * inside the stop says which, in words. The rows the check looked at fold
 * behind a quiet Details button (99y6c-lit-export.css hides them until the
 * stop is open).
 */

import type { HealthVerdict } from '../../intelligence/scanStory';
import { el } from '../dom';
import { svg } from '../dockIcons';
import { buildRailStop, trackDot, trackIconDot } from '../litTrack';

type Part = ReadonlyArray<Node>;

export interface ExportRailParts {
  /** The export health block. Its stop is hidden while there is no check to show. */
  readonly check: Part;
  readonly format: Part;
  readonly options: Part;
  /** The summary line, the export button and what the last export said. */
  readonly go: Part;
}

export interface ExportRail {
  readonly element: HTMLElement;
  /**
   * Show the check stop with the verdict's mark, or hide it for null. `calm`
   * is the rows of the check that report nothing to act on: they fold behind
   * Details. Every other row stays in view. With no calm row there is no
   * Details button.
   */
  setCheck(verdict: HealthVerdict | null, calm?: readonly HTMLElement[]): void;
  /** Moving dashes on the line into the export stop while an export is written. */
  setRunning(on: boolean): void;
}

/** A tray with an arrow down into it: the export. */
const EXPORT_ICON = svg('<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>');

export function buildExportRail(parts: ExportRailParts): ExportRail {
  // The calm rows of the check fold behind Details. Its verdict, its items and
  // every row that limits the export stay in view.
  const more = el('button', {
    className: 'olv-lt-quiet olv-export-check-more olv-hidden',
    type: 'button',
    text: 'Details',
    tip: 'Show or hide what the check looked at.',
  });
  more.setAttribute('aria-expanded', 'false');
  const check = buildRailStop({ state: 'note', line: 'lit' }, [...parts.check, more]);
  more.addEventListener('click', () => {
    const open = !check.classList.contains('is-open');
    check.classList.toggle('is-open', open);
    more.setAttribute('aria-expanded', String(open));
  });
  const format = buildRailStop({ state: 'done', line: 'lit' }, parts.format);
  const options = buildRailStop({ state: 'done', line: 'lit' }, parts.options);
  const go = buildRailStop({ state: 'next' }, parts.go);
  // The next dot holds the export icon in place of a number.
  const goDot = trackIconDot(EXPORT_ICON);
  goDot.classList.add('is-next');
  (go.children[0] as HTMLElement).replaceChildren(goDot);

  // Whether Details names rows now, so the name is dropped only when one is set.
  let named = false;

  const names = ['check', 'format', 'options', 'export'] as const;
  [check, format, options, go].forEach((stop, i) => { stop.dataset.stop = names[i]; });
  check.classList.add('olv-hidden');

  const checkMark = check.children[0] as HTMLElement;
  const checkLine = checkMark.children[1];
  const runLine = (options.children[0] as HTMLElement).children[1];

  return {
    element: el('div', { className: 'olv-lt-rail olv-export-rail' }, [check, format, options, go]),
    setCheck(verdict, calm = []) {
      check.classList.toggle('olv-hidden', verdict === null);
      // Details names the rows it shows, so each takes an id of its own.
      calm.forEach((row, i) => { row.id = `olv-export-check-row-${i + 1}`; });
      more.classList.toggle('olv-hidden', calm.length === 0);
      if (calm.length > 0) more.setAttribute('aria-controls', calm.map((row) => row.id).join(' '));
      else if (named) more.removeAttribute('aria-controls');
      named = calm.length > 0;
      if (verdict === null) return;
      const state = verdict === 'ready' ? 'done' : 'note';
      check.dataset.state = state;
      checkMark.replaceChildren(trackDot(state), checkLine);
    },
    setRunning(on) {
      runLine.classList.toggle('is-running', on);
      runLine.classList.toggle('is-lit', !on);
    },
  };
}
