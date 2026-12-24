/**
 * profileSightlineForm.ts: the line-of-sight panel of the Profile Workbench.
 * Two heights, what each end stands on, the obstruction surface, one button
 * that runs or cancels, and the result as text. A change to any choice, or to
 * anything the result was read from, takes the result down.
 */
import { el } from './dom';
import {
  SIGHTLINE_EXPERIMENTAL, SIGHTLINE_TITLE, sightlineHeadline, sightlineIntervalRows, sightlineRows,
  type Sightline, type SightlineRow, type SightlineUnits, type SightSurface,
} from '../render/measure/profileSightlineDisplay';

interface Choices {
  readonly observerOffsetM: number;
  readonly targetOffsetM: number;
  readonly observerSurface: SightSurface;
  readonly targetSurface: SightSurface;
  readonly obstruction: SightSurface;
}

/** What the form reaches the workbench through. */
export interface SightlineFormPorts {
  /** Why no line can be read along this profile, or null. */
  refusal(): string | null;
  /** Null when cancelled. */
  run(choices: Choices, signal: AbortSignal): Promise<{ readonly sightline: Sightline; readonly stale: () => string | null } | { readonly refusal: string } | null>;
  /** Draw a result over the plot, or take it off. */
  draw(sightline: Sightline | null): void;
  units(): SightlineUnits;
  /** Calls `drop` once when `reason` stops being null. */
  watch(reason: () => string | null, drop: (why: string) => void): { check(): boolean; stop(): void };
}

export interface SightlineForm {
  /** Take the result down when an input changed. True when it was taken down. */
  check(): boolean;
  /** Print the figures again after the unit system changed. */
  refreshUnits(): void;
  dispose(): void;
}

const CHECK_LABEL = 'Check line of sight';
const CANCEL_LABEL = 'Cancel';
/** Height above the surface both ends start with. */
const DEFAULT_OFFSET_M = 2;
const SURFACES: readonly (readonly [SightSurface, string])[] = [['bare-earth', 'Bare earth'], ['top', 'Top surface']];

let forms = 0;

/** A typed height, or NaN: an empty field is not 0. */
function heightOf(input: HTMLInputElement): number {
  const text = input.value.trim();
  return text === '' ? Number.NaN : Number(text);
}

function rowsOf(rows: readonly SightlineRow[]): HTMLElement[] {
  return rows.map((r) => el('div', { className: 'olv-workbench-detail-row' }, [
    el('span', { className: 'olv-workbench-detail-key', text: r.label }),
    el('span', { className: 'olv-workbench-detail-value', text: r.value }),
  ]));
}

