/**
 * contourLayerCard.ts
 *
 * The "Contours in 3D" card of the Analyse panel: the display controls of the
 * contour layer a terrain run draws in the scene.
 *
 * The header holds the title and a switch that shows or hides the layer.
 * Hidden, the card is the header alone. Shown, it adds a drawing of the two
 * line styles that follows the settings, the opacity and lift sliders, the
 * index line choice, and a Reset that is only there when a setting differs
 * from its default. A caveat for a stream that had not all arrived sits
 * directly under the header and stays whether the layer is shown or not.
 *
 * Every control hands its value to the layer service through the callbacks
 * and shows what the service says it applied, so the drawn state and the
 * card cannot drift.
 */

import { CONTOUR_LAYER_DEFAULTS } from '../model/contourLayerStyle';
import { createContourStyleFigure } from './contourStyleFigure';
import { el } from './dom';

/**
 * What the card needs to drive the contour layer. Every handler RETURNS the
 * value that was actually applied (or null when the layer is gone), so the
 * control re-reads the truth instead of assuming its own click won.
 */
export interface ContourLayerControls {
  readonly visible: boolean;
  /** 0..1. */
  readonly opacity: number;
  readonly indexEmphasis: boolean;
  /** Display lift along the scene vertical axis, in the scan's vertical unit. */
  readonly heightOffset: number;
  /** e.g. "m" / "ft"; null when the file declares no vertical unit. */
  readonly verticalUnitLabel: string | null;
  /**
   * Set when the surface came from the resident nodes of a stream still
   * arriving: the contours cover that part only, and the layer says so in the
   * terrain result's own words.
   */
  readonly partialStream?: boolean;
  onVisible(next: boolean): boolean | null;
  onOpacity(next: number): number | null;
  onIndexEmphasis(next: boolean): boolean | null;
  onHeightOffset(next: number): number | null;
  /** Why the switch does not draw the lines now (the layer is held), or null. */
  heldNote?(): string | null;
}

export interface ContourLayerCard {
  /** Follow a visibility change made from another control. */
  syncVisible(visible: boolean): void;
}

/**
 * Label a display lift. An unknown vertical unit prints the bare number rather
 * than inventing "m": the same rule the metric readouts follow.
 */
export function formatHeightOffset(offset: number, unitLabel: string | null): string {
  const n = Number.isFinite(offset) ? offset : 0;
  const shown = n.toFixed(2).replace(/\.?0+$/, '') || '0';
  return unitLabel ? `${shown} ${unitLabel}` : shown;
}

let cards = 0;

function button(className: string, tip: string, text?: string, ariaLabel?: string): HTMLButtonElement {
  const b = el('button', { className, tip, text, ariaLabel });
  b.type = 'button';
  return b;
}

/**
 * Build the card inside `host`, replacing its content. `partialReason` is the
 * caveat shown when `controls.partialStream` is set.
 */
