/**
 * runCard.ts
 *
 * The card a running analysis shows in place of its status text: its own
 * emblem, a title, the elapsed time under the title and, for a run with
 * real stages, a step track across the card. A run that already has a Cancel
 * hands it in and it sits beside the title.
 *
 * The card is one child of the host, so a host that sets its text when the
 * run ends, fails or is cancelled removes it, as with `showBusyScan`.
 *
 * What assistive technology hears is the title, once, when the host is a live
 * region. The emblem, the elapsed time and the track are `aria-hidden`: the
 * elapsed time changes every second, and the busy-task adapter
 * (app/stateStrip/busyTasks.ts) speaks a long run's time at its own pace.
 * That adapter also writes the elapsed text, into the element carrying
 * {@link RUN_CARD_ELAPSED_CLASS}.
 */

import { BUSY_SCAN_CLASS } from './busyScan';

// A panel that shows the card also shows the plain indicator (on a button, in
// a placeholder), so both come from this one module.
export { showBusyScan, clearBusyScan, createBusyScan, createBusyScanController } from './busyScan';
import { el } from './dom';
import { buildTrack } from './litTrack';

/** Class on the card; the busy-task adapter finds the elapsed line through it. */
export const RUN_CARD_CLASS = 'olv-run-card';
/** Class of the elapsed line: the same class the adapter gives the text it writes beside a plain indicator. */
export const RUN_CARD_ELAPSED_CLASS = 'olv-busy-wait';

/** Class on the card's emblem, next to BUSY_SCAN_CLASS. */
export const RUN_EMBLEM_CLASS = 'olv-busy-scan--run';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** Outer dots as [degrees behind the leading dot, radius, opacity]: they fade along the ring. */
const OUTER_DOTS: ReadonlyArray<readonly [number, number, number]> = [[0, 3.6, 1], [34, 2.8, 0.6], [64, 2.2, 0.3]];
/** Inner dots as [degrees, radius, opacity], opposite each other. */
const INNER_DOTS: ReadonlyArray<readonly [number, number, number]> = [[40, 2, 0.85], [220, 1.5, 0.5]];

/**
 * The run card's emblem, filling its ring: a faint ring that does not move,
 * three dots on it turning clockwise, two smaller dots inside turning the
 * other way, and a core that pulses under a small highlight. It carries
 * BUSY_SCAN_CLASS, so the busy-task adapter counts the run and times it. All
 * motion is CSS (99y6g-lit-run-card.css) and stops under reduced motion.
 * Decorative: `aria-hidden`, no text.
 */
export function createRunEmblem(): SVGElement {
  const root = svgEl('svg', {
    class: `${BUSY_SCAN_CLASS} ${RUN_EMBLEM_CLASS}`,
    viewBox: '0 0 64 64',
    width: '42',
    height: '42',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  const at = (radius: number, degrees: number): { cx: string; cy: string } => {
    const a = (degrees * Math.PI) / 180;
    return { cx: (32 + radius * Math.cos(a)).toFixed(2), cy: (32 + radius * Math.sin(a)).toFixed(2) };
  };
  root.append(svgEl('circle', { class: 'olv-rce-ring', cx: '32', cy: '32', r: '27', fill: 'none' }));
  const outer = svgEl('g', { class: 'olv-rce-out' });
  // The group turns clockwise, so a dot behind the leader sits at a smaller angle.
  for (const [behind, r, opacity] of OUTER_DOTS) outer.append(svgEl('circle', { ...at(27, -90 - behind), r: String(r), opacity: String(opacity) }));
  const inner = svgEl('g', { class: 'olv-rce-in' });
  for (const [deg, r, opacity] of INNER_DOTS) inner.append(svgEl('circle', { ...at(18, deg), r: String(r), opacity: String(opacity) }));
  const core = svgEl('g', { class: 'olv-rce-core' });
  core.append(svgEl('circle', { cx: '32', cy: '32', r: '9' }), svgEl('circle', { cx: '29', cy: '29', r: '2.4' }));
  root.append(outer, inner, core);
  return root;
}

export interface RunCardOptions {
  /** A step track for a run with real stages. */
  readonly track?: HTMLElement;
  /** The run's own Cancel, when it has one. */
  readonly cancel?: HTMLElement;
}

/** Show the run card inside `host`, replacing its content. */
export function showRunCard(host: HTMLElement, title: string, options: RunCardOptions = {}): void {
  const mark = el('span', { className: 'olv-run-card-mark' }, [createRunEmblem() as unknown as Node]);
  mark.setAttribute('aria-hidden', 'true');
  const elapsed = el('span', { className: `olv-run-card-elapsed olv-lt-fact ${RUN_CARD_ELAPSED_CLASS}` });
  elapsed.setAttribute('aria-hidden', 'true');
  const head = el('span', { className: 'olv-run-card-head' }, [
    mark,
    el('span', { className: 'olv-run-card-title', text: title }),
    elapsed,
  ]);
  if (options.cancel) head.append(options.cancel);
  const card = el('span', { className: RUN_CARD_CLASS }, [head]);
  if (options.track) card.append(options.track);
  host.replaceChildren(card);
}

/**
 * The stage track of a terrain run. The run reads its points before it shows
 * as busy, so Points is done. The ground and the surface are then built in
 * one background job that reports nothing until it ends, so the track rests
 * on Ground as the stage in progress and never moves on a clock.
 */
export function terrainRunTrack(): HTMLElement {
  const track = buildTrack(
    [
      { label: 'Points', state: 'done' },
      { label: 'Ground', state: 'next' },
      { label: 'Surface', state: 'later' },
    ],
    { small: true, runningInto: 1 },
  );
  track.setAttribute('aria-hidden', 'true');
  return track;
}