export function mountSightlineForm(slot: HTMLElement, ports: SightlineFormPorts): SightlineForm {
  const base = `olv-sightline-${++forms}`;
  const field = (name: string, label: string, control: HTMLElement): HTMLElement => {
    control.id = `${base}-${name}`;
    control.setAttribute('aria-label', label); // the tip describes the control, it does not name it
    const caption = el('label', { className: 'olv-sightline-label', text: label });
    caption.setAttribute('for', control.id);
    return el('div', { className: 'olv-sightline-field' }, [caption, control]);
  };
  const height = (tip: string): HTMLInputElement => {
    const input = el('input', { className: 'olv-workbench-select olv-sightline-height', type: 'number', tip }) as HTMLInputElement;
    input.min = '0';
    input.step = 'any';
    input.value = String(DEFAULT_OFFSET_M);
    return input;
  };
  const surface = (tip: string): HTMLSelectElement => {
    const select = el('select', { className: 'olv-workbench-select', tip }) as HTMLSelectElement;
    for (const [value, text] of SURFACES) {
      const option = el('option', { text }) as HTMLOptionElement;
      option.value = value;
      select.append(option);
    }
    select.value = 'bare-earth';
    return select;
  };
  const observerHeight = height('Height of the observer above the surface at the start of the line, in metres.');
  const targetHeight = height('Height of the target above the surface at the end of the line, in metres.');
  const observerOn = surface('The surface the observer’s height is added to.');
  const targetOn = surface('The surface the target’s height is added to.');
  const obstruction = surface('The surface that can block the line: the ground, or the highest return of each cell.');
  const go = el('button', { className: 'olv-workbench-btn olv-lt-chip', type: 'button', text: CHECK_LABEL, tip: 'Read every grid cell between the two ends and say whether the straight line between them is clear.' });
  const status = el('div', { className: 'olv-workbench-status olv-sightline-status' });
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const result = el('div', { className: 'olv-sightline-result' });

  slot.replaceChildren(
    el('div', { className: 'olv-sightline-title', text: SIGHTLINE_TITLE }),
    field('observer-height', 'Observer height (m)', observerHeight),
    field('observer-on', 'Observer stands on', observerOn),
    field('target-height', 'Target height (m)', targetHeight),
    field('target-on', 'Target stands on', targetOn),
    field('obstruction', 'Obstruction surface', obstruction),
    go, status, result,
    el('p', { className: 'olv-sightline-note', text: `A straight line from the start of the profile to its end, over the terrain grid. Earth curvature, refraction and detail smaller than a cell are left out. ${SIGHTLINE_EXPERIMENTAL}` }),
  );

  let running: AbortController | null = null;
  let shown: Sightline | null = null;
  let watch: { check(): boolean; stop(): void } | null = null;
  let disposed = false;

  const say = (text: string, note = false): void => {
    status.textContent = text;
    status.classList.toggle('is-note', note && text !== '');
  };
  const takeDown = (): void => {
    watch?.stop();
    watch = null;
    if (!shown) return;
    shown = null;
    result.replaceChildren();
    ports.draw(null);
  };
  const print = (): void => {
    if (!shown) return;
    const u = ports.units();
    const intervals = el('div', {}, rowsOf(sightlineIntervalRows(shown, u)));
    intervals.setAttribute('role', 'group');
    intervals.setAttribute('aria-label', 'Intervals of the line, by distance from the start');
    result.replaceChildren(
      el('div', { className: 'olv-sightline-label', text: 'Intervals from the start' }),
      intervals,
      ...rowsOf(sightlineRows(shown, u)),
    );
  };
  const stop = (): void => {
    running?.abort();
    running = null;
    go.textContent = CHECK_LABEL;
  };

  async function check(): Promise<void> {
    takeDown();
    const job = new AbortController();
    running = job;
    go.textContent = CANCEL_LABEL;
    say('Reading the grid along the line.');
    let answer: Awaited<ReturnType<SightlineFormPorts['run']>> = null;
    let failed = false;
    try {
      answer = await ports.run({
        observerOffsetM: heightOf(observerHeight), targetOffsetM: heightOf(targetHeight),
        observerSurface: observerOn.value as SightSurface, targetSurface: targetOn.value as SightSurface, obstruction: obstruction.value as SightSurface,
      }, job.signal);
    } catch (error) {
      failed = true;
      console.error('OpenLiDARViewer: the line of sight failed.', error);
    }
    // Cancelled, replaced by another run, or the panel is gone: write nothing.
    if (running !== job || disposed) return;
    stop();
    if (failed) { say('The line of sight could not be read.', true); return; }
    if (!answer) { say('Cancelled.'); return; }
    if ('refusal' in answer) { say(answer.refusal, true); return; }
    shown = answer.sightline;
    print();
    ports.draw(shown);
    say(sightlineHeadline(shown, ports.units()));
    watch = ports.watch(answer.stale, (why) => {
      watch = null;
      takeDown();
      say(`The line of sight was taken down. ${why}`, true);
    });
  }

  const onGo = (): void => {
    if (!running) { void check(); return; }
    stop();
    say('Cancelled.');
  };
  const onChange = (): void => {
    if (!running && !shown) return;
    stop();
    takeDown();
    say('The settings changed. Check the line of sight again.');
  };
  const controls = [observerHeight, targetHeight, observerOn, targetOn, obstruction];
  go.addEventListener('click', onGo);
  for (const c of controls) c.addEventListener('input', onChange);
  const refusal = ports.refusal();
  if (refusal) say(refusal, true);

  return {
    check: () => watch?.check() ?? false,
    refreshUnits: () => {
      print();
      if (shown) say(sightlineHeadline(shown, ports.units()));
    },
    dispose: () => {
      disposed = true;
      stop();
      takeDown();
      go.removeEventListener('click', onGo);
      for (const c of controls) c.removeEventListener('input', onChange);
      slot.replaceChildren();
    },
  };
}