export function mountContourLayerCard(host: HTMLElement, controls: ContourLayerControls, partialReason: string): ContourLayerCard {
  const id = ++cards;
  const state = {
    visible: controls.visible,
    opacity: controls.opacity,
    indexEmphasis: controls.indexEmphasis,
    heightOffset: controls.heightOffset,
  };

  // Header: the title and the switch.
  const word = el('span', { className: 'olv-contour3d-switch-word' });
  const track = el('span', { className: 'olv-contour3d-switch-track' });
  track.setAttribute('aria-hidden', 'true');
  const vis = button('olv-analyse-layer-toggle olv-contour3d-switch', 'Show or hide the contour lines in the 3D scene.', undefined, 'Show contours in the 3D scene');
  vis.setAttribute('role', 'switch');
  vis.append(word, track);
  const head = el('div', { className: 'olv-contour3d-head' }, [
    el('div', { className: 'olv-analyse-layer-head olv-contour3d-title', text: 'Contours in 3D' }),
    vis,
  ]);

  const figure = createContourStyleFigure();

  // A slider row: the label and the value on one line, the slider under it.
  const slider = (label: string, hint: string | null, name: string, max: number): { row: HTMLElement; input: HTMLInputElement; value: HTMLElement } => {
    const tag = el('span', { className: 'olv-analyse-layer-tag', text: label });
    const value = el('span', { className: 'olv-analyse-layer-val olv-lt-fact' });
    const input = document.createElement('input');
    input.type = 'range'; input.min = '0'; input.max = String(max); input.step = '5';
    input.setAttribute('aria-label', name);
    const lead = el('span', { className: 'olv-contour3d-field-label' }, [tag]);
    if (hint) lead.append(el('span', { className: 'olv-contour3d-hint', text: hint }));
    const row = el('div', { className: 'olv-analyse-layer-slider olv-contour3d-field' }, [
      el('div', { className: 'olv-contour3d-field-head' }, [lead, value]),
      input,
    ]);
    return { row, input, value };
  };
  const op = slider('Opacity', null, 'Contour layer opacity', 100);
  // A DISPLAY lift, so the lines read on the surface rather than fighting the
  // points for depth. Labelled in the scan's own vertical unit, and never
  // presented as a change to the contour elevations.
  const lift = slider('Lift', 'on screen only', 'Contour layer height offset (display only)', 200);

  // Index lines: two text options, one chosen.
  const indexLabel = el('span', { className: 'olv-contour3d-index-label', text: 'Index lines' });
  indexLabel.id = `olv-contour3d-index-label-${id}`;
  const indexNote = el('span', { className: 'olv-contour3d-index-note', text: 'Emphasise index contours' });
  indexNote.id = `olv-contour3d-index-note-${id}`;
  indexNote.hidden = true;
  const same = button('olv-contour3d-option', 'Draw index lines like the lines between them.', 'Same');
  const bolder = button('olv-contour3d-option', 'Make index lines stand out from the lines between them.', 'Bolder');
  const options: ReadonlyArray<readonly [HTMLButtonElement, boolean]> = [[same, false], [bolder, true]];
  const group = el('div', { className: 'olv-contour3d-options' }, [same, bolder]);
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', indexLabel.id);
  group.setAttribute('aria-describedby', indexNote.id);
  for (const [option] of options) option.setAttribute('role', 'radio');
  const indexRow = el('div', { className: 'olv-analyse-layer-row olv-contour3d-index' }, [indexLabel, group, indexNote]);

  const reset = button('olv-lt-quiet olv-contour3d-reset', 'Put opacity, lift and index lines back to their defaults.', 'Reset');

  const body = el('div', { className: 'olv-contour3d-body' }, [figure.element as unknown as Node, op.row, lift.row, indexRow, reset]);

  const held = el('p', { className: 'olv-lt-note olv-contour3d-held' });
  held.id = `olv-contour3d-held-${id}`;
  if (controls.heldNote) vis.setAttribute('aria-describedby', held.id);

  const render = (): void => {
    const note = controls.heldNote?.() ?? null;
    held.hidden = note === null;
    held.textContent = note ?? '';
    vis.setAttribute('aria-checked', String(state.visible));
    word.textContent = state.visible ? 'Shown' : 'Hidden';
    body.hidden = !state.visible;
    op.input.value = String(Math.round(state.opacity * 100));
    op.value.textContent = `${Math.round(state.opacity * 100)}%`;
    lift.input.value = String(Math.round(state.heightOffset * 100));
    lift.value.textContent = formatHeightOffset(state.heightOffset, controls.verticalUnitLabel);
    for (const [option, on] of options) {
      const checked = on === state.indexEmphasis;
      option.setAttribute('aria-checked', String(checked));
      option.tabIndex = checked ? 0 : -1;
    }
    reset.hidden =
      state.opacity === CONTOUR_LAYER_DEFAULTS.opacity
      && state.heightOffset === CONTOUR_LAYER_DEFAULTS.heightOffset
      && state.indexEmphasis === CONTOUR_LAYER_DEFAULTS.indexEmphasis;
    figure.update(state);
  };

  // Each handler re-reads the applied value: the service, not the control, decides.
  const setIndex = (next: boolean): void => {
    state.indexEmphasis = controls.onIndexEmphasis(next) ?? next;
    render();
  };
  vis.addEventListener('click', () => {
    const next = !state.visible;
    state.visible = controls.onVisible(next) ?? next;
    render();
  });
  op.input.addEventListener('input', () => {
    const next = Number(op.input.value) / 100;
    state.opacity = controls.onOpacity(next) ?? next;
    render();
  });
  lift.input.addEventListener('input', () => {
    const next = Number(lift.input.value) / 100;
    state.heightOffset = controls.onHeightOffset(next) ?? next;
    render();
  });
  for (const [option, on] of options) option.addEventListener('click', () => setIndex(on));
  group.addEventListener('keydown', (event: KeyboardEvent) => {
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const back = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !back) return;
    event.preventDefault();
    // Two options: either arrow moves to the other one and chooses it.
    setIndex(!state.indexEmphasis);
    options.find(([, on]) => on === state.indexEmphasis)?.[0].focus?.();
  });
  reset.addEventListener('click', () => {
    state.opacity = controls.onOpacity(CONTOUR_LAYER_DEFAULTS.opacity) ?? CONTOUR_LAYER_DEFAULTS.opacity;
    state.heightOffset = controls.onHeightOffset(CONTOUR_LAYER_DEFAULTS.heightOffset) ?? CONTOUR_LAYER_DEFAULTS.heightOffset;
    state.indexEmphasis = controls.onIndexEmphasis(CONTOUR_LAYER_DEFAULTS.indexEmphasis) ?? CONTOUR_LAYER_DEFAULTS.indexEmphasis;
    render();
    // Reset leaves the layout when nothing differs, so focus moves to the first setting.
    if (reset.hidden) op.input.focus?.();
  });

  render();
  host.replaceChildren(head);
  // Why the switch does not draw the lines while the layer is held.
  if (controls.heldNote) host.append(held);
  // The caveat stays with the layer it limits, above its controls.
  if (controls.partialStream) host.append(el('p', { className: 'olv-lt-note', text: partialReason }));
  host.append(body);

  return {
    syncVisible(visible) {
      state.visible = visible;
      render();
    },
  };
}
